/**
 * Phase 9: a per-instance version number for the public assistant's cached data (FAQs, settings, knowledge). Writers
 * (modules/assistant, the settings module) bump it after commit; the readers in src/chatbot key their caches on it, so a
 * change shows at once on this instance and within the cache TTL on others. Lives in lib so neither side imports the
 * other (layer rules: chatbot never imports modules).
 */
let version = 0;

export function assistantDataVersion(): number {
  return version;
}

export function bumpAssistantData(): void {
  version++;
}
