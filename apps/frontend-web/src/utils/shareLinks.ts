import type { ShareListing } from '../types/api.generated';

/** A share link that carries its token: the caller's own (or any, for an admin). */
export type OwnShareListing = ShareListing & { token: string };

/**
 * The caller's own links, which are the ones that list their token. The
 * caller's link list (`/shares`) and an album's list only hold those; a
 * file's list also shows other people's links, token-less, to revoke by
 * `handle`.
 */
export const ownShareListings = (listings: unknown): OwnShareListing[] => (
    Array.isArray(listings) ? (listings as ShareListing[]).filter((share): share is OwnShareListing => share.token !== null) : []
);

/** What a link shares, by name: a file or a folder, an album, or a conversation of the AI chat. */
export const shareTargetName = (share: ShareListing) => (share.kind === 'tree' ? share.inode_name : share.title);
