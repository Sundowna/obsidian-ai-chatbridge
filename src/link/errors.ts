// Why a Browser link account could not be reached. A sync treats this as "skipped" (with the
// message), not as an error: one closed browser must not stop the other accounts or pause
// automatic sync. Messages never hold tokens, codes, addresses with queries or answer text.

import type { LinkErrorKind } from './protocol';

export type LinkUnavailableReason = 'not-paired' | 'browser-closed' | 'not-logged-in' | 'tab-failed' | 'other-login' | 'answer-too-large';

const MESSAGES: Record<LinkUnavailableReason, string> = {
	'not-paired': 'The Browser link is not paired yet. Pair your browser in the plugin settings.',
	'browser-closed': 'Your browser is closed, or the ChatBridge extension is off. Open the browser and sync again.',
	'not-logged-in': 'Not logged in to this site in your browser. Log in there and sync again.',
	'tab-failed': 'The browser could not open the site. Check that it loads in your browser and sync again.',
	'other-login': 'Your browser is logged in to another account of this site. Switch it to this account and sync again.',
	'answer-too-large': 'Your browser sent an answer too large for the Browser link. Update the ChatBridge extension in your browser and sync again.',
};

export class BrowserLinkUnavailable extends Error {
	/** `detail`: a fuller message for the reason (who is logged in, who was expected). */
	constructor(readonly reason: LinkUnavailableReason, site?: string, detail?: string) {
		super(detail ?? (reason === 'not-logged-in' && site ? `Not logged in to ${site} in your browser. Log in there and sync again.` : MESSAGES[reason]));
		this.name = 'BrowserLinkUnavailable';
	}
}

/** The browser refused or failed a request for another reason (shown, then the sync stops as usual). */
export class BrowserLinkError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'BrowserLinkError';
	}
}

/**
 * A failure the browser reported (its `kind` and short `message`) as the error a sync knows:
 * not logged in, or no tab / out of time, mean the account is skipped (BrowserLinkUnavailable);
 * anything else stops the sync with a BrowserLinkError. Used by the plugin's link server and by
 * a standalone extension that performs the requests itself.
 */
export function toError(kind: LinkErrorKind | undefined, message?: string): Error {
	switch (kind) {
		case 'not-logged-in': return new BrowserLinkUnavailable('not-logged-in');
		case 'no-tab':
		case 'timeout': return new BrowserLinkUnavailable('tab-failed');
		case 'not-allowed': return new BrowserLinkError('The browser refused this request: not on its list of allowed sites.');
		// The browser's own short reason (e.g. "Failed to fetch"); it never carries an address or a login.
		default: return new BrowserLinkError(`The browser could not do this request (${kind === 'blocked' ? 'blocked' : 'failed'}${typeof message === 'string' && message ? `: ${message.replace(/https?:\/\/\S+/g, '(address)').slice(0, 120)}` : ''}).`);
	}
}
