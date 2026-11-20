/* What the "about this player" section shows, read from the bundle's `notices.json`.

   notices.json is made from engines.json by scripts/fm-audio/fm_audio.py (the same data as THIRD_PARTY_NOTICES.txt): for each engine, which
   upstream software it is built from (its name, licence, copyright, address and commit, whether RAG-System changed it, where it comes from),
   the data it plays from, the Emscripten parts every engine has, and where the source is. The screen shows it, so this is the screen's own
   model of it, made so that nothing in the file can do anything but be shown as text:

   - every string is made printable (no control character, none that reorders or hides text) and cut to a length; every list to a number;
   - a field that is missing or is not what it should be is left out; nothing throws;
   - a link is made only from what can be one: an `https:` address without a user name for the upstream, a commit link only for a 40-digit
     commit of a repository on github.com, a release link only from an owner/name, and a file of the bundle only by a plain relative path
     the bundle's own list gives a digest for (the address then carries the digest, `?v=`, as the bundle's other files do).
   The screen puts the strings in as text (React); none of them is ever markup. */

import { isUnprintable } from './fmSongText';

export const MAX_NAME_CHARS = 200;
export const MAX_LINE_CHARS = 700;
export const MAX_ITEMS = 8;
const MAX_ID_CHARS = 64;
const MAX_URL_CHARS = 2048;
const VERSION_CHARS = 16;
const BUNDLE_BASE = '/libs/fm-audio/';

/** A file of the bundle by its path (`licenses/MIT-musl.txt`) → its digest, as bundle.json lists them. */
export type BundleDigests = Readonly<Record<string, string>>;

export interface AboutLink {
    text: string;
    /** Where it goes, when it can be a link; null: show the text only. */
    href: string | null;
}

export interface AboutUpstream {
    id: string;
    name: string;
    license: string;
    copyright: string;
    repo: AboutLink;
    commit: AboutLink | null;
    /** RAG-System changed it (patches are listed). */
    modified: boolean;
    patches: string[];
    /** The lines that say where the software comes from, in the language asked for. */
    provenance: string[];
    licenseTextUrl: string | null;
}

export interface AboutSample {
    id: string;
    title: string;
    license: string;
    copyright: string;
    generator: string | null;
    sha256: string | null;
    licenseTextUrl: string | null;
}

export interface AboutRuntimePart {
    id: string;
    name: string;
    license: string;
    copyright: string;
    licenseTextUrl: string | null;
}

export interface AboutModel {
    title: string;
    license: string;
    toolchain: string | null;
    /** The lines that say where this engine's own code comes from (FMP's), in the language asked for. Empty for an engine that has none. */
    provenance: string[];
    upstreams: AboutUpstream[];
    samples: AboutSample[];
    runtime: AboutRuntimePart[];
    /** The source bundle the server itself offers for download (same origin): the link is made only when the file names the one place it is at. */
    sourceOffer: { asset: string; path: string; href: string | null } | null;
    noticesUrl: string | null;
}

type Record_ = Record<string, unknown>;
const isRecord = (value: unknown): value is Record_ => typeof value === 'object' && value !== null && !Array.isArray(value);
const own = (record: Record_, key: string): unknown => (Object.hasOwn(record, key) ? record[key] : undefined);

/** A string made fit to show: printable, on one line, cut. Not a string: empty. */
function clip(value: unknown, max: number): string {
    if (typeof value !== 'string') return '';
    const text = value.slice(0, max * 2).replace(/[\r\n\t]/g, ' ');
    const kept: string[] = [];
    for (const char of text) {
        const code = char.codePointAt(0) ?? 0;
        if (code < 0x20 || isUnprintable(code)) continue;
        kept.push(char);
        if (kept.length >= max) break;
    }
    return kept.join('').trim();
}

function clipList(value: unknown, max: number): string[] {
    if (!Array.isArray(value)) return [];
    return value.slice(0, MAX_ITEMS).filter((item): item is string => typeof item === 'string').map((item) => clip(item, max)).filter(Boolean);
}

/** An `https:` address with no user name or password, or null. */
export function httpsUrl(value: unknown): string | null {
    if (typeof value !== 'string' || value.length > MAX_URL_CHARS) return null;
    // the address as it is written: no space or control character in it at all, not even one the parser would take out
    if (/\s/u.test(value) || Array.from(value).some((char) => (char.codePointAt(0) ?? 0) < 0x20)) return null;
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return null;
    }
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) return null;
    return url.href;
}

const BUNDLE_PATH = /^[A-Za-z0-9_-][A-Za-z0-9._-]*(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/;
const DIGEST = /^[0-9a-f]{64}$/;

/** The address of a file of the bundle, with its digest; null for a path that is not a plain path in the bundle, or a file the bundle's list does not give a digest for. */
export function bundleFileUrl(path: unknown, digests: BundleDigests): string | null {
    if (typeof path !== 'string' || !BUNDLE_PATH.test(path)) return null;
    const digest = Object.hasOwn(digests, path) ? digests[path] : undefined;
    if (typeof digest !== 'string' || !DIGEST.test(digest)) return null;
    return `${BUNDLE_BASE}${path}?v=${digest.slice(0, VERSION_CHARS)}`;
}

const licenseTextUrl = (path: unknown, digests: BundleDigests) => (typeof path === 'string' && path.startsWith('licenses/') ? bundleFileUrl(path, digests) : null);

/** The address of a commit, for a 40-digit commit of a repository on github.com. */
function commitHref(repoHref: string | null, commit: string): string | null {
    if (!repoHref || !/^[0-9a-f]{40}$/.test(commit)) return null;
    const url = new URL(repoHref);
    if (url.hostname !== 'github.com') return null;
    const path = url.pathname.replace(/\/+$/, '').replace(/\.git$/, '');
    return `https://github.com${path}/commit/${commit}`;
}

/** Where the server offers the source bundle (scripts/fm-audio/fm_audio.py SOURCE_OFFER_PATH): the one path a link is made to. */
export const SOURCE_OFFER_PATH = '/libs/fm-audio-sources.tar.gz';

function parseUpstream(id: string, raw: unknown, digests: BundleDigests, language: 'ja' | 'en', engineId: string): AboutUpstream | null {
    if (!isRecord(raw)) return null;
    const repoText = clip(own(raw, 'repo'), MAX_NAME_CHARS);
    const repoHref = httpsUrl(own(raw, 'repo'));
    const commitText = clip(own(raw, 'commit'), MAX_ID_CHARS);
    // the statement may be about some of the engines that hold the upstream only (PMD's: it is about fmdriver/pmd_*, which the FMP engine does not hold)
    const only = own(raw, 'provenance_engines');
    const applies = !Array.isArray(only) || only.includes(engineId);
    const provenance = applies && isRecord(own(raw, 'provenance')) ? (own(raw, 'provenance') as Record_) : {};
    const other = language === 'ja' ? 'en' : 'ja';
    const lines = clipList(own(provenance, language), MAX_LINE_CHARS);
    return {
        id: clip(id, MAX_ID_CHARS),
        name: clip(own(raw, 'name'), MAX_NAME_CHARS),
        license: clip(own(raw, 'license'), MAX_NAME_CHARS),
        copyright: clip(own(raw, 'copyright'), MAX_LINE_CHARS),
        repo: { text: repoText, href: repoHref },
        commit: commitText ? { text: commitText, href: commitHref(repoHref, own(raw, 'commit') as string) } : null,
        modified: own(raw, 'modified') === true,
        patches: clipList(own(raw, 'patches'), MAX_NAME_CHARS),
        provenance: lines.length > 0 ? lines : clipList(own(provenance, other), MAX_LINE_CHARS),
        licenseTextUrl: licenseTextUrl(own(raw, 'license_text'), digests),
    };
}

/**
 * What to show of one engine, from notices.json. Null when the file has no such engine (or is not a notices file at all).
 * `language` is the screen's; the statement of where the software comes from is in Japanese and in English.
 */
export function parseNotices(json: unknown, engineId: string, digests: BundleDigests, language: string): AboutModel | null {
    if (!isRecord(json)) return null;
    const engines = own(json, 'engines');
    const engine = Array.isArray(engines) ? engines.find((candidate): candidate is Record_ => isRecord(candidate) && own(candidate, 'id') === engineId) : undefined;
    if (!engine) return null;
    const lang = language.toLowerCase().startsWith('ja') ? 'ja' : 'en';

    const upstreamTable = isRecord(own(json, 'upstreams')) ? (own(json, 'upstreams') as Record_) : {};
    const upstreamIds = Array.isArray(own(engine, 'upstreams')) ? (own(engine, 'upstreams') as unknown[]) : [];
    const upstreams: AboutUpstream[] = [];
    for (const id of upstreamIds.slice(0, MAX_ITEMS)) {
        if (typeof id !== 'string') continue;
        const upstream = parseUpstream(id, own(upstreamTable, id), digests, lang, engineId);
        if (upstream) upstreams.push(upstream);
    }

    const samples: AboutSample[] = [];
    const sampleRows = own(json, 'samples');
    for (const row of Array.isArray(sampleRows) ? sampleRows : []) {
        if (samples.length >= MAX_ITEMS) break;
        if (!isRecord(row)) continue;
        const usedBy = own(row, 'used_by');
        if (!Array.isArray(usedBy) || !usedBy.includes(engineId)) continue;
        samples.push({
            id: clip(own(row, 'id'), MAX_ID_CHARS),
            title: clip(own(row, 'title'), MAX_NAME_CHARS),
            license: clip(own(row, 'license'), MAX_NAME_CHARS),
            copyright: clip(own(row, 'copyright'), MAX_LINE_CHARS),
            generator: clip(own(row, 'generator'), MAX_NAME_CHARS) || null,
            sha256: clip(own(row, 'sha256'), MAX_ID_CHARS) || null,
            licenseTextUrl: licenseTextUrl(own(row, 'license_text'), digests),
        });
    }

    const runtime: AboutRuntimePart[] = [];
    const parts = own(json, 'runtime');
    for (const [id, part] of isRecord(parts) ? Object.entries(parts).slice(0, MAX_ITEMS) : []) {
        if (!isRecord(part)) continue;
        runtime.push({
            id: clip(id, MAX_ID_CHARS),
            name: clip(own(part, 'name'), MAX_NAME_CHARS),
            license: clip(own(part, 'license'), MAX_NAME_CHARS),
            copyright: clip(own(part, 'copyright'), MAX_LINE_CHARS),
            licenseTextUrl: licenseTextUrl(own(part, 'license_text'), digests),
        });
    }

    const offer = own(json, 'source_offer');
    const offerPath = isRecord(offer) ? own(offer, 'path') : undefined;
    const sourceOffer = isRecord(offer)
        ? { asset: clip(own(offer, 'asset'), MAX_NAME_CHARS), path: clip(offerPath, MAX_NAME_CHARS), href: offerPath === SOURCE_OFFER_PATH ? SOURCE_OFFER_PATH : null }
        : null;

    const toolchain = own(json, 'toolchain');
    const emscripten = isRecord(toolchain) ? own(toolchain, 'emscripten') : undefined;

    const engineProvenance = isRecord(own(engine, 'provenance')) ? (own(engine, 'provenance') as Record_) : {};
    const engineLines = clipList(own(engineProvenance, lang), MAX_LINE_CHARS);

    return {
        title: clip(own(engine, 'title'), MAX_NAME_CHARS),
        provenance: engineLines.length > 0 ? engineLines : clipList(own(engineProvenance, lang === 'ja' ? 'en' : 'ja'), MAX_LINE_CHARS),
        license: clip(own(engine, 'license_expression'), MAX_NAME_CHARS),
        toolchain: typeof emscripten === 'string' && emscripten ? clip(`Emscripten ${emscripten}`, MAX_NAME_CHARS) : null,
        upstreams,
        samples,
        runtime,
        sourceOffer,
        noticesUrl: bundleFileUrl('THIRD_PARTY_NOTICES.txt', digests),
    };
}
