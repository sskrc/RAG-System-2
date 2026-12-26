import { looksLikeSer } from './serParser';

export const sniffSer = (head: Uint8Array): boolean => looksLikeSer(head);
