import type { BuildVersion } from '../types/api.generated';

/**
 * The backend's version as the sidebar and the dashboard show it,
 * `v0.1.0 · 8a4adb3 · 10/29 08:54`: the workspace's version, the commit the
 * server was built from (`-dirty` when changes not yet committed were built
 * in) and when it was committed, in the committer's time as the commit has it
 * (build-version-2026-10-29.md). The server's and not the bundle's: the setup
 * keeps a bundle whose sources did not change, and dev's Vite serves the tree
 * as it is, so a commit baked in here would be an old one.
 */
export function buildVersionLabel(build: BuildVersion): string {
    // A narrow sidebar wraps the label after a `·` only, not inside the date.
    const NBSP = '\u00a0';
    const parts = [`v${build.version}`];
    if (build.commit) parts.push(`${build.commit.slice(0, 7)}${build.dirty ? '-dirty' : ''}`);
    const at = build.committed_at?.match(/^\d{4}-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
    if (at) parts.push(`${at[1]}/${at[2]}${NBSP}${at[3]}:${at[4]}`);
    return parts.join(`${NBSP}· `);
}

/** The whole commit and time, for the label's title; none without a commit. */
export function buildVersionTitle(build: BuildVersion): string | undefined {
    if (!build.commit) return undefined;
    return [`${build.commit}${build.dirty ? '-dirty' : ''}`, build.committed_at].filter(Boolean).join(' ');
}
