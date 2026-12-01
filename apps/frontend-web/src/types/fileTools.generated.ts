// Made from apps/backend-rs/src/ai_chat/fs_host.rs by its test
// `the_frontend_table_of_the_files_tools_is_generated`. Not to be edited:
// run `RAG_WRITE_GENERATED=1 cargo test --lib -- the_frontend_table_of_the_files_tools` and commit it.

import type { ChatToolInfo } from '../chat/types/chatTools.generated';

/** The files' tools of the server: what each does. */
export const FILE_TOOLS: Readonly<Record<string, Pick<ChatToolInfo, 'class'>>> = {
    search_rag: { class: 'read' },
    search_files: { class: 'read' },
    list_files: { class: 'read' },
    list_chat_files: { class: 'read' },
    read_file: { class: 'read' },
    open_original_file: { class: 'read' },
    view_file: { class: 'read' },
    inspect_file: { class: 'read' },
    grep_files: { class: 'read' },
    edit_file_replace: { class: 'edit_text' },
    edit_file_lines: { class: 'edit_text' },
    write_file: { class: 'edit_text' },
    move_file: { class: 'change_files' },
    delete_file: { class: 'change_files' },
    create_directory: { class: 'change_files' },
    photo_search: { class: 'read' },
    save_chat_files: { class: 'change_files' },
    present_files: { class: 'bookkeeping' },
    copy_to_chat: { class: 'read' },
};
