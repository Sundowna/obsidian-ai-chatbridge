// A plain request: the headers go out exactly as given, no login of its own. In Obsidian it is
// Obsidian's requestUrl (login-window.ts sets that when it loads); anywhere else (the browser
// extension) it is whatever that host sets. api.ts and chatgpt/api.ts use this, so the browser-safe
// core (src/core/index.ts) never reaches Obsidian.

import type { SiteRequest, SiteResponse } from './types';

export type PlainRequester = (req: SiteRequest) => Promise<SiteResponse>;

let sender: PlainRequester = () => Promise.reject(new Error('No plain requester is set. Call setPlainRequester first, or give the reader its own Transport.'));

/** Set by login-window.ts on load (Obsidian's requestUrl), or by the browser extension (its fetch). */
export function setPlainRequester(r: PlainRequester): void {
	sender = r;
}

export function plainRequest(req: SiteRequest): Promise<SiteResponse> {
	return sender(req);
}
