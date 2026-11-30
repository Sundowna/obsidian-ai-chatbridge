// The browser-safe core: reading Claude and ChatGPT chats and turning them into notes. No
// Obsidian, Electron or Node module may be reached from here; scripts/test-core-bundle.mjs
// builds this file for the browser and fails if one is. The standalone extension imports it.

export { ClaudeApi, StopError, RateLimitError } from '../api';
export { GptApi } from '../chatgpt/api';
export { GptRateLimitError } from '../chatgpt/recovery';
export { activeBranch, renderTranscript } from '../transcript';
export type { TranscriptMeta } from '../transcript';
export { renderGptTranscript } from '../chatgpt/transcript';
export type { GptTranscriptMeta } from '../chatgpt/transcript';
export { chatFiles, safeFileName } from '../files';
export { safeTitle } from '../naming';
export { BrowserLinkUnavailable } from '../link/errors';
export type { LoginRef } from '../login';
export { setPlainRequester } from '../transport/plain';
export type { PlainRequester } from '../transport/plain';
export { InBrowserTransport } from '../transport/in-browser';
export type { LinkSend } from '../transport/in-browser';
export type { LinkRequest, LinkAnswer, LinkAnswers } from '../link/protocol';
export type { Transport, SiteRequest, SiteResponse } from '../transport';
export * from '../types';
export * from '../chatgpt/types';
