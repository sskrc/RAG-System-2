/** A parser's refusal: `code` picks the viewer's own words (`preview.<viewer>.err.<code>`). */
export class FileFormatError extends Error {
    constructor(readonly code: string, readonly detail?: string) {
        super(detail ? `${code}: ${detail}` : code);
        this.name = 'FileFormatError';
    }
}
