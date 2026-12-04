import type { ChatHostTool, ChatTools } from '../../chat/chatHost';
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
    view_file: { ja: "ファイルの見た目を見る", en: "Look at a file" },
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

export interface GuideGroup {
    id: string;
    labels: Readonly<Partial<Record<'ja' | 'en', string>>>;
    descriptions?: Readonly<Partial<Record<'ja' | 'en', string>>>;
}

const FILE_GUIDE_GROUP: GuideGroup = {
    id: 'files',
    labels: { ja: 'ファイルの操作', en: 'File operations' },
    descriptions: {
        ja: 'ファイルの検索・閲覧・編集・作成・移動・削除や、会話とのファイルの受け渡しができます。',
        en: 'Search, read, edit, create, move, and delete files, and pass files between your storage and the conversation.',
    },
};

const RAG_GUIDE_GROUP: GuideGroup = {
    id: 'rag',
    labels: { ja: '文書検索 (RAG)', en: 'Document search (RAG)' },
    descriptions: {
        ja: '登録された文書の内容を横断して検索し、関連箇所を参照します。',
        en: 'Searches across indexed documents and retrieves relevant passages.',
    },
};

const PHOTO_GUIDE_GROUP: GuideGroup = {
    id: 'photos',
    labels: { ja: '写真検索', en: 'Photo search' },
    descriptions: {
        ja: '写真や画像のメタデータ・内容をもとに検索します。',
        en: 'Searches photos by metadata and visual content.',
    },
};

const guideGroupOf = (name: string): GuideGroup => {
    if (name === 'search_rag') return RAG_GUIDE_GROUP;
    if (name === 'photo_search') return PHOTO_GUIDE_GROUP;
    return FILE_GUIDE_GROUP;
};

const MEMORY_GUIDE_GROUP: GuideGroup = {
    id: 'memory',
    labels: { ja: 'メモリー', en: 'Memory' },
    descriptions: {
        ja: 'あなたについて言ったことや「覚えて」と頼んだことを、会話をまたいで覚えます。覚えたことは会話の一覧の下の「メモリー」で見て消せます。',
        en: 'Remembers what you said about yourself, or asked it to remember, across conversations. See and remove it under "Memory" below the conversation list.',
    },
};

const SCHEDULE_GUIDE_GROUP: GuideGroup = {
    id: 'schedules',
    labels: { ja: '定期実行', en: 'Schedules' },
    descriptions: {
        ja: '「毎朝 7 時にニュースをまとめて」のように頼むと、決まった時刻に依頼を自動で送る予定を作ります (作る前に確認します)。結果は予定ごとの会話に積まれ、会話の一覧の下の「定期実行」で見て直せます。',
        en: 'Ask for something like "summarize the news every morning at 7" and it makes a schedule that sends the request at those times (it asks first). The results go to the schedule\'s own conversation; see and change schedules under "Schedules" below the conversation list.',
    },
};

const SHARE_GUIDE_GROUP: GuideGroup = {
    id: 'shares',
    labels: { ja: '共有と公開', en: 'Sharing and publishing' },
    descriptions: {
        ja: 'ファイル・フォルダ・アルバム・この会話の共有リンクを作って消し、フォルダを Web ページとして公開します (作る前に確認します)。',
        en: 'Makes and removes share links to files, folders, albums and this conversation, and publishes a folder as a web page (it asks first).',
    },
};

const ALBUM_GUIDE_GROUP: GuideGroup = {
    id: 'albums',
    labels: { ja: 'アルバム', en: 'Albums' },
    descriptions: {
        ja: '写真のアルバムを作り、名前を直し、消し、写真を出し入れします (変える前に確認します)。',
        en: 'Makes, renames and removes photo albums, and puts photos in and out of them (it asks first).',
    },
};

const SHEET_GUIDE_GROUP: GuideGroup = {
    id: 'sheets',
    labels: { ja: '表計算', en: 'Spreadsheets' },
    descriptions: {
        ja: '表計算のファイル (xlsx・ods など) を Office で開いたまま読み、セルを直します (直す前に確認します)。直した所は、開いている Office の画面にすぐ出ます。',
        en: 'Reads spreadsheets (xlsx, ods and others) as they are open in Office, and changes their cells (it asks first). The changes show at once in an Office page that has the file open.',
    },
};

/**
 * The app's tools that are not the files' (chat-design-memory-schedule-2026-11-23.md):
 * what the chat remembers of the user, the schedules, the share links and
 * pages, and the albums (github-issues-19-30-2026-12-04.md), and the
 * spreadsheets in Office (claude-sheet-collabora-2026-12-04.md).
 */
const OTHER_TOOLS: ChatTools = {
    memory_save: { class: 'bookkeeping', labels: { ja: 'メモリーに覚える', en: 'Remember' }, guideGroup: MEMORY_GUIDE_GROUP } as ChatHostTool,
    memory_forget: { class: 'bookkeeping', labels: { ja: 'メモリーから消す', en: 'Forget' }, guideGroup: MEMORY_GUIDE_GROUP } as ChatHostTool,
    schedule_create: { class: 'bookkeeping', labels: { ja: '予定を作る', en: 'Make a schedule' }, guideGroup: SCHEDULE_GUIDE_GROUP } as ChatHostTool,
    schedule_list: { class: 'bookkeeping', labels: { ja: '予定を見る', en: 'List schedules' }, guideGroup: SCHEDULE_GUIDE_GROUP } as ChatHostTool,
    schedule_delete: { class: 'bookkeeping', labels: { ja: '予定を消す', en: 'Remove a schedule' }, guideGroup: SCHEDULE_GUIDE_GROUP } as ChatHostTool,
    share_create: { class: 'change_files', labels: { ja: '共有リンクを作る', en: 'Make a share link' }, guideGroup: SHARE_GUIDE_GROUP } as ChatHostTool,
    share_list: { class: 'read', labels: { ja: '共有リンクを見る', en: 'List share links' }, guideGroup: SHARE_GUIDE_GROUP } as ChatHostTool,
    share_delete: { class: 'change_files', labels: { ja: '共有リンクを消す', en: 'Remove a share link' }, guideGroup: SHARE_GUIDE_GROUP } as ChatHostTool,
    page_publish: { class: 'change_files', labels: { ja: 'Web ページとして公開', en: 'Publish as a web page' }, guideGroup: SHARE_GUIDE_GROUP } as ChatHostTool,
    page_unpublish: { class: 'change_files', labels: { ja: '公開を取り下げる', en: 'Unpublish a page' }, guideGroup: SHARE_GUIDE_GROUP } as ChatHostTool,
    album_list: { class: 'read', labels: { ja: 'アルバムを見る', en: 'List albums' }, guideGroup: ALBUM_GUIDE_GROUP } as ChatHostTool,
    album_create: { class: 'change_files', labels: { ja: 'アルバムを作る', en: 'Make an album' }, guideGroup: ALBUM_GUIDE_GROUP } as ChatHostTool,
    album_update: { class: 'change_files', labels: { ja: 'アルバムを直す', en: 'Change an album' }, guideGroup: ALBUM_GUIDE_GROUP } as ChatHostTool,
    album_delete: { class: 'change_files', labels: { ja: 'アルバムを消す', en: 'Remove an album' }, guideGroup: ALBUM_GUIDE_GROUP } as ChatHostTool,
    album_add_photos: { class: 'change_files', labels: { ja: 'アルバムに写真を入れる', en: 'Add photos to an album' }, guideGroup: ALBUM_GUIDE_GROUP } as ChatHostTool,
    album_remove_photos: { class: 'change_files', labels: { ja: 'アルバムから写真を外す', en: 'Remove photos from an album' }, guideGroup: ALBUM_GUIDE_GROUP } as ChatHostTool,
    sheet_read: { class: 'read', labels: { ja: '表計算を読む', en: 'Read a spreadsheet' }, guideGroup: SHEET_GUIDE_GROUP } as ChatHostTool,
    sheet_edit: { class: 'change_files', labels: { ja: '表計算を直す', en: 'Change a spreadsheet' }, guideGroup: SHEET_GUIDE_GROUP } as ChatHostTool,
};

/** The files' tools with what each does (the server's table) and the app's names for them, and the app's other tools. */
export const RAG_CHAT_TOOLS: ChatTools = {
    ...Object.fromEntries(
        Object.entries(FILE_TOOLS).map(([name, info]): [string, ChatHostTool] => [
            name,
            { ...info, labels: FILE_TOOL_LABELS[name], guideGroup: guideGroupOf(name) } as ChatHostTool,
        ]),
    ),
    ...OTHER_TOOLS,
};
