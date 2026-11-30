// The Browser link transport: requests and pages go through the owner's own browser, where
// they are logged in, by way of the ChatBridge extension and the link server on 127.0.0.1.
// The plugin never sees a cookie or a login value here. When the browser cannot be reached
// this throws BrowserLinkUnavailable, which a sync shows as "skipped", not as an error.
// What each Transport call asks the browser is in link-transport.ts (shared with the extension).

import { BrowserLinkUnavailable } from '../link/errors';
import { fromBase64 } from '../link/protocol';
import type { LinkServer } from '../link/server';
import { LinkTransport, type LinkSend } from './link-transport';

/** The link, or why it cannot be used right now. */
function live(server: () => LinkServer | null, browser?: string): LinkServer {
	const s = server();
	if (!s || !(browser ? s.pairedBrowsers().includes(browser) : s.paired)) throw new BrowserLinkUnavailable('not-paired');
	if (!s.isLinked(browser)) throw new BrowserLinkUnavailable('browser-closed');
	return s;
}

/** Sends each request through the link server's own call for it (its checks and timeouts). */
function serverSend(s: LinkServer, browser?: string): LinkSend {
	return async (req, timeoutMs) => {
		switch (req.op) {
			case 'fetch': {
				const body = req.body64 === undefined ? undefined : fromBase64(req.body64).buffer as ArrayBuffer;
				return s.fetch(req.url, req.method, req.headers, body, req.redirect, timeoutMs, browser);
			}
			case 'open': return { page: await s.open(req.url, req.ready, req.timeoutMs, browser) };
			case 'call': return { answer: await s.call(req.page, req.call, timeoutMs, browser) };
			case 'read': return { value: 'site' in req ? await s.siteValue(req.site, req.value, timeoutMs, browser) : await s.read(req.page, req.value, timeoutMs, browser) };
			case 'close': await s.closePage(req.page, browser); return {};
			case 'status': return { tabOpen: await s.status(req.site, browser) };
		}
	};
}

export class BrowserLinkTransport extends LinkTransport {
	/** `browser`: the paired browser this account uses (its extension's ID); missing = whichever is connected. */
	constructor(server: () => LinkServer | null, browser?: string) {
		super(() => serverSend(live(server, browser), browser));
	}
}
