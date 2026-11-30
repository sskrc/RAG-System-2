//! A call of the host: a tool, a resource or a prompt of a server, from the
//! model's call or a card's click.

use super::*;

impl McpHost {
    pub async fn call_tool(
        self: &Arc<Self>,
        policy: &ToolPolicy,
        sink: Option<&McpSink<'_>>,
        exposed_name: &str,
        arguments: Value,
    ) -> Result<ToolResult, ToolError> {
        let mapping = self.mapping_for_exposed_name(exposed_name).await?;
        mapping.refusal(policy)?;
        if mapping.require_approval {
            let operation_id = Uuid::new_v4().simple().to_string();
            let pending = mcp_pending_operation(&operation_id, exposed_name, &mapping, arguments);
            return Ok(ToolResult::pending(
                exposed_name,
                &operation_id,
                0,
                "MCP tool の実行にはユーザー確認が必要です。".to_string(),
                pending,
            ));
        }
        Ok(self.execute_named_tool(&mapping, arguments, sink).await?)
    }

    /// Which configured server the public name of an MCP tool is a tool of, for
    /// a turn's `builtin` that names the tool alone (section 3, step 4 of
    /// chat-product-split-2026-11-07.md): the name in the table the servers'
    /// lists made, else the one configured server whose name reads as the name's
    /// server part (one that has not answered yet). Two configured names may
    /// read the same (`メール` and `server` are both `server`, and the one that
    /// does not own the plain names has a suffix on its tools' names): a name
    /// the table does not hold is then of no one server.
    pub async fn tool_of(self: &Arc<Self>, exposed_name: &str) -> McpToolOf {
        self.listed().await;
        if let Some(mapping) = self.state.lock().await.tool_map.get(exposed_name) {
            return McpToolOf::Server(mapping.server.clone());
        }
        let Some((part, tool)) = exposed_name.strip_prefix("mcp__").and_then(|rest| rest.split_once("__")) else {
            return McpToolOf::Unknown;
        };
        if tool.is_empty() {
            return McpToolOf::Unknown;
        }
        let servers: Vec<String> = self.load_config().into_keys().filter(|server| safe_name_with_fallback(server, "server") == part).collect();
        match servers.as_slice() {
            [] => McpToolOf::Unknown,
            [one] => McpToolOf::Server(one.clone()),
            _ => McpToolOf::Undecided,
        }
    }

    pub async fn mapping_for_exposed_name(self: &Arc<Self>, exposed_name: &str) -> Result<McpToolMapping, String> {
        self.listed().await;
        let guard = self.state.lock().await;
        guard
            .tool_map
            .get(exposed_name)
            .cloned()
            .ok_or_else(|| format!("Unknown MCP tool: {exposed_name}"))
    }

    pub async fn execute_operation(
        self: &Arc<Self>,
        policy: &ToolPolicy,
        operation: Value,
        sink: Option<&McpSink<'_>>,
    ) -> Result<Value, ToolError> {
        self.listed().await;
        let kind = field_str(&operation, "kind").ok_or_else(|| "kind is required".to_string())?;
        let args = operation
            .get("arguments")
            .cloned()
            .unwrap_or_else(|| json!({}));
        let mapping = {
            let guard = self.state.lock().await;
            guard
                .tool_map
                .values()
                .find(|m| m.tool == kind || m.kind == kind)
                .cloned()
        };
        if kind == "mcp_call" {
            let exposed_name = field_str(&args, "exposed_name")
                .ok_or_else(|| "exposed_name is required".to_string())?;
            let tool_arguments = args
                .get("tool_arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            return self
                .execute_mcp_call(
                    policy,
                    exposed_name,
                    tool_arguments,
                    operation.get("preview").cloned(),
                    &operation,
                    sink,
                )
                .await;
        }
        if let Some(mapping) = mapping {
            if mapping.kind == "tool" {
                mapping.refusal(policy)?;
                return Ok(self.execute_named_tool(&mapping, args, sink).await.map(|res| {
                    json!({
                        "context": res.content,
                        "sources": res.sources,
                        "generated": generated_of(&res),
                        "meta": {
                            "operation": "mcp_call",
                            "pending_operation": null,
                            "operation_result": {
                                "server": mapping.server,
                                "tool": mapping.tool,
                            }
                        }
                    })
                })?);
            }
        }
        Err(format!("Unsupported operation kind: {kind}").into())
    }

    pub async fn execute_named_tool(
        &self,
        mapping: &McpToolMapping,
        arguments: Value,
        sink: Option<&McpSink<'_>>,
    ) -> Result<ToolResult, String> {
        let guard = self.state.lock().await;
        let config = guard
            .last_config
            .get(&mapping.server)
            .cloned()
            .unwrap_or_else(|| json!({}));
        drop(guard);
        let spec = McpServerSpec::from_value(&mapping.server, &config)
            .ok_or_else(|| format!("MCP server {} is disabled or invalid", mapping.server))?;
        match mapping.kind.as_str() {
            "resource_read" => {
                field_str(&arguments, "uri").ok_or_else(|| "uri is required".to_string())?;
            }
            "prompt_get" => {
                field_str(&arguments, "name").ok_or_else(|| "name is required".to_string())?;
            }
            _ => {}
        }
        // A tool that says it only reads may be asked again if the
        // connection broke on the way; the others are asked once.
        let idempotent = mapping.kind != "tool" || mapping.read_only;
        let reply = {
            let (mapping, arguments) = (mapping.clone(), arguments.clone());
            self.with_client(&spec, idempotent, move |client| {
                let (mapping, arguments) = (mapping.clone(), arguments.clone());
                async move { request(&client, &mapping, &arguments).await }
            })
            .await?
        };
        let (mut result, media) = result_of_reply(mapping, reply);
        let filed = file_media(sink, media).await;
        if !filed.notes.is_empty() {
            result.content = [result.content.trim_end(), &filed.notes.join("\n")]
                .into_iter()
                .filter(|part| !part.is_empty())
                .collect::<Vec<_>>()
                .join("\n");
        }
        result.llm_images = filed.llm_images;
        if !filed.generated.is_empty() {
            result.payload = ToolPayload::Generated(GeneratedPayload { generated: filed.generated });
        }
        Ok(result)
    }

    pub async fn execute_mcp_call(
        self: &Arc<Self>,
        policy: &ToolPolicy,
        exposed_name: &str,
        arguments: Value,
        preview: Option<Value>,
        card: &Value,
        sink: Option<&McpSink<'_>>,
    ) -> Result<Value, ToolError> {
        let mapping = self.mapping_for_exposed_name(exposed_name).await?;
        mapping.refusal(policy)?;
        card_matches_mapping(card, &mapping)?;
        let result = self.execute_named_tool(&mapping, arguments, sink).await?;
        let content = result.content.clone();
        let sources = result.sources.clone();
        let operation_result = result.operation_result.clone().unwrap_or_else(|| {
            json!({
                "operation": "mcp_call",
                "mcp": {
                    "server": mapping.server,
                    "tool": mapping.tool,
                    "kind": mapping.kind,
                },
                "content": content.clone(),
            })
        });
        Ok(json!({
            "context": content,
            "sources": sources,
            "generated": generated_of(&result),
            "meta": {
                "operation": "mcp_call",
                "pending_operation": null,
                "operation_result": operation_result,
                "preview": preview.unwrap_or_else(|| json!({})),
            }
        }))
    }
}
