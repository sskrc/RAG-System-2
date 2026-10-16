use super::*;

pub(super) async fn run_chat_request(
    state: Arc<ApiState>,
    uid: u32,
    request: ChatRequest,
    accept_language: Option<String>,
    tx: mpsc::Sender<Value>,
) {
    let backend = match resolve_chat_backend(&state, request.model_id.as_deref()) {
        Ok(backend) => backend,
        Err(error) => {
            let _ = tx
                .send(json_event(
                    "token",
                    [("content", Value::String(format!("(エラー: {})", shown_error(&error))))],
                ))
                .await;
            let _ = tx.send(json!({"type":"done"})).await;
            return;
        }
    };
    let language = language::resolve_reply_language(
        request.language.as_deref(),
        accept_language.as_deref(),
        &crate::api::config::resolve_app_config(&state).default_language,
    );
    let approval = ApprovalPolicy::from_request(&state, &request);
    let request_text = normalize_whitespace(&request.text);
    let attachment_context = prepare_attachment_context(
        &state,
        uid,
        &request,
        &request_text,
        language,
        &Progress::Status { tx: tx.clone() },
    )
    .await;
    let effective_prompt = request_message_content(&request, &attachment_context);
    // An answered card: the server's own sentence as `system`, the card and
    // its result as what a tool returned, ahead of the user message (SC-56,
    // SD-70). The user message holds only what the user sent.
    let followup = operation_followup(&state, uid, &request, language);
    let tool_defs = build_tool_definitions(&state, request.model_id.as_deref()).await;
    let tool_schema = native_tool_schema(&tool_defs);
    let tools_enabled = !tool_schema.is_empty();
    let mut messages = Vec::new();
    // The user's message and the empty assistant row go in before the first
    // token: a turn whose reader walks away still ends up in the
    // conversation (ai-chat-session-storage-2026-09-23.md).
    let turn = begin_turn(
        &state,
        uid,
        &request,
        &effective_prompt,
        followup.as_ref().map(|followup| followup.system.as_str()),
        &tx,
    )
    .await;
    let system_content = if tools_enabled {
        system_prompt(&tool_defs, language, &approval)
    } else {
        direct_system_prompt(language)
    };
    let history: Vec<Value> = match turn.as_ref() {
        Some(turn) => {
            // What this turn sends no matter what: the history gets what the
            // window has left after it.
            let fixed_tokens = estimate_tokens(&system_content)
                + estimate_tokens(&serde_json::to_string(&tool_schema).unwrap_or_default())
                + estimate_tokens(&effective_prompt)
                + followup.as_ref().map_or(0, |followup| estimate_tokens(&followup.text));
            // The last step's window; the first turn has none, and no history.
            let window = state
                .ai_chat_store
                .get_session(&turn.session_id, uid)
                .ok()
                .flatten()
                .and_then(|session| session.last_context_length)
                .and_then(|length| u64::try_from(length).ok());
            load_history(&state, &turn.session_id, turn.user_seq, window, fixed_tokens)
        }
        None => Vec::new(),
    };
    let normalized_history_count = history.len();
    messages.push(json!({
        "role": "system",
        "content": system_content,
    }));
    messages.extend(history);
    if let Some(followup) = followup.as_ref() {
        followup.splice_into(&mut messages);
    }
    let mut selected_parent_path = "/".to_string();
    if let Some(selected_uuid) = request.selected_file_uuid.as_deref() {
        let selected_uuid = selected_uuid.trim();
        if !selected_uuid.is_empty() {
            if let Ok(Some(inode)) = state.metadata.get_inode_by_uuid(selected_uuid) {
                if check_visible(&state, &inode, uid) {
                    if let Ok(path) = crate::util::get_full_path(state.metadata.as_ref(), inode.id)
                    {
                        selected_parent_path = if inode.kind == FileKind::Directory {
                            normalize_virtual_path(&path)
                        } else {
                            virtual_parent_and_name(&path).0
                        };
                        messages.push(json!({
                            "role": "user",
                            "content": format!("選択中のファイルpath: {path}"),
                        }));
                    }
                }
            }
        }
    }
    messages.push(json!({"role": "user", "content": effective_prompt}));
    let mut ctx = ChatSessionState {
        mode: if tools_enabled {
            "native_tools".to_string()
        } else {
            "direct_no_tool".to_string()
        },
        language,
        // An attachment, or an earlier turn that read something, is in the
        // window already (SC-51).
        confirm_reads: selected_chat_model(&state, request.model_id.as_deref())
            .is_some_and(|row| row.confirm_reads),
        // A turn that brings an attachment, or answers a card (its result is
        // in the prompt), has read; so has a conversation that did before.
        has_read: !request.attachments.is_empty()
            || followup.is_some()
            || turn
                .as_ref()
                .is_some_and(|turn| conversation_has_read(&state, &turn.session_id)),
        ..Default::default()
    };
    // Put on the conversation now, not only when the turn ends: a turn that
    // is cut off still left the attachment in the history (SD-65).
    if ctx.has_read {
        if let Some(turn) = turn.as_ref() {
            mark_conversation_read(&state, &turn.session_id);
        }
    }
    let mut final_reply = String::new();
    let mut final_thinking = String::new();
    let mut loop_messages = messages.clone();
    let mut last_tool_turn_had_retryable_error = false;
    let mut last_tool_turn_had_result = false;
    let mut retryable_error_reprompt_count = 0usize;
    let mut generic_completion_reprompt_count = 0usize;
    let mut unfinished_work_reprompted = false;
    let max_agent_steps = agent_max_steps();
    let mut step = 1usize;

    log_chat_trace(
        "chat_request",
        || json!({
            "mode": ctx.mode,
            "session_id": request.session_id.clone(),
            "normalized_history_count": normalized_history_count,
            "message_count": messages.len(),
            "tools_enabled": tools_enabled,
            "tools_count": tool_schema.len(),
            "tool_names": tool_defs.iter().map(|tool| tool.name.clone()).collect::<Vec<_>>(),
            "permission_mode": approval.mode_label(),
            "auto_approve_kinds": approval.auto_kinds.iter().cloned().collect::<Vec<_>>(),
            "selected_file_uuid": request.selected_file_uuid.clone(),
            "text": request_text.clone(),
            "effective_prompt": effective_prompt.clone(),
            "initial_messages": messages.clone(),
        }),
    )
    .await;

    let mut stopped = false;
    while max_agent_steps == 0 || step <= max_agent_steps {
        if turn_stopped() {
            stopped = true;
            break;
        }
        log_chat_trace(
            "llm_input",
            || json!({
                "step": step,
                "mode": ctx.mode,
                "message_count": loop_messages.len(),
                "messages": loop_messages.clone(),
                "tools_count": if tools_enabled { tool_schema.len() } else { 0 },
                "tool_names": if tools_enabled {
                    tool_defs.iter().map(|tool| tool.name.clone()).collect::<Vec<_>>()
                } else {
                    Vec::<String>::new()
                },
            }),
        )
        .await;
        let reply = match chat_once(
            &state,
            &backend,
            loop_messages.clone(),
            if tools_enabled {
                Some(tool_schema.clone())
            } else {
                None
            },
            true,
            Some(&tx),
            Some(&tx),
            Some(step),
        )
        .await
        {
            Ok(reply) => reply,
            Err(error) => {
                // What streamed before the failure is not kept: the row
                // holds the error alone.
                take_back_draft(&tx, &mut ctx, step, "", None).await;
                let message = format!("(エラー: {})", shown_error(&error));
                let _ = tx
                    .send(json_event(
                        "token",
                        [("content", Value::String(message.clone()))],
                    ))
                    .await;
                let _ = tx.send(json!({"type":"done"})).await;
                if let Some(turn) = turn.as_ref() {
                    finish_turn(
                        &state,
                        turn,
                        &ctx,
                        &message,
                        &final_thinking,
                        MessageStatus::Error,
                    );
                }
                return;
            }
        };

        // The gauge in the composer: the latest step's prompt is the whole
        // window as it stands, so this replaces the last value instead of
        // adding to it (chat-context-gauge-2026-09-22.md).
        if let Some(usage) = reply.usage {
            ctx.context_usage = Some(usage);
            let mut fields = vec![("step".to_string(), Value::Number(step.into()))];
            if let Some(object) = usage.to_json().as_object() {
                fields.extend(object.iter().map(|(key, value)| (key.clone(), value.clone())));
            }
            let _ = tx.send(json_event("context", fields)).await;
        }

        log_chat_trace(
            "llm_output",
            || json!({
                "step": step,
                "mode": ctx.mode,
                "content": reply.content.clone(),
                "thinking": reply.thinking.clone(),
                "tool_calls": reply.tool_calls.iter().map(|call| json!({
                    "id": call.id,
                    "name": call.name,
                    "arguments": call.arguments,
                })).collect::<Vec<_>>(),
            }),
        )
        .await;
        if !reply.thinking.trim().is_empty() {
            final_thinking.push_str(&reply.thinking);
        }
        let reply_content = reply.content.clone();
        ctx.transcript.push(json!({
            "step": step,
            "llm_raw_response_chunk_count": reply.raw_chunk_count,
            "parsed": {
                "content": reply.content,
                "thinking": reply.thinking,
                "tool_calls": reply.tool_calls.iter().map(|call| json!({
                    "id": call.id,
                    "name": call.name,
                    "arguments": call.arguments,
                })).collect::<Vec<_>>(),
            }
        }));
        loop_messages.push(assistant_message_from_reply(&reply));

        // Stopped while the model was writing: the reply stops where the
        // stream did, and what the screen shows is the answer (PA-194).
        if turn_stopped() {
            final_reply = reply_content.clone();
            stopped = true;
            break;
        }

        if !reply.tool_calls.is_empty() && !reply_content.is_empty() {
            take_back_draft(&tx, &mut ctx, step, &reply_content, None).await;
        }

        if reply.tool_calls.is_empty() {
            if last_tool_turn_had_retryable_error && retryable_error_reprompt_count < 2 {
                retryable_error_reprompt_count += 1;
                if !reply_content.is_empty() {
                    take_back_draft(&tx, &mut ctx, step, &reply_content, Some("retryable_error"))
                        .await;
                }
                final_reply.clear();
                loop_messages.push(retryable_tool_error_reprompt(&ctx));
                last_tool_turn_had_retryable_error = false;
                last_tool_turn_had_result = false;
                step += 1;
                continue;
            }
            // Not while work is visibly unfinished, once per turn, and not
            // on the last step, where the answer would be lost to the
            // step-limit notice (ai-chat-write-file-args-2026-09-27.md).
            if !unfinished_work_reprompted
                && (max_agent_steps == 0 || step < max_agent_steps)
            {
                if let Some(reprompt) =
                    unfinished_work_reprompt(&ctx.file_operations, &ctx.todos, ctx.language)
                {
                    unfinished_work_reprompted = true;
                    if !reply_content.is_empty() {
                        take_back_draft(&tx, &mut ctx, step, &reply_content, Some("unfinished_work"))
                            .await;
                    }
                    final_reply.clear();
                    loop_messages.push(reprompt);
                    last_tool_turn_had_result = false;
                    step += 1;
                    continue;
                }
            }
            if last_tool_turn_had_result
                && generic_completion_reprompt_count < 2
                && is_generic_help_reply(&reply_content)
            {
                generic_completion_reprompt_count += 1;
                take_back_draft(&tx, &mut ctx, step, &reply_content, Some("generic_reply")).await;
                final_reply.clear();
                loop_messages.push(generic_tool_result_reprompt(ctx.language));
                last_tool_turn_had_result = false;
                step += 1;
                continue;
            }
            // Already on screen: its `draft_token`s are the answer.
            final_reply = reply_content.clone();
            break;
        }

        last_tool_turn_had_retryable_error = false;
        last_tool_turn_had_result = false;
        for call in reply.tool_calls {
            if turn_stopped() {
                stopped = true;
                break;
            }
            let signature = call_signature(&call.name, &call.arguments);
            let start_event = json_event(
                "tool_start",
                [
                    ("tool", Value::String(call.name.clone())),
                    ("label", Value::String(call.name.clone())),
                    (
                        "detail",
                        Value::String(tool_call_detail(&call.name, &call.arguments)),
                    ),
                    ("call_id", Value::String(call.id.clone())),
                    ("step", Value::Number(step.into())),
                ],
            );
            let _ = tx.send(start_event.clone()).await;
            ctx.tool_trace.push(start_event);
            let started = Instant::now();
            let outcome = if let Some(refusal) = ctx.repeat_guard.refusal(&call.name, &signature) {
                Err(refusal)
            } else if let Err(refusal) = offered_tool(&tool_defs, &call.name) {
                Err(refusal)
            } else {
                let dispatched = dispatch_parent_tool(
                    &state,
                    uid,
                    &call,
                    step,
                    &selected_parent_path,
                    request.model_id.as_deref(),
                    &approval,
                    &tx,
                    &mut ctx,
                    turn.as_ref(),
                );
                // A running tool is dropped when the user stops the turn: its
                // child processes are killed on drop and its scratch files
                // removed (PA-194).
                tokio::select! {
                    outcome = dispatched => outcome,
                    _ = until_turn_stopped() => {
                        stopped = true;
                        Err(STOPPED_TOOL_ERROR.to_string())
                    }
                }
            };
            match outcome {
                Ok(result) => {
                    // Full access / "always allow" run the operation now instead
                    // of ending the turn (chat-agent-upgrade-2026-09-20.md).
                    let (mut result, still_pending) =
                        settle_pending_result(&state, uid, &approval, result).await;
                    result.duration_ms = Some(started.elapsed().as_millis());
                    result.mode = Some(ctx.mode.clone());
                    let tool_returned_error = result.error.is_some();
                    if let Some(error) = result.error.as_deref() {
                        if error_is_permanent(error) {
                            result.retryable = Some(false);
                        }
                    }
                    if tool_returned_error {
                        ctx.note_failed_call(&call, signature.clone(), &result);
                        last_tool_turn_had_retryable_error =
                            result.retryable.unwrap_or(true) || last_tool_turn_had_retryable_error;
                    } else {
                        ctx.file_operations.record(&call.name, &call.arguments, None);
                        if result.auto_approved.is_some() {
                            // An operation ran: storage is not what the
                            // earlier failures saw.
                            ctx.repeat_guard.forget();
                        }
                    }
                    if let Some(pending) = still_pending {
                        // 承認時はサーバー側に登録した内容だけを実行する
                        register_pending_operation(
                            &state,
                            &pending,
                            uid,
                            turn.as_ref().map(|turn| turn.session_id.as_str()),
                        );
                        ctx.pending_operations.push(pending.clone());
                        result.pending_operation = Some(pending.clone());
                        let event = result.clone().into_event();
                        ctx.tool_trace.push(event.clone());
                        let _ = tx.send(event).await;
                        ctx.final_answer = final_reply.clone();
                        ctx.final_context = result.content.clone();
                        ctx.raw_outputs = json!({
                            "architecture": "rust_tool_loop",
                            "tool_mode": ctx.mode,
                            "mcp": mcp_host_status(false).await,
                            "transcript": ctx.transcript,
                            "final_answer": final_reply,
                            "workflow_state": {
                                "pending_operations": ctx.pending_operations,
                            },
                            "available_tools": tool_schema,
                        });
                        name_first_turn(
                            &state,
                            uid,
                            turn.as_ref(),
                            request.model_id.as_deref(),
                            &request.text,
                            &final_reply,
                            &tx,
                        )
                        .await;
                        send_metadata_and_done(&tx, &ctx).await;
                        // The turn is over even though the answer is not:
                        // the conversation holds the card the user has to
                        // click, and the continuation appends to this row.
                        if let Some(turn) = turn.as_ref() {
                            finish_turn(
                                &state,
                                turn,
                                &ctx,
                                &final_reply,
                                &final_thinking,
                                MessageStatus::Complete,
                            );
                        }
                        return;
                    }

                    if !tool_returned_error
                        && should_merge_sources(&call.name)
                        && !result.sources.is_empty()
                    {
                        merge_unique_items(&mut ctx.sources, &result.sources);
                    }
                    if !tool_returned_error
                        && call.name == "present_files"
                        && !result.presented_files.is_empty()
                    {
                        merge_unique_items(&mut ctx.presented_files, &result.presented_files);
                    }
                    let event = event_result_for_user(&call.name, result.clone()).into_event();
                    ctx.tool_trace.push(event.clone());
                    let _ = tx.send(event).await;
                    let tool_message = tool_result_message(&result, &ctx);
                    last_tool_turn_had_result = true;
                    log_chat_trace(
                        "tool_result_to_ai",
                        || json!({
                            "step": step,
                            "tool": call.name,
                            "call_id": call.id,
                            "tool_message": tool_message.clone(),
                        }),
                    )
                    .await;
                    loop_messages.push(tool_message);
                }
                Err(error) => {
                    let permanent = error_is_permanent(&error);
                    let mut result = ToolResult::err(&call.name, &call.id, step, error);
                    if permanent {
                        result.retryable = Some(false);
                    }
                    result.duration_ms = Some(started.elapsed().as_millis());
                    result.mode = Some(ctx.mode.clone());
                    ctx.note_failed_call(&call, signature, &result);
                    last_tool_turn_had_retryable_error =
                        result.retryable.unwrap_or(true) || last_tool_turn_had_retryable_error;
                    let event = result.clone().into_event();
                    ctx.tool_trace.push(event.clone());
                    let _ = tx.send(event).await;
                    let tool_message = tool_result_message(&result, &ctx);
                    last_tool_turn_had_result = true;
                    log_chat_trace(
                        "tool_result_to_ai",
                        || json!({
                            "step": step,
                            "tool": call.name,
                            "call_id": call.id,
                            "tool_message": tool_message.clone(),
                        }),
                    )
                    .await;
                    loop_messages.push(tool_message);
                }
            }
        }
        if stopped {
            break;
        }
        step += 1;
    }

    if !stopped && max_agent_steps > 0 && step > max_agent_steps && final_reply.trim().is_empty() {
        final_reply = "最大ステップ数に到達しました。現在の Tool 実行結果から判断できる範囲で処理を停止しました。".to_string();
        let _ = tx
            .send(json_event(
                "token",
                [("content", Value::String(final_reply.clone()))],
            ))
            .await;
    }

    ctx.final_answer = final_reply.clone();
    ctx.final_context = effective_prompt.clone();
    ctx.raw_outputs = json!({
        "architecture": "rust_tool_loop",
        "tool_mode": ctx.mode,
        "mcp": mcp_host_status(false).await,
        "transcript": ctx.transcript,
        "final_answer": final_reply,
        "final_thinking": final_thinking,
        "workflow_state": {
            "pending_operations": ctx.pending_operations,
        },
        "available_tools": tool_schema,
    });
    name_first_turn(
        &state,
        uid,
        turn.as_ref(),
        request.model_id.as_deref(),
        &request.text,
        &final_reply,
        &tx,
    )
    .await;
    send_metadata_and_done(&tx, &ctx).await;
    if let Some(turn) = turn.as_ref() {
        // A closed channel means the reader is gone. The loop was let run to
        // the end anyway, so the answer is here when they come back — it is
        // just marked as the interrupted turn it was.
        // Nobody reading any more — neither the first reader nor anyone who
        // came back to follow the turn.
        let reader_left = turn_has_reader(&turn.session_id)
            .map(|has_reader| !has_reader)
            .unwrap_or_else(|| tx.is_closed());
        let status = if stopped || reader_left {
            MessageStatus::Stopped
        } else {
            MessageStatus::Complete
        };
        finish_turn(&state, turn, &ctx, &final_reply, &final_thinking, status);
    }
}

/// What a tool that was running when the user stopped the turn reports.
const STOPPED_TOOL_ERROR: &str = "stopped by the user";

/// Step `step`'s `draft_token`s were not the answer after all: the client
/// takes them back out of the answer and files the text in the trace, where
/// a reload finds it too (ai-chat-answer-streaming-2026-09-28.md).
/// `discarded` names the reprompt that threw a finished-looking reply away.
/// Blank text only takes the draft back.
async fn take_back_draft(
    tx: &mpsc::Sender<Value>,
    ctx: &mut ChatSessionState,
    step: usize,
    content: &str,
    discarded: Option<&str>,
) {
    let mut fields = vec![
        ("content".to_string(), Value::String(content.to_string())),
        ("step".to_string(), Value::Number(step.into())),
    ];
    if let Some(reason) = discarded {
        fields.push(("discarded".to_string(), Value::String(reason.to_string())));
    }
    let event = json_event("assistant_text", fields);
    if !content.trim().is_empty() {
        ctx.tool_trace.push(event.clone());
    }
    let _ = tx.send(event).await;
}

pub(super) async fn send_metadata_and_done(tx: &mpsc::Sender<Value>, ctx: &ChatSessionState) {
    let metadata = json!({
        "type": "metadata",
        "phase": "final",
        "sources": ctx.sources,
        "presented_files": ctx.presented_files,
        "context": ctx.final_context,
        "tool_trace": ctx.tool_trace,
        "query_profile": {},
        "tool_plan": null,
        "raw_outputs": ctx.raw_outputs,
        "mode": ctx.mode,
        "context_usage": ctx.context_usage.map(ContextUsage::to_json),
    });
    let _ = tx.send(metadata).await;
    let _ = tx.send(json!({"type":"done"})).await;
}

/// A call is only dispatched for a tool this loop offered. The model may
/// still name one it was not given (a tool taken out of the schema, one a
/// switch turned off, an old alias): that is an error the model reads, not a
/// call that runs. Only the subagent loop used to check, so a tool removed
/// from the parent's schema still ran when named (AR-61).
pub(super) fn offered_tool(tool_defs: &[ToolDef], name: &str) -> Result<(), String> {
    if tool_defs.iter().any(|tool| tool.name == name) {
        return Ok(());
    }
    Err(format!(
        "{name} は使えません。使える tools: {}",
        tool_defs
            .iter()
            .map(|tool| tool.name.as_str())
            .collect::<Vec<_>>()
            .join(", ")
    ))
}

pub(super) fn should_merge_sources(tool_name: &str) -> bool {
    matches!(
        tool_name,
        "search_rag"
            | "open_original_file"
            | "photo_search"
            | MEDIA_TRANSCRIPT_TOOL
            | VIDEO_FRAMES_TOOL
    )
}

fn should_send_sources(tool_name: &str) -> bool {
    matches!(
        tool_name,
        "search_rag" | "open_original_file" | MEDIA_TRANSCRIPT_TOOL | VIDEO_FRAMES_TOOL
    )
}

pub(super) fn event_result_for_user(tool_name: &str, mut result: ToolResult) -> ToolResult {
    let status_text = if result.error.is_some() {
        "Tool execution failed."
    } else {
        "Tool execution completed. The result was returned to the AI."
    };
    let default_summary = if is_web_search_tool_event(tool_name) {
        trim_text(&web_search_result_for_user(&result.content), 700)
    } else {
        trim_text(&result.content, 900)
    };
    if result.summary.is_none() && !default_summary.is_empty() {
        result.summary = Some(default_summary);
    }
    if is_mcp_tool_event(tool_name) {
        let summary = if is_web_search_tool_event(tool_name) {
            trim_text(&web_search_result_for_user(&result.content), 700)
        } else {
            trim_text(&result.content, 700)
        };
        if result.summary.is_none() && !summary.is_empty() {
            result.summary = Some(summary.clone());
        }
        result.content = result
            .summary
            .clone()
            .unwrap_or_else(|| status_text.to_string());
        if result.auto_approved.is_none() {
            result.operation_result = None;
        }
        result.raw = None;
    } else if tool_name != "present_files"
        // run_code's content is what the panel shows -- the stdout and the
        // traceback. Folding it into a 900-character summary would leave the
        // user with "正常終了" and nothing to read.
        && tool_name != "run_code"
        && !tool_name.starts_with("ffmpeg_")
        && !tool_name.starts_with("yt_dlp_download")
    {
        let summary = trim_text(&result.content, 900);
        if result.summary.is_none() && !summary.is_empty() {
            result.summary = Some(summary);
        }
        result.content = result
            .summary
            .clone()
            .unwrap_or_else(|| status_text.to_string());
        result.images.clear();
        if result.auto_approved.is_none() {
            result.operation_result = None;
        }
        result.raw = None;
    }
    if tool_name != "present_files" {
        result.presented_files.clear();
    }
    if !should_send_sources(tool_name) {
        result.sources.clear();
        result.source_count = None;
    }
    result
}

fn is_mcp_tool_event(tool_name: &str) -> bool {
    is_web_search_tool_event(tool_name) || tool_name.starts_with("mcp__")
}

pub(super) fn is_web_search_tool_event(tool_name: &str) -> bool {
    tool_name == "web_search" || tool_name == "mcp__searxng__web_search"
}

pub(super) fn tool_call_detail(tool_name: &str, arguments: &Value) -> String {
    if is_web_search_tool_event(tool_name) {
        if let Some(query) = field_str(arguments, "query").or_else(|| field_str(arguments, "q")) {
            let mut parts = vec![format!("query: {}", trim_text(query, 220))];
            if let Some(categories) = field_str(arguments, "categories") {
                parts.push(format!("categories: {}", trim_text(categories, 80)));
            }
            return parts.join(" / ");
        }
    }
    if tool_name == "run_code" {
        return run_code_call_detail(arguments);
    }
    if let Some(detail) = common_tool_call_detail(tool_name, arguments) {
        return detail;
    }
    let compact = ai_visible_arguments(arguments);
    trim_text(
        &serde_json::to_string(&compact).unwrap_or_else(|_| "{}".to_string()),
        500,
    )
}

/// The one line worth showing next to `run_code` while it runs.
///
/// The generic path would paste the first 200 characters of a multi-line
/// script into a single-line slot. The panel shows the whole source in its
/// own block once the result lands, so all this needs to say is what the
/// script starts with and which files went in.
fn run_code_call_detail(arguments: &Value) -> String {
    let mut parts = Vec::new();
    if let Some(code) = field_str_any(arguments, &["code", "source", "script", "python"]) {
        if let Some(line) = code
            .lines()
            .map(str::trim)
            .find(|line| !line.is_empty() && !line.starts_with('#'))
        {
            parts.push(trim_text(line, 120));
        }
    }
    let inputs = run_code_input_paths(arguments);
    if !inputs.is_empty() {
        parts.push(format!("input: {}", trim_text(&inputs.join(", "), 160)));
    }
    if as_bool(arguments.get("save_outputs")).unwrap_or(false) {
        parts.push("save_outputs".to_string());
    }
    parts.join(" / ")
}

fn common_tool_call_detail(tool_name: &str, arguments: &Value) -> Option<String> {
    let keys: &[&str] = match tool_name {
        "search_rag" => &["query", "queries", "query_match", "top_k"],
        "search_files" => &[
            "query",
            "exact_name",
            "include_dirs",
            "max_results",
            "max_depth",
        ],
        "list_files" => &["target", "max_entries"],
        "read_file" | "open_original_file" => &["target", "query", "start_line", "end_line", "limit", "max_chars"],
        MEDIA_TRANSCRIPT_TOOL => &["target", "start", "end", "query"],
        VIDEO_FRAMES_TOOL => &["target", "timestamps", "start", "end", "count", "query"],
        "grep_files" => &["pattern", "path", "glob", "max_results"],
        "task" => &["description", "agent", "model_id"],
        "inspect_file" => &["target"],
        "edit_file_replace" => &["target", "search", "old", "oldString", "replace_all"],
        "edit_file_lines" => &["target", "start_line", "start", "end_line", "end"],
        "write_file" => &["target", "filename", "overwrite"],
        "move_file" => &["target", "destination", "new_name"],
        "delete_file" => &["target"],
        "create_directory" => &["target"],
        "yt_dlp_search" => &["query", "search_source", "source", "limit", "max_results"],
        "yt_dlp_info" => &["url"],
        "yt_dlp_download" => &[
            "url",
            "urls",
            "query",
            "queries",
            "search_source",
            "source",
            "format",
            "target_format",
            "parent_path",
            "output_path",
            "limit",
        ],
        "yt_dlp_download_search" => &[
            "query",
            "queries",
            "search_source",
            "source",
            "format",
            "target_format",
            "parent_path",
            "output_path",
            "limit",
        ],
        "photo_search" => &[
            "query",
            "queries",
            "query_match",
            "person",
            "people",
            "person_name",
            "person_names",
            "people_match",
            "person_match",
            "camera",
            "cameras",
            "camera_match",
            "place",
            "places",
            "place_match",
            "date_from",
            "date_to",
            "limit",
        ],
        "ffmpeg_convert" => &["source", "sources", "target_format", "quality"],
        "image_upscale" => &[
            "source",
            "path",
            "output_path",
            "parent_path",
            "model_id",
            "save_to_storage",
        ],
        "present_files" => &["path", "paths", "target", "targets", "note", "description"],
        "run_code" => &[
            "code",
            "source",
            "script",
            "python",
            "input_files",
            "inputs",
            "files",
            "save_outputs",
            "output_parent_path",
        ],
        _ => return None,
    };
    let parts = keys
        .iter()
        .filter_map(|key| {
            arguments.get(*key).and_then(|value| {
                if value.is_null() {
                    None
                } else {
                    Some(format!("{key}: {}", display_argument_value(value, 180)))
                }
            })
        })
        .collect::<Vec<_>>();
    if parts.is_empty() {
        None
    } else {
        Some(trim_text(&parts.join(" / "), 500))
    }
}

fn display_argument_value(value: &Value, limit: usize) -> String {
    match value {
        Value::String(text) => trim_text(text, limit),
        Value::Array(items) => {
            let values = items
                .iter()
                .take(5)
                .map(|item| display_argument_value(item, 80))
                .collect::<Vec<_>>();
            let suffix = if items.len() > 5 { ", ..." } else { "" };
            format!("[{}{}]", values.join(", "), suffix)
        }
        Value::Object(_) => trim_text(
            &serde_json::to_string(&ai_visible_argument_value(value))
                .unwrap_or_else(|_| "{}".to_string()),
            limit,
        ),
        other => trim_text(&other.to_string(), limit),
    }
}

fn ai_visible_arguments(value: &Value) -> Value {
    match value {
        Value::Object(map) => {
            let mut out = Map::new();
            for (key, item) in map.iter() {
                let key_lower = key.to_ascii_lowercase();
                if key_lower.contains("token")
                    || key_lower.contains("secret")
                    || key_lower.contains("password")
                    || key_lower.contains("authorization")
                    || key_lower.contains("cookie")
                    || key_lower.contains("api_key")
                {
                    continue;
                }
                out.insert(key.clone(), ai_visible_argument_value(item));
            }
            Value::Object(out)
        }
        other => ai_visible_argument_value(other),
    }
}

fn ai_visible_argument_value(value: &Value) -> Value {
    match value {
        Value::String(text) => Value::String(trim_text(text, 240)),
        Value::Array(items) => Value::Array(
            items
                .iter()
                .take(10)
                .map(ai_visible_argument_value)
                .collect(),
        ),
        Value::Object(map) => {
            let mut out = Map::new();
            for (key, item) in map.iter().take(20) {
                out.insert(key.clone(), ai_visible_argument_value(item));
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

fn web_search_result_for_user(content: &str) -> String {
    let mut lines = Vec::new();
    let mut skipping_header = true;
    for line in content.lines() {
        let trimmed = line.trim();
        if skipping_header
            && (trimmed.is_empty()
                || trimmed.starts_with("Query:")
                || trimmed.starts_with("Search URL:")
                || trimmed.starts_with("Categories:")
                || trimmed.starts_with("Language:")
                || trimmed.starts_with("Time range:")
                || trimmed.starts_with("Safesearch:"))
        {
            continue;
        }
        skipping_header = false;
        lines.push(line);
    }
    let result = lines.join("\n").trim().to_string();
    if result.is_empty() {
        content.trim().to_string()
    } else {
        result
    }
}

fn agent_max_steps() -> usize {
    crate::common::env::env_optional_string("AI_AGENT_MAX_STEPS")
        .and_then(|value| value.parse::<isize>().ok())
        .map(|value| value.max(0) as usize)
        .unwrap_or(DEFAULT_AGENT_MAX_STEPS)
}

pub(super) fn retryable_tool_error_reprompt(ctx: &ChatSessionState) -> Value {
    let last_failed = ctx
        .failed_calls
        .last()
        .cloned()
        .unwrap_or_else(|| json!({}));
    json!({
        "role": "user",
        "content": format!(
            "前回の Tool 実行結果には retryable な error が含まれています。\n\
             Tool 結果の error / hint / recommended_retry / workflow_state を読み、別 Tool または別引数で解決できる場合は次の Tool Call を返してください。\n\
             同じ Tool を同じ引数で繰り返してはいけません。\n\
             まだユーザー依頼が完了していないのに、用件を聞き返すだけの最終回答で終了してはいけません。\n\
             どうしても続行不能な場合だけ、その理由と必要な追加情報を最終回答してください。\n\
             {}\n\
             failed_call:\n{}",
            ctx.language.reply_instruction(),
            serde_json::to_string_pretty(&last_failed).unwrap_or_else(|_| "{}".to_string())
        )
    })
}

/// The nudges are instructions to the model, written once in Japanese like
/// the rest of the prompt; only the language of the answer they ask for
/// follows the turn. This one used to ask for the final answer "in
/// Japanese" whatever the user's language (AR-35).
fn generic_tool_result_reprompt(language: language::ReplyLanguage) -> Value {
    json!({
        "role": "user",
        "content": format!(
            "直前の Tool 実行結果は既に会話に含まれています。元のユーザー依頼と Tool 結果を読み、必要なら次の Tool Call を返してください。完了できる場合は、用件を聞き返すのではなく、Tool 結果に基づいて最終回答してください。{}",
            language.reply_instruction()
        ),
    })
}

fn is_generic_help_reply(content: &str) -> bool {
    let text = normalize_whitespace(content).to_ascii_lowercase();
    if text.is_empty() {
        return false;
    }
    text.contains("どのようなお手伝い")
        || text.contains("何か知りたいこと")
        || text.contains("お気軽にお申し付け")
        || text.contains("ご要望をお聞かせ")
        || text.contains("how can i help")
        || text.contains("what would you like")
}

const CHAT_GPU_PRIORITY_LEASE_SECONDS: u64 = 30;
const CHAT_GPU_PRIORITY_REFRESH_SECONDS: u64 = 10;

fn chat_gpu_priority_enabled() -> bool {
    crate::common::env::env_raw("AI_CHAT_GPU_PRIORITY")
        .map(|value| {
            !matches!(
                value.trim().to_lowercase().as_str(),
                "0" | "false" | "no" | "off"
            )
        })
        .unwrap_or(true)
}

fn chat_gpu_priority_linger_seconds() -> u64 {
    crate::common::env::env_u64("AI_CHAT_GPU_PRIORITY_LINGER_SECONDS", 15)
}

/// Marks the GPU group as interactively busy for the duration of a chat
/// turn. Batch index workers refuse new slot grants and pause at their next
/// item boundary while the claim is live, so the chat model gets the GPU as
/// soon as the currently running item finishes. The claim leases out after
/// 30s if this process dies, and lingers briefly after the turn so
/// back-to-back conversation turns are not interleaved with batch work.
/// Resource group of the model row the chat turn runs on; batch workers on
/// this group yield to interactive turns. A hosted API sits in its own
/// group, so the claim pauses nothing.
pub(super) fn chat_gpu_group(state: &ApiState, model_id: Option<&str>) -> String {
    chat_group(state, model_id)
}

/// How long chat claims may keep a GPU group's batch work paused without a
/// break, and how long the break is (security-review-2026-10-06.md SR-68).
/// Chat goes first by design, but a user who kept typing (or sending) held
/// every user's indexing, captions and transcription back for as long as
/// they kept at it. After `CHAT_PRIORITY_MAX_RUN` of claims with no gap, no
/// chat claim on the group is raised or renewed for `CHAT_PRIORITY_COOLDOWN`,
/// so the batch workers get the GPU back for a while.
const CHAT_PRIORITY_MAX_RUN: Duration = Duration::from_secs(10 * 60);
const CHAT_PRIORITY_COOLDOWN: Duration = Duration::from_secs(60);

/// A group's current run of chat claims.
#[derive(Debug, Default)]
struct PriorityRun {
    started: Option<Instant>,
    last: Option<Instant>,
    cooldown_until: Option<Instant>,
}

impl PriorityRun {
    /// Whether a claim may be raised or renewed at `now`. A run ends when no
    /// claim came for longer than `gap` (every claim has leased out by then).
    fn admit(&mut self, now: Instant, gap: Duration) -> bool {
        if self.cooldown_until.is_some_and(|until| now < until) {
            return false;
        }
        self.cooldown_until = None;
        let lapsed = self.last.is_none_or(|last| now.saturating_duration_since(last) > gap);
        let started = match self.started {
            Some(started) if !lapsed => started,
            _ => now,
        };
        if now.saturating_duration_since(started) >= CHAT_PRIORITY_MAX_RUN {
            *self = Self {
                cooldown_until: Some(now + CHAT_PRIORITY_COOLDOWN),
                ..Self::default()
            };
            return false;
        }
        self.started = Some(started);
        self.last = Some(now);
        true
    }
}

/// Whether a chat claim on `group` may be raised or renewed now
/// (`PriorityRun`).
fn chat_priority_admitted(group: &str) -> bool {
    static RUNS: OnceLock<std::sync::Mutex<HashMap<String, PriorityRun>>> = OnceLock::new();
    let gap = Duration::from_secs(CHAT_GPU_PRIORITY_LEASE_SECONDS);
    RUNS.get_or_init(Default::default)
        .lock()
        .map(|mut runs| runs.entry(group.to_string()).or_default().admit(Instant::now(), gap))
        .unwrap_or(true)
}

pub(super) struct ChatGpuPriorityGuard {
    state: Arc<ApiState>,
    pub(super) group: String,
    holder: String,
    /// Whether the claim was raised at the start. Not during a group's
    /// cooldown (`PriorityRun`): then the turn does not wait for the batch
    /// workers to yield, since they have not been asked to.
    pub(super) claimed: bool,
    refresher: tokio::task::JoinHandle<()>,
}

impl ChatGpuPriorityGuard {
    pub(super) fn start(state: Arc<ApiState>, model_id: Option<&str>) -> Option<Self> {
        if !chat_gpu_priority_enabled() {
            return None;
        }
        let group = chat_gpu_group(&state, model_id);
        Self::start_for_group(state, group)
    }

    /// The same claim on `group`, under the same rules: off with
    /// `AI_CHAT_GPU_PRIORITY=off`, and not raised during the group's break
    /// (SR-68). The chat's media tools raise it on the group whisper runs in.
    pub(super) fn start_for_group(state: Arc<ApiState>, group: String) -> Option<Self> {
        if !chat_gpu_priority_enabled() {
            return None;
        }
        let holder = format!("ai-chat-{}", uuid::Uuid::new_v4());
        let claimed = chat_priority_admitted(&group);
        if claimed {
            if let Err(error) =
                state
                    .task_queue
                    .set_group_priority(&group, &holder, CHAT_GPU_PRIORITY_LEASE_SECONDS)
            {
                tracing::warn!(%error, "AI chat failed to raise the GPU priority");
                return None;
            }
        }
        let refresher = tokio::spawn({
            let state = state.clone();
            let group = group.clone();
            let holder = holder.clone();
            async move {
                loop {
                    tokio::time::sleep(Duration::from_secs(CHAT_GPU_PRIORITY_REFRESH_SECONDS))
                        .await;
                    if chat_priority_admitted(&group) {
                        let _ = state.task_queue.set_group_priority(
                            &group,
                            &holder,
                            CHAT_GPU_PRIORITY_LEASE_SECONDS,
                        );
                    } else {
                        // The group's break: let go now instead of when the
                        // lease runs out.
                        let _ = state.task_queue.clear_group_priority(&group, &holder, 0);
                    }
                }
            }
        });
        Some(Self {
            state,
            group,
            holder,
            claimed,
            refresher,
        })
    }

    pub(super) fn finish(self) {
        drop(self);
    }
}

impl Drop for ChatGpuPriorityGuard {
    /// However the turn ends — `finish`, or a panic that skips it — the
    /// refresher stops and the claim is let go. Without this a panicking
    /// turn left the refresher renewing the claim forever, and the group's
    /// batch work stopped until a restart (PA-251).
    fn drop(&mut self) {
        self.refresher.abort();
        let _ = self.state.task_queue.clear_group_priority(
            &self.group,
            &self.holder,
            chat_gpu_priority_linger_seconds(),
        );
    }
}

fn chat_typing_standby_seconds() -> u64 {
    crate::common::env::env_u64("AI_CHAT_TYPING_STANDBY_SECONDS", 15)
}

/// The fastest one user may raise the typing standby
/// (security-review-2026-10-06.md SR-68). The page pings at most every 4
/// seconds while the user types.
const CHAT_TYPING_MIN_INTERVAL: Duration = Duration::from_secs(3);

/// Whether `uid` may raise the typing standby at `now`; records it when so.
fn typing_ping_allowed(uid: u32, now: Instant) -> bool {
    static LAST: OnceLock<std::sync::Mutex<HashMap<u32, Instant>>> = OnceLock::new();
    let Ok(mut last) = LAST.get_or_init(Default::default).lock() else {
        return true;
    };
    if last
        .get(&uid)
        .is_some_and(|at| now.saturating_duration_since(*at) < CHAT_TYPING_MIN_INTERVAL)
    {
        return false;
    }
    last.insert(uid, now);
    true
}

/// Called by the frontend while the user is typing in the chat box. Raises
/// the GPU priority claim ahead of the actual request so the batch workers
/// are already paused (and models unloaded) by the time the user hits send.
/// The claim expires on its own once the input has been quiet for the
/// standby window, so no explicit release is needed.
#[derive(Debug, Clone, Deserialize, Default)]
pub struct ChatActivityRequest {
    /// The row the chat is switched to, so standby claims its group.
    #[serde(default)]
    pub model_id: Option<String>,
}

pub async fn chat_activity(
    headers: HeaderMap,
    State(state): State<Arc<ApiState>>,
    body: Option<Json<ChatActivityRequest>>,
) -> StatusCode {
    if !chat_gpu_priority_enabled() {
        return StatusCode::OK;
    }
    // One user, one ping every few seconds; and the group's run of chat
    // claims has a length after which it takes a break
    // (security-review-2026-10-06.md SR-68).
    let uid = extract_uid(&headers);
    if !typing_ping_allowed(uid, Instant::now()) {
        return StatusCode::TOO_MANY_REQUESTS;
    }
    let model_id = body.and_then(|Json(request)| request.model_id);
    let group = chat_gpu_group(&state, model_id.as_deref());
    if !chat_priority_admitted(&group) {
        return StatusCode::OK;
    }
    if let Err(error) = state.task_queue.set_group_priority(
        &group,
        &format!("ai-chat-typing-{uid}"),
        chat_typing_standby_seconds(),
    ) {
        tracing::warn!(%error, "AI chat typing standby failed");
    }
    StatusCode::OK
}

fn send_status_stage(tx: &mpsc::Sender<Value>, stage: &str) {
    let _ = tx.try_send(json!({"type": "status", "stage": stage}));
}

/// GPU slot holders that have not yet yielded to the chat turn. A batch
/// worker keeps its slot while paused (to resume in place) but publishes a
/// "yield" marker, so busy = held - yielded.
fn gpu_busy_holders(state: &Arc<ApiState>, group: &str) -> i64 {
    let held = state.task_queue.group_slot_count(group).unwrap_or(0);
    let yielded = state
        .task_queue
        .group_slot_count(&format!("yield:{group}"))
        .unwrap_or(0);
    held - yielded
}

/// Wait (at most `limit`) for the batch workers holding `group` to reach an
/// item boundary and yield to a raised claim; `on_wait` is called once if
/// there is anything to wait for.
pub(super) async fn wait_for_batch_to_yield(
    state: &Arc<ApiState>,
    group: &str,
    limit: Duration,
    on_wait: impl FnOnce(),
) {
    if gpu_busy_holders(state, group) <= 0 {
        return;
    }
    on_wait();
    let deadline = Instant::now() + limit;
    while Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(500)).await;
        if gpu_busy_holders(state, group) <= 0 {
            return;
        }
    }
}

/// Report "queue_wait" while batch workers still hold the GPU, waiting
/// (bounded) for them to yield.
async fn wait_for_gpu_slots(state: &Arc<ApiState>, group: &str, tx: &mpsc::Sender<Value>) {
    wait_for_batch_to_yield(state, group, Duration::from_secs(60), || {
        send_status_stage(tx, "queue_wait")
    })
    .await;
}

fn ollama_model_matches(loaded: &str, wanted: &str) -> bool {
    let normalize = |name: &str| name.trim().trim_end_matches(":latest").to_string();
    normalize(loaded) == normalize(wanted)
}

/// Emit "model_loading" until the model is resident, then "inference"
/// (prompt evaluation before the first token). The frontend ignores status
/// events once real tokens arrive, so this poller can run concurrently with
/// the actual chat request.
fn spawn_model_status_poller(
    state: Arc<ApiState>,
    tx: mpsc::Sender<Value>,
    backend: ChatBackend,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        match backend {
            ChatBackend::Ollama(cfg) => ollama_model_status(&state, &cfg, &tx).await,
            ChatBackend::OpenAi(cfg) => openai_model_status(&cfg, &tx).await,
        }
    })
}

/// llama-server answers `/health` with 503 while a model loads; a hosted API
/// has no such route (`None`). One probe decides, so a cloud API is never
/// polled in a loop (openai-compatible-chat-provider-2026-09-19.md §10-2);
/// only a genuinely loading llama-server gets the same bounded wait as Ollama.
async fn openai_model_status(cfg: &OpenAiConfig, tx: &mpsc::Sender<Value>) {
    use crate::common::openai_compat as oai;
    let loading = |status: Option<reqwest::StatusCode>| {
        status == Some(reqwest::StatusCode::SERVICE_UNAVAILABLE)
    };
    let health = oai::llama_server_health(oai::client(), &cfg.endpoint, Duration::from_secs(3)).await;
    if !loading(health) {
        send_status_stage(tx, "inference");
        return;
    }
    send_status_stage(tx, "model_loading");
    for _ in 0..240 {
        tokio::time::sleep(Duration::from_millis(500)).await;
        let health =
            oai::llama_server_health(oai::client(), &cfg.endpoint, Duration::from_secs(3)).await;
        if !loading(health) {
            break;
        }
    }
    send_status_stage(tx, "inference");
}

/// Emit `model_downloading` (with the pulled blob's bytes) while a pull of
/// the chat model is registered, `model_loading` while Ollama loads it, and
/// `inference` once `/api/ps` lists it. Each stage change is one event; a
/// download re-sends whenever its byte count moves (the 500 ms poll is the
/// throttle). The loop is bounded while loading, but a download keeps it
/// alive for as long as the pull runs, since that is what the user waits on
/// (ollama-pull-progress-in-chat-2026-09-20.md).
async fn ollama_model_status(state: &ApiState, cfg: &OllamaConfig, tx: &mpsc::Sender<Value>) {
    let target_model = cfg.chat_model.clone();
    // Shared client so the poll carries X-Internal-Token (needed when
    // Ollama sits behind a remote AI gateway).
    let client = state.ai_client.clone();
    let ps_url = ollama_url(&cfg.base_url, "api/ps");
    let mut last_sent: Option<Value> = None;
    let mut polls_without_download = 0usize;
    while polls_without_download < 240 {
        let loaded = match client
            .get(&ps_url)
            .timeout(Duration::from_secs(5))
            .send()
            .await
        {
            Ok(response) => crate::common::http::read_status_json(response)
                .await
                .and_then(|payload| {
                    payload
                        .get("models")
                        .and_then(Value::as_array)
                        .map(|models| {
                            models.iter().any(|model| {
                                model
                                    .get("name")
                                    .and_then(Value::as_str)
                                    .map(|name| ollama_model_matches(name, &target_model))
                                    .unwrap_or(false)
                            })
                        })
                })
                .unwrap_or(false),
            Err(_) => false,
        };
        if loaded {
            send_status_stage(tx, "inference");
            return;
        }
        let event = match active_pull(&cfg.base_url, &target_model) {
            Some(progress) => download_status_event(&progress),
            None => {
                polls_without_download += 1;
                json!({"type": "status", "stage": "model_loading"})
            }
        };
        if last_sent.as_ref() != Some(&event) {
            let _ = tx.try_send(event.clone());
            last_sent = Some(event);
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}

/// `{"type":"status","stage":"model_downloading","completed":N,"total":M}`;
/// the byte fields are absent until Ollama has resolved the manifest.
fn download_status_event(progress: &PullProgress) -> Value {
    let mut event = json!({"type": "status", "stage": "model_downloading"});
    if let Some(total) = progress.total {
        event["total"] = Value::from(total);
    }
    if let Some(completed) = progress.completed {
        event["completed"] = Value::from(completed);
    }
    event
}

pub(super) async fn chat_stream_inner(
    state: Arc<ApiState>,
    uid: u32,
    request: ChatRequest,
    accept_language: Option<String>,
    tx: mpsc::Sender<Value>,
) {
    let model_id = request.model_id.clone();
    let backend = resolve_chat_backend(&state, model_id.as_deref()).ok();
    let priority = ChatGpuPriorityGuard::start(state.clone(), model_id.as_deref());
    // Batch workers pause at the next item boundary once the priority claim
    // is up; surface that as "queue_wait" until they let go of the GPU.
    if let Some(guard) = priority.as_ref().filter(|guard| guard.claimed) {
        wait_for_gpu_slots(&state, &guard.group.clone(), &tx).await;
    }
    let status_poller =
        backend.map(|backend| spawn_model_status_poller(state.clone(), tx.clone(), backend));
    run_chat_request(state, uid, request, accept_language, tx).await;
    if let Some(poller) = status_poller {
        poller.abort();
    }
    if let Some(priority) = priority {
        priority.finish();
    }
}

/// What a turn was started under, and so what has to go on holding for it to
/// go on: a session, or no sign-in at all while authentication was off.
#[derive(Clone)]
pub(super) enum TurnBinding {
    Session(crate::api::auth::SessionBinding),
    NoAuth(crate::common::no_auth::NoAuthBinding),
}

/// What holds a turn to the session it was started from: a task that stops it
/// as soon as the session ends (a logout announces itself, an expiry is seen
/// at the next look), and the look the loop takes itself before every step and
/// tool. A turn started with no sign-in (the no-auth mode) is held the same
/// way to authentication staying off: it runs as the operator, which stops
/// being what a request with no credentials is once authentication is on
/// (security-review-2026-10-12.md SE-30).
pub(super) fn bind_turn_to_session(
    state: &Arc<ApiState>,
    stop: &tokio_util::sync::CancellationToken,
    binding: Option<TurnBinding>,
) -> (Option<tokio::task::JoinHandle<()>>, Option<SessionAlive>) {
    match binding {
        None => (None, None),
        Some(TurnBinding::Session(binding)) => {
            let watcher = {
                let (state, stop, binding) = (state.clone(), stop.clone(), binding.clone());
                tokio::spawn(async move {
                    crate::api::auth::session_ended(state, binding).await;
                    stop.cancel();
                })
            };
            let state = state.clone();
            let alive: SessionAlive = Arc::new(move || binding.still_holds(&state));
            (Some(watcher), Some(alive))
        }
        Some(TurnBinding::NoAuth(binding)) => {
            let watcher = {
                let stop = stop.clone();
                tokio::spawn(async move {
                    crate::api::auth::no_auth_ended(binding).await;
                    stop.cancel();
                })
            };
            let alive: SessionAlive = Arc::new(move || binding.still_holds());
            (Some(watcher), Some(alive))
        }
    }
}

pub(super) async fn with_sse_stream(
    state: Arc<ApiState>,
    uid: u32,
    request: ChatRequest,
    accept_language: Option<String>,
    turn_guard: SessionTurnGuard,
    binding: Option<TurnBinding>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let (tx, rx) = mpsc::channel::<Value>(128);
    // A turn written into a conversation is relayed, so a reader who leaves
    // and comes back can join it where it is (live_turns.rs).
    let loop_tx = match request
        .session_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
    {
        Some(session_id) => relay_turn(session_id, tx),
        None => tx,
    };
    tokio::spawn(async move {
        // The turn goes on after its reader has gone, but not after the session
        // it was started from: a logout, a forced logout and a user who left
        // the directory all end it. Before each step and tool the loop looks at
        // the session itself (`session_alive`); this wakes it at once, and
        // stops a tool that is already running (SD-42).
        let stop = turn_guard.stop_token();
        let (watcher, session_alive) = bind_turn_to_session(&state, &stop, binding);
        run_turn_bound(
            stop,
            session_alive,
            chat_stream_inner(state, uid, request, accept_language, loop_tx),
        )
        .await;
        if let Some(watcher) = watcher {
            watcher.abort();
        }
        drop(turn_guard);
    });
    let stream = ReceiverStream::new(rx).map(|value| Ok::<Event, Infallible>(sse_event(value)));
    Sse::new(stream)
}

pub async fn chat(
    headers: HeaderMap,
    State(state): State<Arc<ApiState>>,
    session: Option<axum::Extension<crate::api::auth::SessionBinding>>,
    no_auth: Option<axum::Extension<crate::common::no_auth::NoAuthBinding>>,
    Json(request): Json<ChatRequest>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);
    let accept_language = headers
        .get(axum::http::header::ACCEPT_LANGUAGE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    // The conversation has to be the caller's before anything is keyed by its
    // id. The one-turn lock and the relay used to come first, so whoever knew
    // the id could hold someone's conversation at 409 and stream their own
    // turn into what its owner follows (security-review-2026-10-06.md SR-64).
    if let Some(session_id) = request
        .session_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
    {
        match state.ai_chat_store.get_session(session_id, uid) {
            Ok(Some(_)) => {}
            Ok(None) => {
                return (
                    StatusCode::NOT_FOUND,
                    Json(json!({
                        "error": "session_not_found",
                        "detail": "Chat session not found",
                    })),
                )
                    .into_response();
            }
            Err(error) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({"detail": error.to_string()})),
                )
                    .into_response();
            }
        }
    }
    let Some(turn_guard) = SessionTurnGuard::acquire(request.session_id.as_deref(), uid) else {
        // A code the page tells apart from a failed connection, so it can say
        // the previous answer is still being written and keep the message
        // (PA-194).
        return (
            StatusCode::CONFLICT,
            Json(json!({
                "error": "turn_in_progress",
                "detail": "This conversation is already answering",
            })),
        )
            .into_response();
    };
    // Never both: the middleware sets the one that its branch made.
    let binding = match (session, no_auth) {
        (Some(session), _) => Some(TurnBinding::Session(session.0)),
        (None, Some(no_auth)) => Some(TurnBinding::NoAuth(no_auth.0)),
        (None, None) => None,
    };
    with_sse_stream(state, uid, request, accept_language, turn_guard, binding)
        .await
        .into_response()
}

#[derive(Debug, Deserialize)]
pub struct StopTurnRequest {
    pub session_id: String,
}

/// Stops the caller's running turn in a conversation (the stop button, an
/// edit while answering): what was written so far is kept as the answer,
/// marked stopped (PA-194). 204 when a turn was stopped, 404 when none of
/// the caller's was running.
pub async fn stop(
    headers: HeaderMap,
    Json(request): Json<StopTurnRequest>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);
    if stop_turn(&request.session_id, uid) {
        StatusCode::NO_CONTENT
    } else {
        StatusCode::NOT_FOUND
    }
}

pub async fn status(headers: HeaderMap, State(state): State<Arc<ApiState>>) -> impl IntoResponse {
    let admin = state.is_admin_uid(extract_uid(&headers));
    (StatusCode::OK, Json(status_payload(&state, admin).await))
}

pub async fn execute_operation(
    headers: HeaderMap,
    State(state): State<Arc<ApiState>>,
    session: Option<axum::Extension<crate::api::auth::SessionBinding>>,
    no_auth: Option<axum::Extension<crate::common::no_auth::NoAuthBinding>>,
    Json(payload): Json<ExecuteOperationRequest>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);
    // An approved delegation runs the children's loops from this request, so
    // it is held to the session as a chat turn is: listed under the user
    // (a forced logout and a user who left reach it) and ended by the
    // session's end. It was a turn outside both, and went on as the user
    // after the logout (security-review-2026-10-12.md SE-31).
    let Some(turn_guard) = SessionTurnGuard::acquire(None, uid) else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({
                "detail": "turn registry is unavailable",
                "status": "error",
            })),
        );
    };
    let binding = match (session, no_auth) {
        (Some(session), _) => Some(TurnBinding::Session(session.0)),
        (None, Some(no_auth)) => Some(TurnBinding::NoAuth(no_auth.0)),
        (None, None) => None,
    };
    // クライアントが送ってきた operation は operation_id の参照としてのみ使い、
    // 実行内容はサーバー側に登録済みのものを使う(改変防止)。
    let operation_id = field_str(&payload.operation, "operation_id")
        .unwrap_or("")
        .to_string();
    let stored = match take_pending_operation(&state, &operation_id, uid) {
        Ok(stored) => stored,
        Err(error) => {
            return (
                StatusCode::CONFLICT,
                Json(json!({
                    "detail": error,
                    "status": "error",
                })),
            );
        }
    };
    // On its own task: a reload or a closed tab drops this request, and with
    // it the operation (a yt-dlp download runs for minutes) was cut off half
    // way and never put back — it had already been taken out (PA-252).
    let task_state = state.clone();
    let outcome = tokio::spawn(async move {
        let stop = turn_guard.stop_token();
        let (watcher, session_alive) = bind_turn_to_session(&task_state, &stop, binding);
        let result = run_turn_bound(stop, session_alive, execute_pending_operation(&task_state, uid, &stored)).await;
        if let Some(watcher) = watcher {
            watcher.abort();
        }
        drop(turn_guard);
        // Kept for the follow-up turn, which tells the model from this, not
        // from what the client sends (SC-56).
        let run = match &result {
            Ok(outcome) => OperationRun::Executed {
                operation: stored.clone(),
                context: outcome
                    .get("context")
                    .and_then(Value::as_str)
                    .filter(|text| !text.trim().is_empty())
                    .map(str::to_string)
                    .unwrap_or_else(|| {
                        serde_json::to_string(&outcome_for_model(outcome)).unwrap_or_else(|_| "{}".to_string())
                    }),
            },
            Err(error) => OperationRun::Failed { operation: stored.clone(), error: shown_error(error) },
        };
        record_operation_run(uid, &operation_id, run);
        if result.is_err() {
            // 実行失敗時は登録を戻し、ユーザーが原因解消後に再承認できるようにする
            restore_pending_operation(&task_state, stored, uid);
        }
        result
    })
    .await
    .unwrap_or_else(|error| Err(format!("the operation stopped: {error}")));
    let (status, result) = match outcome {
        Ok(value) => (StatusCode::OK, value),
        Err(error) => (
            StatusCode::BAD_REQUEST,
            json!({
                "detail": shown_error(&error),
                "status": "error",
            }),
        ),
    };
    (status, Json(result))
}

#[cfg(test)]
mod reply_language_tests {
    use super::*;

    /// AR-35: in an English turn, no nudge asks for the answer in Japanese,
    /// and each one carries the English reply instruction; so does the image
    /// description the vision model is asked for.
    #[test]
    fn an_english_turn_is_not_nudged_into_japanese() {
        let en = language::ReplyLanguage::En;
        let ctx = ChatSessionState {
            language: en,
            ..Default::default()
        };
        let mut ledger = FileOperationLedger::default();
        ledger.record("write_file", &json!({"target": "/a.txt"}), Some("denied"));
        let nudges = [
            generic_tool_result_reprompt(en).to_string(),
            retryable_tool_error_reprompt(&ctx).to_string(),
            unfinished_work_reprompt(&ledger, &[], en).unwrap().to_string(),
        ];
        for nudge in &nudges {
            assert!(!nudge.contains("日本語で"), "{nudge}");
            assert!(nudge.contains("Reply in natural English"), "{nudge}");
        }
        let prompt = en.image_description_prompt("what is this?");
        assert!(!prompt.contains("日本語"), "{prompt}");
        assert!(prompt.contains("in English"), "{prompt}");
    }
}

#[cfg(test)]
mod offered_tool_tests {
    use super::*;

    /// AR-61: a tool the loop did not offer is refused, whatever its name;
    /// the parent loop used to dispatch it anyway.
    #[test]
    fn only_an_offered_tool_is_dispatched() {
        let offered = vec![ToolDef {
            name: "search_rag".to_string(),
            description: String::new(),
            parameters: json!({}),
        }];
        assert!(offered_tool(&offered, "search_rag").is_ok());
        let refused = offered_tool(&offered, "media_search").unwrap_err();
        assert!(refused.contains("media_search") && refused.contains("search_rag"), "{refused}");
    }
}

#[cfg(test)]
mod priority_guard_tests {
    use super::*;

    /// PA-251: a turn that panics still lets go of the GPU priority it held.
    #[tokio::test]
    async fn a_panicking_turn_releases_the_gpu_priority() {
        crate::common::env::set_for_test("AI_CHAT_GPU_PRIORITY_LINGER_SECONDS", Some("0"));
        let state = crate::api::test_support::test_state();
        let guard = ChatGpuPriorityGuard::start(state.clone(), None).expect("priority is on by default");
        let group = guard.group.clone();
        assert!(state.task_queue.group_priority_active(&group).unwrap());
        let turn = tokio::spawn(async move {
            let _guard = guard;
            panic!("the turn failed");
        });
        assert!(turn.await.is_err());
        assert!(!state.task_queue.group_priority_active(&group).unwrap());
        crate::common::env::set_for_test("AI_CHAT_GPU_PRIORITY_LINGER_SECONDS", None);
    }
}

#[cfg(test)]
mod stop_tests {
    use super::*;

    /// PA-194: a turn the user stops keeps, as its answer, what had streamed
    /// to the screen, is stored as stopped, and lets the conversation take
    /// the next turn at once.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_stopped_turn_keeps_what_was_shown() {
        let state = crate::api::test_support::test_state();
        let base = super::super::openai::test_server::slow_stream_server().await;
        let mut config = state.config_store.load().unwrap().unwrap_or_default();
        config.ai_endpoints = Some(
            json!([{"service": "openai", "url": base, "group": "cloud", "model": "m", "id": "slow"}])
                .to_string(),
        );
        state.config_store.save(&config).unwrap();
        let session = state.ai_chat_store.create_session(1000, None, None).unwrap();
        let request = ChatRequest {
            text: "hello".to_string(),
            session_id: Some(session.id.clone()),
            ..Default::default()
        };

        let guard = SessionTurnGuard::acquire(Some(&session.id), 1000).unwrap();
        let stop = guard.stop_token();
        let (tx, mut rx) = mpsc::channel::<Value>(256);
        let turn = tokio::spawn(run_turn_stoppable(
            stop,
            run_chat_request(state.clone(), 1000, request, None, tx),
        ));
        let mut drafts = 0;
        while let Some(event) = tokio::time::timeout(std::time::Duration::from_secs(10), rx.recv())
            .await
            .expect("the model streamed")
        {
            if event.get("type").and_then(Value::as_str) == Some("draft_token") {
                drafts += 1;
                if drafts == 3 {
                    assert!(stop_turn(&session.id, 1000));
                }
            }
        }
        tokio::time::timeout(std::time::Duration::from_secs(5), turn)
            .await
            .expect("the turn ended soon after the stop")
            .unwrap();
        drop(guard);

        let messages = state.ai_chat_store.list_messages(&session.id).unwrap();
        let answer = messages
            .iter()
            .rev()
            .find(|message| message.role == crate::stores::ai_chat_store::MessageRole::Assistant)
            .expect("the answer row");
        assert!(answer.content.starts_with("t0t1t2"), "{:?}", answer.content);
        assert!(!answer.content.contains("t9"), "not the rest of the answer: {:?}", answer.content);
        assert_eq!(answer.status, MessageStatus::Stopped);
        assert!(SessionTurnGuard::acquire(Some(&session.id), 1000).is_some(), "free for the next turn");
    }
}

#[cfg(test)]
mod session_end_tests {
    use super::*;

    /// SD-42: logging a user out everywhere stops the turns that run as them,
    /// the one of a conversation and one with none.
    #[test]
    fn logging_a_user_out_everywhere_stops_their_turns() {
        let state = crate::api::test_support::test_state();
        let uid = 987_010;
        let in_conversation = SessionTurnGuard::acquire(Some("session-of-987010"), uid).unwrap();
        let without = SessionTurnGuard::acquire(None, uid).unwrap();
        let other = SessionTurnGuard::acquire(Some("session-of-987011"), uid + 1).unwrap();
        crate::api::auth::end_sessions_of(&state, uid).unwrap();
        assert!(in_conversation.stop_token().is_cancelled());
        assert!(without.stop_token().is_cancelled());
        assert!(!other.stop_token().is_cancelled());
    }

    /// A turn of the slow model, bound as `binding` says, and `cut` run when
    /// three tokens have been written. Returns once the turn is over, with
    /// the answer row it left.
    async fn turn_cut_after_three_tokens(
        state: &Arc<ApiState>,
        binding: Option<TurnBinding>,
        cut: impl FnOnce(),
    ) -> crate::stores::ai_chat_store::ChatMessage {
        let base = super::super::openai::test_server::slow_stream_server().await;
        let mut config = state.config_store.load().unwrap().unwrap_or_default();
        config.ai_endpoints = Some(
            json!([{"service": "openai", "url": base, "group": "cloud", "model": "m", "id": "slow"}])
                .to_string(),
        );
        state.config_store.save(&config).unwrap();
        let session = state.ai_chat_store.create_session(1000, None, None).unwrap();
        let request = ChatRequest {
            text: "hello".to_string(),
            session_id: Some(session.id.clone()),
            ..Default::default()
        };
        let guard = SessionTurnGuard::acquire(Some(&session.id), 1000).unwrap();
        let (watcher, alive) = bind_turn_to_session(state, &guard.stop_token(), binding);
        let (tx, mut rx) = mpsc::channel::<Value>(256);
        let turn = tokio::spawn(run_turn_bound(
            guard.stop_token(),
            alive,
            run_chat_request(state.clone(), 1000, request, None, tx),
        ));
        let (mut drafts, mut cut) = (0, Some(cut));
        while let Some(event) = tokio::time::timeout(std::time::Duration::from_secs(10), rx.recv())
            .await
            .expect("the model streamed")
        {
            if event.get("type").and_then(Value::as_str) == Some("draft_token") {
                drafts += 1;
                if drafts == 3 {
                    (cut.take().unwrap())();
                }
            }
        }
        tokio::time::timeout(std::time::Duration::from_secs(5), turn)
            .await
            .expect("the turn ended soon after the cut")
            .unwrap();
        if let Some(watcher) = watcher {
            watcher.abort();
        }
        drop(guard);
        let messages = state.ai_chat_store.list_messages(&session.id).unwrap();
        messages
            .into_iter()
            .rev()
            .find(|message| message.role == crate::stores::ai_chat_store::MessageRole::Assistant)
            .expect("the answer row")
    }

    /// SD-42: a turn that runs as a session stops when that session's row is
    /// deleted (a logout), without anyone pressing stop: it keeps what was
    /// written, marked stopped, and frees the conversation.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_turn_ends_with_the_session_it_was_started_from() {
        let state = crate::api::test_support::test_state();
        let cookie = crate::api::auth::issue_session(&state, 1000, false, None).unwrap();
        let (_, binding) = crate::api::auth::resolve_session_binding(&state, &cookie).unwrap();
        let answer = turn_cut_after_three_tokens(&state, Some(TurnBinding::Session(binding)), || {
            // The logout: the row goes, and the turn is told.
            assert!(crate::api::auth::end_session(&state, &cookie).is_some());
            crate::api::auth::announce_sessions_ended();
        })
        .await;
        assert!(!answer.content.contains("t9"), "not the rest of the answer: {:?}", answer.content);
        assert_eq!(answer.status, MessageStatus::Stopped);
    }

    /// SE-30: a turn started with no sign-in (authentication off) does not go
    /// on as the operator once authentication is turned on. The no-auth flag
    /// is the test thread's own, so this runs on one thread.
    #[tokio::test]
    async fn a_turn_started_without_a_sign_in_ends_when_authentication_is_turned_on() {
        let state = crate::api::test_support::test_state();
        crate::common::no_auth::set_auth_disabled(true);
        let binding = crate::common::no_auth::NoAuthBinding::now();
        let answer = turn_cut_after_three_tokens(&state, Some(TurnBinding::NoAuth(binding)), || {
            crate::common::no_auth::set_auth_disabled(false);
            crate::api::auth::announce_sessions_ended();
        })
        .await;
        assert!(!answer.content.contains("t9"), "not the rest of the answer: {:?}", answer.content);
        assert_eq!(answer.status, MessageStatus::Stopped);
    }
}

#[cfg(test)]
mod approved_operation_session_tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    /// Not 1000: a forced logout stops every turn of its uid, and the other
    /// tests' turns run in this process at the same time.
    const UID: u32 = 987_031;

    /// A chat completions endpoint that answers every request, after 200 ms,
    /// with one `search_files` call (a different query each time), and
    /// counts the requests.
    async fn tool_calling_server(count: Arc<AtomicUsize>) -> String {
        calling_server(count, "search_files").await
    }

    /// `tool_calling_server`, asking for the tool `tool` (one that takes a
    /// `query`).
    async fn calling_server(count: Arc<AtomicUsize>, tool: &'static str) -> String {
        use axum::routing::post;
        let app = axum::Router::new().route(
            "/v1/chat/completions",
            post(move || {
                let count = count.clone();
                async move {
                    let n = count.fetch_add(1, Ordering::SeqCst);
                    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                    let call = json!({"choices": [{"delta": {"tool_calls": [{
                        "index": 0,
                        "id": format!("call-{n}"),
                        "function": {"name": tool, "arguments": json!({"query": format!("q{n}")}).to_string()},
                    }]}}]});
                    let body = format!("data: {call}\n\ndata: [DONE]\n\n");
                    axum::response::Response::builder()
                        .header("Content-Type", "text/event-stream")
                        .body(axum::body::Body::from(body))
                        .unwrap()
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        format!("http://{address}/v1")
    }

    /// An approved delegation of one `explore` child on row `b`, the parent
    /// on row `a`, both served by `base`, running from a click of the
    /// session `uid` holds.
    fn start_approved_delegation(
        state: &Arc<ApiState>,
        uid: u32,
        base: &str,
    ) -> tokio::task::JoinHandle<axum::response::Response> {
        let mut config = state.config_store.load().unwrap().unwrap_or_default();
        config.ai_endpoints = Some(
            json!([
                {"service": "openai", "url": base, "group": "g0", "model": "m", "id": "a", "confirm_reads": false, "chat_default": true},
                {"service": "openai", "url": base, "group": "g1", "model": "m", "id": "b", "confirm_reads": false},
            ])
            .to_string(),
        );
        state.config_store.save(&config).unwrap();
        let pending = super::fs_helpers::pending_operation(
            super::subagent::TASK_DELEGATE_KIND,
            json!({
                "arguments": {"tasks": [{"description": "look", "prompt": "x", "agent": "explore", "model_id": "b"}]},
                "selected_parent_path": "/",
                "parent_model_id": "a",
                "language": "ja",
                "parent_has_read": false,
            }),
            "/".to_string(),
            String::new(),
            "delegate".to_string(),
            "",
        );
        let operation_id = field_str(&pending, "operation_id").unwrap().to_string();
        register_pending_operation(state, &pending, uid, None);
        let cookie = crate::api::auth::issue_session(state, uid, false, None).unwrap();
        let (_, binding) = crate::api::auth::resolve_session_binding(state, &cookie).unwrap();
        let mut headers = HeaderMap::new();
        headers.insert("X-User-ID", uid.to_string().parse().unwrap());
        let state = state.clone();
        tokio::spawn(async move {
            execute_operation(
                headers,
                State(state),
                Some(axum::Extension(binding)),
                None,
                Json(ExecuteOperationRequest {
                    operation: json!({"operation_id": operation_id}),
                    user_id: None,
                }),
            )
            .await
            .into_response()
        })
    }

    /// SE-31: an approved delegation runs the children's loops from the
    /// click, so it ends with the session that clicked, as a chat turn does
    /// (SD-42). A forced logout used to leave the child asking its row and
    /// running tools as the user, and the report came back in the answer.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn an_approved_delegation_ends_with_the_session_that_approved_it() {
        crate::common::env::set_for_test("AI_SUBAGENT_MAX_STEPS", Some("6"));
        let state = crate::api::test_support::test_state();
        let requests = Arc::new(AtomicUsize::new(0));
        let base = tool_calling_server(requests.clone()).await;
        let call = start_approved_delegation(&state, UID, &base);
        let started = std::time::Instant::now();
        while requests.load(Ordering::SeqCst) < 2 {
            assert!(started.elapsed() < std::time::Duration::from_secs(10), "the child ran");
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        crate::api::auth::end_sessions_of(&state, UID).unwrap();
        let at_end = requests.load(Ordering::SeqCst);
        let response = tokio::time::timeout(std::time::Duration::from_secs(5), call)
            .await
            .expect("the approval's answer came soon after the logout")
            .unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(600)).await;
        let after = requests.load(Ordering::SeqCst);
        crate::common::env::set_for_test("AI_SUBAGENT_MAX_STEPS", None);
        assert!(after <= at_end + 1, "the child went on asking its row: {at_end} -> {after}");
        assert_eq!(response.status(), StatusCode::BAD_REQUEST, "a stopped run is not a report");
    }

    /// SE-31: a tool the child has started is dropped when the session ends,
    /// as the parent's is (PA-194), not left to run as the user until its
    /// own timeout. The child's search waits on a SearXNG that never answers
    /// (the search's timeout is 20 s); the logout ends the approval's answer
    /// and the search's connection at once.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_tool_a_child_is_running_is_dropped_when_the_session_ends() {
        use axum::routing::get;
        let _env = SEARXNG_ENV_TEST_LOCK.lock().await;
        // Counts the searches that came in and the ones still waiting: a
        // dropped request frees its handler.
        let arrived = Arc::new(AtomicUsize::new(0));
        let waiting = Arc::new(AtomicUsize::new(0));
        struct Waiting(Arc<AtomicUsize>);
        impl Drop for Waiting {
            fn drop(&mut self) {
                self.0.fetch_sub(1, Ordering::SeqCst);
            }
        }
        let (arrived_in, waiting_in) = (arrived.clone(), waiting.clone());
        let app = axum::Router::new().route(
            "/search",
            get(move || {
                let (arrived, waiting) = (arrived_in.clone(), waiting_in.clone());
                async move {
                    arrived.fetch_add(1, Ordering::SeqCst);
                    waiting.fetch_add(1, Ordering::SeqCst);
                    let _held = Waiting(waiting);
                    tokio::time::sleep(std::time::Duration::from_secs(60)).await;
                    "{}"
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        crate::common::env::set_for_test("SEARXNG_URL", Some(&format!("http://{address}")));
        let state = crate::api::test_support::test_state();
        let base = calling_server(Arc::new(AtomicUsize::new(0)), "web_search").await;
        let call = start_approved_delegation(&state, UID + 1, &base);
        let started = std::time::Instant::now();
        while arrived.load(Ordering::SeqCst) < 1 {
            assert!(started.elapsed() < std::time::Duration::from_secs(10), "the child searched");
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        crate::api::auth::end_sessions_of(&state, UID + 1).unwrap();
        let answered = tokio::time::timeout(std::time::Duration::from_secs(5), call).await;
        let dropped = {
            let until = std::time::Instant::now();
            while waiting.load(Ordering::SeqCst) > 0 && until.elapsed() < std::time::Duration::from_secs(3) {
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
            waiting.load(Ordering::SeqCst) == 0
        };
        crate::common::env::set_for_test("SEARXNG_URL", None);
        let response = answered.expect("the answer came soon after the logout, not after the search's timeout");
        assert_eq!(response.unwrap().status(), StatusCode::BAD_REQUEST);
        assert!(dropped, "the search was left running");
    }
}

#[cfg(test)]
mod session_owner_tests {
    use super::*;

    /// security-review-2026-10-06.md SR-64: a turn sent into someone else's
    /// conversation is refused before the lock and the relay are taken, so
    /// the owner's next turn and their follow are untouched.
    #[tokio::test]
    async fn a_turn_for_someone_elses_conversation_takes_nothing() {
        let state = crate::api::test_support::test_state();
        let session = state.ai_chat_store.create_session(1000, None, None).unwrap();
        let mut headers = HeaderMap::new();
        headers.insert("X-User-ID", "2000".parse().unwrap());
        let request = ChatRequest {
            text: "hello".to_string(),
            session_id: Some(session.id.clone()),
            ..Default::default()
        };
        let response = chat(headers, State(state.clone()), None, None, Json(request))
            .await
            .into_response();
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        assert_eq!(turn_has_reader(&session.id), None, "no relay was registered");
        assert!(
            SessionTurnGuard::acquire(Some(&session.id), 1000).is_some(),
            "the owner's conversation is not locked"
        );
        // An id that is nobody's is refused the same way.
        let mut headers = HeaderMap::new();
        headers.insert("X-User-ID", "1000".parse().unwrap());
        let request = ChatRequest {
            text: "hello".to_string(),
            session_id: Some("no-such-session".to_string()),
            ..Default::default()
        };
        let response = chat(headers, State(state), None, None, Json(request)).await.into_response();
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
    }
}

#[cfg(test)]
mod chat_priority_tests {
    use super::*;

    /// security-review-2026-10-06.md SR-68: claims renewed without a gap
    /// stop being admitted after `CHAT_PRIORITY_MAX_RUN`, stay refused for
    /// the cooldown, and are admitted again after it.
    #[test]
    fn a_run_of_claims_takes_a_break() {
        let gap = Duration::from_secs(CHAT_GPU_PRIORITY_LEASE_SECONDS);
        let start = Instant::now();
        let mut run = PriorityRun::default();
        let mut at = start;
        while at.duration_since(start) < CHAT_PRIORITY_MAX_RUN {
            assert!(run.admit(at, gap), "{:?}", at.duration_since(start));
            at += Duration::from_secs(10);
        }
        assert!(!run.admit(at, gap), "the run is over");
        assert!(!run.admit(at + Duration::from_secs(30), gap), "still in the break");
        assert!(run.admit(at + CHAT_PRIORITY_COOLDOWN, gap), "a new run after the break");
    }

    #[test]
    fn a_gap_longer_than_a_lease_starts_a_new_run() {
        let gap = Duration::from_secs(CHAT_GPU_PRIORITY_LEASE_SECONDS);
        let start = Instant::now();
        let mut run = PriorityRun::default();
        assert!(run.admit(start, gap));
        let late = start + CHAT_PRIORITY_MAX_RUN - Duration::from_secs(5);
        assert!(run.admit(late, gap));
        // Quiet for longer than a lease: the claims had all run out.
        assert!(run.admit(late + gap + Duration::from_secs(1), gap));
        assert!(run.admit(late + gap + Duration::from_secs(60), gap), "counted from the new start");
    }

    #[test]
    fn one_user_pings_at_most_every_few_seconds() {
        let now = Instant::now();
        assert!(typing_ping_allowed(4_242_001, now));
        assert!(!typing_ping_allowed(4_242_001, now + Duration::from_secs(1)));
        assert!(typing_ping_allowed(4_242_002, now + Duration::from_secs(1)), "another user");
        assert!(typing_ping_allowed(4_242_001, now + CHAT_TYPING_MIN_INTERVAL));
    }

    #[tokio::test]
    async fn a_ping_too_soon_is_refused() {
        let state = crate::api::test_support::test_state();
        let mut headers = HeaderMap::new();
        headers.insert("X-User-ID", "4242003".parse().unwrap());
        assert_eq!(chat_activity(headers.clone(), State(state.clone()), None).await, StatusCode::OK);
        assert_eq!(
            chat_activity(headers, State(state), None).await,
            StatusCode::TOO_MANY_REQUESTS
        );
    }
}
