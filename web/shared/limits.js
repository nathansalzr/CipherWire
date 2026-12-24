// Limits both the page and the relay enforce. Kept in one file so they can't drift apart.
export const MAX_FRAME_BYTES = 16 * 1024;
export const MAX_TEXT_CHARS = 4000; // UTF-16 units, as in string.length: at most 12,000 bytes of UTF-8
