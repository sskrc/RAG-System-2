//! The tests of `ai_harness::schema`, which need the server around them (the stores, the pools,
//! the tree).

#![allow(unused_imports)]
use crate::ai_chat::*;


#[cfg(test)]
mod tests {
    use super::*;

    /// The handler reads the aliases; the schema offers one name per filter,
    /// and nothing about the labels removed on 2026-09-21.
    #[test]
    fn photo_search_offers_one_name_per_filter() {
        let state = crate::api::test_support::test_chat();
        let tools = all_definitions(&state);
        let photo = tools.iter().find(|tool| tool.name == "photo_search").expect("photo_search");
        let properties = photo.parameters["properties"].as_object().expect("properties");
        for alias in ["person", "person_name", "person_names", "person_match", "camera", "camera_model", "place", "location", "from", "to", "dir_prefix"] {
            assert!(!properties.contains_key(alias), "{alias}");
        }
        for name in ["people", "cameras", "places", "date_from", "date_to", "dir_prefixes", "media_type"] {
            assert!(properties.contains_key(name), "{name}");
        }
        assert!(!photo.description.contains("ラベル"), "{}", photo.description);
    }

    #[test]
    fn write_file_offers_one_location_argument() {
        let state = crate::api::test_support::test_chat();
        let tools = all_definitions(&state);
        let write = tools.iter().find(|tool| tool.name == "write_file").expect("write_file");
        let properties = write.parameters["properties"].as_object().expect("properties");
        assert!(properties.contains_key("target"));
        assert!(!properties.contains_key("filename"), "{properties:?}");
        assert_eq!(write.parameters["required"], json!(["target", "content"]));
        let described = properties["target"]["description"].as_str().unwrap_or("");
        assert!(described.contains("ファイル名まで"), "{described}");
    }

    fn properties_of<'a>(tools: &'a [ToolDef], name: &str) -> &'a serde_json::Map<String, Value> {
        tools
            .iter()
            .find(|tool| tool.name == name)
            .unwrap_or_else(|| panic!("{name}"))
            .parameters["properties"]
            .as_object()
            .expect("properties")
    }

    /// One destination per tool: a folder and a name side
    /// by side, undescribed, is the shape that broke `write_file`. The
    /// handlers still read `path` / `parent_path` / `targets`. `source_uuid`
    /// is no argument at all: files are named by path only
    /// (doc-code-mismatches-2026-10-06.md).
    #[test]
    fn save_and_present_tools_offer_one_location_argument() {
        let state = crate::api::test_support::test_chat();
        let tools = all_definitions(&state);
        for name in ["yt_dlp_download", "yt_dlp_download_search"] {
            let properties = properties_of(&tools, name);
            for alias in ["path", "parent_path"] {
                assert!(!properties.contains_key(alias), "{name}: {alias}");
            }
            let described = properties["output_path"]["description"].as_str().unwrap_or("");
            assert!(described.contains("ファイル名まで"), "{name}: {described}");
        }
        let upscale = properties_of(&tools, "image_upscale");
        for alias in ["source_uuid", "path", "parent_path"] {
            assert!(!upscale.contains_key(alias), "image_upscale: {alias}");
        }
        assert!(upscale.contains_key("source") && upscale.contains_key("output_path"));
        let present = properties_of(&tools, "present_files");
        let mut names = present.keys().map(String::as_str).collect::<Vec<_>>();
        names.sort_unstable();
        assert_eq!(names, ["note", "paths"]);
    }

    /// The edit tools keep the argument names other harnesses use
    /// (chat-prompt-fixed-overhead-2026-09-29.md), but the description says
    /// which argument each alias stands for, so it cannot be read as a second
    /// one to combine. One sentence per tool, not one per argument: that is
    /// about half the characters.
    #[test]
    fn edit_tool_aliases_say_what_they_alias() {
        let state = crate::api::test_support::test_chat();
        let tools = all_definitions(&state);
        for (tool, sentence, pairs) in [
            (
                "edit_file_replace",
                "oldString と old は search、newString と new は replace、diff は patch、replaceAll は replace_all の別名です。",
                &[("oldString", "search"), ("old", "search"), ("newString", "replace"), ("new", "replace"), ("diff", "patch"), ("replaceAll", "replace_all")][..],
            ),
            (
                "edit_file_lines",
                "start は start_line、end は end_line、new_content は replacement の別名です。",
                &[("start", "start_line"), ("end", "end_line"), ("new_content", "replacement")][..],
            ),
        ] {
            let def = tools.iter().find(|def| def.name == tool).expect(tool);
            assert!(def.description.contains(sentence), "{tool}: {}", def.description);
            let properties = properties_of(&tools, tool);
            for (alias, canonical) in pairs {
                assert!(properties.contains_key(*alias) && properties.contains_key(*canonical), "{tool}: {alias} / {canonical}");
            }
        }
    }
}
