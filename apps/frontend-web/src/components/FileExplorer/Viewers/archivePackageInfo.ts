/**
 * What a package says about itself, read from the one file inside it that
 * names it: a jar's manifest, a wheel's METADATA, a NuGet package's nuspec, a
 * VS Code extension's package.json, a browser extension's manifest, a
 * crate's Cargo.toml, a deb's control file, an MSIX's manifest. The archive
 * viewer shows it above the listing. A package whose name is in a binary
 * form (an APK's XML, a gem's gzipped YAML) names nothing here.
 */

import type { ArchiveEntry } from '../../../types/api.generated';

export interface PackageInfo {
    name?: string;
    version?: string;
    description?: string;
    /** An app's identifier (an APK's package, an IPA's bundle id). */
    identifier?: string;
    /** An app's minimum and target platform version. */
    sdk?: string;
    permissions?: string[];
    /** An app's icon, as the file holds it (`devForensic/mobilePackage.ts` reads it). */
    icon?: { bytes: Uint8Array; mime: string };
}

/** A larger file than this is not fetched for its name. */
const PACKAGE_INFO_MAX_BYTES = 256 * 1024;

const extensionOf = (filename: string): string => {
    const name = filename.toLowerCase();
    if (name.endsWith('.crate')) return 'crate';
    const dot = name.lastIndexOf('.');
    return dot < 0 ? '' : name.slice(dot + 1);
};

const normalized = (name: string) => name.replace(/^\/+/, '');

/** The entry that names the package, by the archive's own file name, or null when its format has none. */
export const packageInfoEntry = (filename: string, entries: readonly ArchiveEntry[]): string | null => {
    const files = entries.filter((entry) => !entry.is_dir && entry.size <= PACKAGE_INFO_MAX_BYTES);
    const find = (test: (name: string) => boolean) => {
        const found = files.find((entry) => test(normalized(entry.name)));
        return found ? found.name : null;
    };
    switch (extensionOf(filename)) {
        case 'jar':
        case 'war':
        case 'ear':
            return find((name) => name === 'META-INF/MANIFEST.MF');
        case 'whl':
            return find((name) => /^[^/]+\.dist-info\/METADATA$/.test(name));
        case 'egg':
            return find((name) => name === 'EGG-INFO/PKG-INFO');
        case 'nupkg':
            return find((name) => /^[^/]+\.nuspec$/.test(name));
        case 'vsix':
            return find((name) => name === 'extension/package.json');
        case 'xpi':
        case 'crx':
            return find((name) => name === 'manifest.json');
        case 'crate':
            return find((name) => /^[^/]+\/Cargo\.toml$/.test(name));
        case 'deb':
            return find((name) => name === 'control/control');
        case 'msix':
        case 'appx':
            return find((name) => name === 'AppxManifest.xml');
        default:
            return null;
    }
};

/** `Key: value` lines, a line that starts with a space continuing the one before (a jar's manifest, a wheel's METADATA, a deb's control). */
const headerFields = (text: string): Map<string, string> => {
    const fields = new Map<string, string>();
    let last = '';
    for (const line of text.split(/\r?\n/)) {
        if (line === '') {
            // A manifest has sections; the first is the package's. METADATA's body follows its first blank line.
            if (fields.size > 0) break;
            continue;
        }
        if (/^\s/.test(line) && last) {
            fields.set(last, (fields.get(last) ?? '') + line.trim());
            continue;
        }
        const colon = line.indexOf(':');
        if (colon <= 0) continue;
        last = line.slice(0, colon).trim().toLowerCase();
        if (!fields.has(last)) fields.set(last, line.slice(colon + 1).trim());
    }
    return fields;
};

const firstOf = (fields: Map<string, string>, keys: readonly string[]): string | undefined => {
    for (const key of keys) {
        const value = fields.get(key);
        if (value) return value;
    }
    return undefined;
};

const xmlText = (xml: string, tag: string): string | undefined => {
    const match = new RegExp(`<${tag}(?:\\s[^>]*)?>([^<]*)</${tag}>`, 'i').exec(xml);
    return match?.[1]?.trim() || undefined;
};

const tomlPackageValue = (toml: string, key: string): string | undefined => {
    // Only the `[package]` table: a dependency has a `version` of its own.
    const table = /^\[package\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(toml)?.[1] ?? '';
    return new RegExp(`^\\s*${key}\\s*=\\s*"([^"]*)"`, 'm').exec(table)?.[1];
};

const jsonInfo = (text: string): PackageInfo | null => {
    try {
        const json: unknown = JSON.parse(text.replace(/^\uFEFF/, ''));
        if (typeof json !== 'object' || json === null) return null;
        const field = (key: string) => {
            const value = (json as Record<string, unknown>)[key];
            return typeof value === 'string' && value !== '' ? value : undefined;
        };
        return { name: field('displayName') ?? field('name'), version: field('version'), description: field('description') };
    } catch {
        return null;
    }
};

/** The package's name, version and description from the text of `packageInfoEntry`, or null when it says none. */
export const parsePackageInfo = (filename: string, text: string): PackageInfo | null => {
    let info: PackageInfo;
    switch (extensionOf(filename)) {
        case 'jar':
        case 'war':
        case 'ear': {
            const fields = headerFields(text);
            info = {
                name: firstOf(fields, ['implementation-title', 'bundle-name', 'bundle-symbolicname', 'automatic-module-name', 'specification-title']),
                version: firstOf(fields, ['implementation-version', 'bundle-version', 'specification-version']),
                description: firstOf(fields, ['bundle-description']),
            };
            break;
        }
        case 'whl':
        case 'egg': {
            const fields = headerFields(text);
            info = { name: firstOf(fields, ['name']), version: firstOf(fields, ['version']), description: firstOf(fields, ['summary']) };
            break;
        }
        case 'deb': {
            const fields = headerFields(text);
            info = { name: firstOf(fields, ['package']), version: firstOf(fields, ['version']), description: firstOf(fields, ['description']) };
            break;
        }
        case 'nupkg':
            info = { name: xmlText(text, 'id'), version: xmlText(text, 'version'), description: xmlText(text, 'description') };
            break;
        case 'msix':
        case 'appx': {
            const identity = /<Identity\b[^>]*>/i.exec(text)?.[0] ?? '';
            const attribute = (key: string) => new RegExp(`\\b${key}="([^"]*)"`, 'i').exec(identity)?.[1];
            info = { name: xmlText(text, 'DisplayName') ?? attribute('Name'), version: attribute('Version'), description: xmlText(text, 'Description') };
            break;
        }
        case 'crate':
            info = { name: tomlPackageValue(text, 'name'), version: tomlPackageValue(text, 'version'), description: tomlPackageValue(text, 'description') };
            break;
        case 'vsix':
        case 'xpi':
        case 'crx': {
            const parsed = jsonInfo(text);
            if (!parsed) return null;
            info = parsed;
            break;
        }
        default:
            return null;
    }
    return info.name || info.version ? info : null;
};
