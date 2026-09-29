import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { adoptServerDocument, collabSaveRequest, plainTextSplice, rebaseDraft } from '../collabSession';

const NAME = 'monaco';

/** A server session as the backend makes one: the file inserted into a fresh doc. */
const serverFromFile = (content: string) => {
    const doc = new Y.Doc();
    doc.getText(NAME).insert(0, content);
    return doc;
};

/** A client that joined `server` and is in step with it. */
const clientOf = (server: Y.Doc) => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(server));
    return doc;
};

/** What the client sends after a snapshot: everything the server is missing. */
const sendBack = (client: Y.Doc, server: Y.Doc) => {
    Y.applyUpdate(server, Y.encodeStateAsUpdate(client, Y.encodeStateVector(server)));
};

describe('moving onto a new server session', () => {
    it('a plain merge is what doubled the text', () => {
        const client = clientOf(serverFromFile('hello\n'));
        Y.applyUpdate(client, Y.encodeStateAsUpdate(serverFromFile('hello\n')));
        expect(client.getText(NAME).toString()).toBe('hello\nhello\n');
    });

    it('takes the new session’s text without doubling it, on either side', () => {
        const client = clientOf(serverFromFile('hello\n'));
        const rebuilt = serverFromFile('hello\n');
        adoptServerDocument(client, client.getText(NAME), Y.encodeStateAsUpdate(rebuilt));
        expect(client.getText(NAME).toString()).toBe('hello\n');
        sendBack(client, rebuilt);
        expect(rebuilt.getText(NAME).toString()).toBe('hello\n');
    });

    it('carries an edit the restart lost over into the new session', () => {
        const client = clientOf(serverFromFile('hello\n'));
        client.getText(NAME).insert(5, ' world');
        const rebuilt = serverFromFile('hello\n');
        adoptServerDocument(client, client.getText(NAME), Y.encodeStateAsUpdate(rebuilt));
        expect(client.getText(NAME).toString()).toBe('hello world\n');
        sendBack(client, rebuilt);
        expect(rebuilt.getText(NAME).toString()).toBe('hello world\n');

        // A second client from the same old session lands on the same text.
        const other = clientOf(serverFromFile('hello\n'));
        other.getText(NAME).insert(5, ' world');
        adoptServerDocument(other, other.getText(NAME), Y.encodeStateAsUpdate(rebuilt));
        sendBack(other, rebuilt);
        expect(rebuilt.getText(NAME).toString()).toBe('hello world\n');
    });
});

describe('plainTextSplice', () => {
    it('replaces only what lies between the common prefix and suffix', () => {
        expect(plainTextSplice('hello\n', 'hello world\n')).toEqual({ index: 5, remove: 0, insert: ' world' });
        expect(plainTextSplice('abc', 'abc')).toEqual({ index: 3, remove: 0, insert: '' });
        expect(plainTextSplice('', 'x')).toEqual({ index: 0, remove: 0, insert: 'x' });
        expect(plainTextSplice('axc', 'ayc')).toEqual({ index: 1, remove: 1, insert: 'y' });
    });

    it('never cuts a surrogate pair in half', () => {
        // 😀 and 😃 share their high surrogate.
        const splice = plainTextSplice('a😀b', 'a😃b');
        expect(splice).toEqual({ index: 1, remove: 2, insert: '😃' });
    });
});

// PA-217: what `save()` sends, so an edit the socket never delivered is saved.
describe('the save request', () => {
    it('carries the whole local state and the session it grew in', () => {
        const server = serverFromFile('hello');
        const client = clientOf(server);
        client.getText(NAME).insert(5, ' world'); // never sent over the socket
        const body = collabSaveRequest(client, 'c1', 'session-a');
        expect(body).toMatchObject({ client_id: 'c1', session_id: 'session-a' });
        // What the server does with it: merge, then write its own document.
        Y.applyUpdate(server, Uint8Array.from(atob((body as { update: string }).update), (c) => c.charCodeAt(0)));
        expect(server.getText(NAME).toString()).toBe('hello world');
    });

    it('sends no state before the first snapshot named a session', () => {
        expect(collabSaveRequest(new Y.Doc(), 'c1', null)).toEqual({ client_id: 'c1' });
    });
});

// PA-316: a draft typed before the session was ready is rebased onto what the
// session holds, instead of replacing it.
describe('a draft typed while connecting', () => {
    const apply = (text: string, edit: { index: number; remove: number; insert: string }) =>
        text.slice(0, edit.index) + edit.insert + text.slice(edit.index + edit.remove);

    it('keeps another participant’s unsaved edit elsewhere in the file', () => {
        const base = 'one\ntwo\nthree\n';
        const draft = 'one\ntwo\nthree!\n';   // typed here, before the socket opened
        const remote = 'ONE\ntwo\nthree\n';   // someone else, meanwhile, unsaved
        expect(apply(remote, rebaseDraft(base, draft, remote))).toBe('ONE\ntwo\nthree!\n');
        // And with their edit after mine, which does not move my position.
        expect(apply('one\ntwo\nTHREE\n', rebaseDraft(base, 'one!\ntwo\nthree\n', 'one\ntwo\nTHREE\n')))
            .toBe('one!\ntwo\nTHREE\n');
    });

    it('lets the draft win where the two overlap, as before', () => {
        // Both changed the same characters of "two".
        expect(apply('one\nTWO\n', rebaseDraft('one\ntwo\n', 'one\ntw0\n', 'one\nTWO\n'))).toBe('one\ntw0\n');
    });

    it('keeps both when the changes only touch', () => {
        expect(apply('one\nTWO\n', rebaseDraft('one\ntwo\n', 'one\ntwo!\n', 'one\nTWO\n'))).toBe('one\nTWO!\n');
    });

    it('is the plain edit when nobody else changed anything', () => {
        expect(rebaseDraft('abc', 'abXc', 'abc')).toEqual({ index: 2, remove: 0, insert: 'X' });
        expect(rebaseDraft('abc', 'abc', 'aZbc')).toEqual({ index: 0, remove: 0, insert: '' });
    });
});
