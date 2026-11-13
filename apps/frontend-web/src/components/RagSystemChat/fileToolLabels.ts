import type { ChatTools } from '@sskrc/chat-ui/chatHost';
import { FILE_TOOLS } from '../../types/fileTools.generated';

/**
 * The names RAG-System's own tools are shown by in the chat, in each language
 * (`ChatHost.tools`): what the app offers a turn is the app's to name, so the
 * chat's catalog holds only the chat server's tools.
 */
export const FILE_TOOL_LABELS: Readonly<Record<string, { ja: string; en: string }>> = {
    search_rag: { ja: "文書を検索", en: "Search documents" },
    search_files: { ja: "ファイルを検索", en: "Search files" },
    list_files: { ja: "フォルダの中を見る", en: "List a folder" },
    list_chat_files: { ja: "会話のファイルを見る", en: "List the conversation's files" },
    read_file: { ja: "ファイルを読む", en: "Read a file" },
    open_original_file: { ja: "元のファイルを開く", en: "Open the original file" },
    inspect_file: { ja: "ファイルを調べる", en: "Inspect a file" },
    grep_files: { ja: "ファイルの中を検索", en: "Search inside files" },
    edit_file_replace: { ja: "ファイルを編集", en: "Edit a file" },
    edit_file_lines: { ja: "行を編集", en: "Edit lines" },
    write_file: { ja: "ファイルを書く", en: "Write a file" },
    move_file: { ja: "移動", en: "Move" },
    delete_file: { ja: "削除", en: "Delete" },
    create_directory: { ja: "フォルダを作成", en: "Create a folder" },
    photo_search: { ja: "写真を検索", en: "Search photos" },
    save_chat_files: { ja: "チャットのファイルを保存", en: "Save chat files" },
    present_files: { ja: "ファイルを示す", en: "Present files" },
    copy_to_chat: { ja: "ファイルを会話に渡す", en: "Hand files to the conversation" },
};

/** The files' tools with what each does (the server's table) and the app's names for them. */
export const RAG_CHAT_TOOLS: ChatTools = Object.fromEntries(
    Object.entries(FILE_TOOLS).map(([name, info]) => [name, { ...info, labels: FILE_TOOL_LABELS[name] }]),
);
