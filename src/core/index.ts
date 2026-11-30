// The browser-safe core: reading Claude and ChatGPT chats and turning them into notes. No
// Obsidian, Electron or Node module may be reached from here; scripts/test-core-bundle.mjs
// builds this file for the browser and fails if one is. The standalone extension imports it.
//
// How a host (the extension's service worker) uses it:
//   1. setPlainRequester(req => …its fetch…) once. GptApi.fileBytes and the probes send through
//      it; without it they fail with what looks like a network error.
//   2. The sender: wrap the extension's request handler as a LinkSend (failures thrown as
//      toError(kind, message), so not-logged-in and tab failures become BrowserLinkUnavailable),
//      then transport = new InBrowserTransport(send).
//   3. Claude: org = await transport.siteValue('claude-org'), then
//      new ClaudeApi(org, keyFn, source, transport). The transport carries the browser's own
//      login, so keyFn only has to return a non-empty placeholder (the plugin uses
//      'browser-link'); the cookie built from it is never sent.
//   4. ChatGPT: deviceId = await transport.siteValue('chatgpt-device-id'), then
//      await GptApi.connectWith(login, transport, deviceId, navigator.userAgent).
//   5. A whole chat: readClaudeChat(api, uuid) or readGptChat(api, id, maxOlder) (older parts
//      joined; 'too-long' past maxOlder). With only these arguments they make no pauses.
//   6. initErrorLog(store, dir, environment) with a LogStore (exists/read/write), so failed
//      answers are kept per account (source = { provider, accountId }).

export { ClaudeApi, StopError, RateLimitError } from '../api';
export { GptApi } from '../chatgpt/api';
export { readClaudeChat } from '../read-chat';
export type { ChatReadHooks, ClaudeRead } from '../read-chat';
export { readGptChat } from '../chatgpt/read-chat';
export type { GptRead } from '../chatgpt/read-chat';
export { GptRateLimitError } from '../chatgpt/recovery';
export { activeBranch, renderTranscript } from '../transcript';
export type { TranscriptMeta } from '../transcript';
export { renderGptTranscript } from '../chatgpt/transcript';
export type { GptTranscriptMeta } from '../chatgpt/transcript';
export { chatFiles, safeFileName } from '../files';
export { safeTitle } from '../naming';
export { BrowserLinkUnavailable, BrowserLinkError, toError } from '../link/errors';
export type { LinkUnavailableReason } from '../link/errors';
export { initErrorLog, flushErrorLog } from '../error-log';
export type { LogStore, ErrorSource } from '../error-log';
export type { LoginRef } from '../login';
export { setPlainRequester } from '../transport/plain';
export type { PlainRequester } from '../transport/plain';
export { InBrowserTransport } from '../transport/in-browser';
export type { LinkSend } from '../transport/in-browser';
export type { LinkRequest, LinkAnswer, LinkAnswers, LinkErrorKind } from '../link/protocol';
export type { Transport, SiteRequest, SiteResponse } from '../transport/types';
export * from '../types';
export * from '../chatgpt/types';
