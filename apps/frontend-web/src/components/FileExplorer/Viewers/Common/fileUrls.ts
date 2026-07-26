// Shared URL builders for viewer components.
// Normal mode uses /api/fs, share mode goes through the public share endpoints.

export const buildContentUrl = (fileUuid?: string, shareToken?: string) => {
    if (shareToken) {
        let url = `/api/v1/public/shares/${shareToken}/content`;
        const uuid = fileUuid?.trim();
        if (uuid) url += `?uuid=${encodeURIComponent(uuid)}`;
        return url;
    }
    return `/api/fs/files/${fileUuid}`;
};

export const buildArchiveListUrl = (fileUuid?: string, shareToken?: string) => {
    if (shareToken) {
        let url = `/api/v1/public/shares/${shareToken}/archive/contents`;
        const uuid = fileUuid?.trim();
        if (uuid) url += `?uuid=${encodeURIComponent(uuid)}`;
        return url;
    }
    return `/api/fs/files/${fileUuid}/archive/contents`;
};

export const buildArchiveExtractUrl = (fileUuid: string | undefined, entryPath: string, shareToken?: string) => {
    if (shareToken) {
        let url = `/api/v1/public/shares/${shareToken}/archive/extract?path=${encodeURIComponent(entryPath)}`;
        const uuid = fileUuid?.trim();
        if (uuid) url += `&uuid=${encodeURIComponent(uuid)}`;
        return url;
    }
    return `/api/fs/files/${fileUuid}/archive/extract?path=${encodeURIComponent(entryPath)}`;
};
