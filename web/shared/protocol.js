// Names this protocol in the handshake and in every key we derive, so its keys can never be
// mixed up with another app's or version's. Version 2: the course project's was version 1.
// Changing it makes old room links and old pages incompatible.
export const PROTOCOL = 'cipherwire v2';
