// The Browser link run inside the browser itself: the standalone extension's service worker
// performs each request with its own code (no plugin, no WebSocket). The same Transport calls
// make the same requests as BrowserLinkTransport; only the sender differs. Browser-safe.

import { LinkTransport, type LinkSend } from './link-transport';

export type { LinkSend } from './link-transport';

export class InBrowserTransport extends LinkTransport {
	/** `send`: performs one request in this browser (the extension's handleLinkRequest, its failures turned into errors with link/errors.ts's toError). */
	constructor(send: LinkSend) {
		super(() => send);
	}
}
