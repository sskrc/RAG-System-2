// Made from apps/backend-rs/src/ai_chat/fs_host.rs by its test
// `the_frontend_table_of_the_files_tools_is_generated`. Not to be edited:
// run `RAG_WRITE_GENERATED=1 cargo test --lib -- the_frontend_table_of_the_files_tools` and commit it.

import type { ChatToolInfo } from '@rag-system/ai-types/chatTools';

/** The files' tools of the server: what each does and who provides it. */
export const FILE_TOOLS: Readonly<Record<string, ChatToolInfo>> = {
    search_rag: { class: 'read', provider: 'builtin:files' },
    search_files: { class: 'read', provider: 'builtin:files' },
    list_files: { class: 'read', provider: 'builtin:files' },
    list_chat_files: { class: 'read', provider: 'builtin:files' },
    read_file: { class: 'read', provider: 'builtin:files' },
    open_original_file: { class: 'read', provider: 'builtin:files' },
    inspect_file: { class: 'read', provider: 'builtin:files' },
    grep_files: { class: 'read', provider: 'builtin:files' },
    edit_file_replace: { class: 'edit_text', provider: 'builtin:files' },
    edit_file_lines: { class: 'edit_text', provider: 'builtin:files' },
    write_file: { class: 'edit_text', provider: 'builtin:files' },
    move_file: { class: 'change_files', provider: 'builtin:files' },
    delete_file: { class: 'change_files', provider: 'builtin:files' },
    create_directory: { class: 'change_files', provider: 'builtin:files' },
    photo_search: { class: 'read', provider: 'builtin:photos' },
    save_chat_files: { class: 'change_files', provider: 'builtin:files' },
    present_files: { class: 'bookkeeping', provider: 'builtin:files' },
};
