// Made from apps/backend-rs/src/ai_chat/tool_spec.rs by its test
// `the_frontend_types_are_generated_from_the_tools`. Not to be edited:
// run `RAG_WRITE_GENERATED=1 cargo test --lib -- the_frontend_types` and commit it.

export type ToolClass = 'read' | 'edit_text' | 'change_files' | 'outbound' | 'web_search' | 'http_request' | 'code' | 'delegate' | 'bookkeeping' | 'ask';

export type ToolJob = 'yt_dlp' | 'conversion' | 'upscale' | 'generation' | 'separation';

export interface ChatToolInfo {
    class: ToolClass;
    job?: ToolJob;
}

/** The chat's built-in tools: what each does, and the job its card starts. */
export const CHAT_TOOLS: Readonly<Record<string, ChatToolInfo>> = {
    search_rag: { class: 'read' },
    search_files: { class: 'read' },
    list_files: { class: 'read' },
    list_chat_files: { class: 'read' },
    read_file: { class: 'read' },
    open_original_file: { class: 'read' },
    inspect_file: { class: 'read' },
    grep_files: { class: 'read' },
    edit_file_replace: { class: 'edit_text' },
    edit_file_lines: { class: 'edit_text' },
    write_file: { class: 'edit_text' },
    move_file: { class: 'change_files' },
    delete_file: { class: 'change_files' },
    create_directory: { class: 'change_files' },
    yt_dlp_search: { class: 'outbound', job: 'yt_dlp' },
    yt_dlp_info: { class: 'outbound', job: 'yt_dlp' },
    yt_dlp_download: { class: 'outbound', job: 'yt_dlp' },
    yt_dlp_download_search: { class: 'outbound', job: 'yt_dlp' },
    photo_search: { class: 'read' },
    ffmpeg_convert: { class: 'outbound', job: 'conversion' },
    image_upscale: { class: 'outbound', job: 'upscale' },
    generate_image: { class: 'outbound', job: 'generation' },
    generate_music: { class: 'outbound', job: 'generation' },
    generate_music_turbo: { class: 'outbound', job: 'generation' },
    cover_music: { class: 'outbound', job: 'generation' },
    save_chat_files: { class: 'change_files' },
    separate_audio: { class: 'outbound', job: 'separation' },
    run_code: { class: 'code' },
    media_transcript: { class: 'read' },
    video_frames: { class: 'read' },
    present_files: { class: 'bookkeeping' },
    web_search: { class: 'web_search' },
    todo_write: { class: 'bookkeeping' },
    ask_user: { class: 'ask' },
    task: { class: 'delegate' },
    tool_search: { class: 'bookkeeping' },
    http_request: { class: 'http_request' },
    create_simulation: { class: 'bookkeeping' },
};
