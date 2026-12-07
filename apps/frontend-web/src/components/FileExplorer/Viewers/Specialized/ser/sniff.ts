import { looksLikeSer } from './serParser';

/**
 * `.ser` is also a Java serialized object (and other things): SER video begins
 * with the 14 characters `LUCAM-RECORDER`.
 */
export const SER_SHARED_EXTENSIONS = ['ser'];

export const sniffSer = (head: Uint8Array): boolean => looksLikeSer(head);
