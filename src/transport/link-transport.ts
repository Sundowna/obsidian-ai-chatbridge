// The one mapping from Transport calls to Browser link requests, over any sender: the plugin's
// link server (BrowserLinkTransport) or the extension's own service worker (InBrowserTransport).
// Browser-safe: no Obsidian, Electron or Node module.

import { BrowserLinkUnavailable } from '../link/errors';
import { toBase64, type FetchRequest, type LinkAnswer, type LinkAnswers, type LinkRequest } from '../link/protocol';
import type { PastedCookies } from '../login';
import type { PageAnswer, PageCall, PageValue, ReadyCheck, SitePage, SiteRequest, SiteResponse, SiteValue, Transport } from './types';

/**
 * Performs one request in the browser and gives back its answer. The sender owns the timeout:
 * `timeoutMs` is a hint it must enforce itself (missing = the sender's own).
 */
export type LinkSend = (req: LinkRequest, timeoutMs?: number) => Promise<LinkAnswer>;

/** The site each named site value is read from. */
const SITE_OF: Record<SiteValue, string> = {
	'claude-org': 'https://claude.ai/',
	'chatgpt-device-id': 'https://chatgpt.com/',
	'chatgpt-workspace': 'https://chatgpt.com/',
};

/** The site's name in messages ("Not logged in to Gemini in your browser"). */
function siteName(url: string): string {
	try {
		const host = new URL(url).host;
		if (host === 'gemini.google.com') return 'Gemini';
		if (host === 'aistudio.google.com') return 'AI Studio';
		if (host === 'chatgpt.com') return 'ChatGPT';
		if (host === 'claude.ai') return 'claude.ai';
		return host;
	} catch {
		return 'this site';
	}
}

function answer(status: number, headers: Record<string, string>, body: Uint8Array): SiteResponse {
	const arrayBuffer = new Uint8Array(body).buffer;
	let text: string | undefined;
	const readText = () => (text ??= new TextDecoder().decode(body));
	return {
		status,
		headers,
		arrayBuffer,
		get text() { return readText(); },
		get json(): unknown {
			const value: unknown = JSON.parse(readText());
			return value;
		},
	};
}

/** Sends `req` and types its answer by the request's op. */
async function ask<R extends LinkRequest>(send: LinkSend, req: R, timeoutMs?: number): Promise<LinkAnswers[R['op']]> {
	return (await send(req, timeoutMs)) as LinkAnswers[R['op']];
}

function fetchRequest(url: string, method: 'GET' | 'POST', headers: Record<string, string>, body?: string | ArrayBuffer, redirect?: 'follow' | 'manual'): FetchRequest {
	const bytes = body === undefined ? undefined : typeof body === 'string' ? new TextEncoder().encode(body) : new Uint8Array(body);
	return { op: 'fetch', url, method, headers, ...(bytes ? { body64: toBase64(bytes) } : {}), ...(redirect ? { redirect } : {}) };
}

export class LinkTransport implements Transport {
	readonly kind = 'browser-link' as const;

	/** `link`: the sender for this call, or throws why the browser cannot be reached right now. */
	constructor(private readonly link: () => LinkSend) {}

	async request(req: SiteRequest): Promise<SiteResponse> {
		const send = this.link();
		// The browser adds its own cookies and browser name; headers that only carried the login
		// window's login are left out (the browser would refuse some of them anyway).
		const drop = new Set((req.loginOnly ?? []).map((h) => h.toLowerCase()));
		const headers: Record<string, string> = {};
		for (const [k, v] of Object.entries(req.headers)) if (!drop.has(k.toLowerCase())) headers[k] = v;
		if (req.contentType && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers['Content-Type'] = req.contentType;
		const r = await ask(send, fetchRequest(req.url, req.method, headers, req.body));
		return answer(r.status, r.headers, r.body);
	}

	canFetchInBrowser(): boolean {
		return true;
	}

	async fetchInBrowser(url: string, init: RequestInit, timeoutMs?: number): Promise<Response> {
		const send = this.link();
		const method = (init.method ?? 'GET').toUpperCase();
		if (method !== 'GET' && method !== 'POST') throw new Error(`The Browser link sends only GET and POST, not ${method}.`);
		// The browser sends its own cookies and browser name; the login window's are not sent.
		const headers: Record<string, string> = {};
		new Headers(init.headers).forEach((v, k) => { if (k !== 'cookie' && k !== 'user-agent') headers[k] = v; });
		const body = typeof init.body === 'string' || init.body instanceof ArrayBuffer ? init.body : undefined;
		const r = await ask(send, fetchRequest(url, method, headers, body, init.redirect === 'manual' ? 'manual' : 'follow'), timeoutMs);
		// A redirect the caller wanted to see comes back from the page as status 0 (opaque).
		const status = r.status >= 200 && r.status <= 599 ? r.status : 302;
		const empty = status === 204 || status === 205 || status === 304 || r.body.length === 0;
		return new Response(empty ? null : (r.body as unknown as BodyInit), { status, headers: r.headers });
	}

	isLoggedIn(): Promise<boolean> {
		// Whether the browser is logged in to the site shows only when its page opens; here it is
		// enough that the browser can be reached (otherwise this says why not).
		try {
			this.link();
			return Promise.resolve(true);
		} catch (e) {
			return Promise.reject(e instanceof Error ? e : new Error(String(e)));
		}
	}

	async siteValue(v: SiteValue): Promise<string | null> {
		const send = this.link();
		const value = (await ask(send, { op: 'read', site: SITE_OF[v], value: v })).value;
		return (typeof value === 'string' && value) || null;
	}

	async openPage(url: string, ready: ReadyCheck, timeoutMs: number, _pasted?: PastedCookies): Promise<SitePage | null> {
		const send = this.link();
		let page: string;
		try {
			page = (await ask(send, { op: 'open', url, ready, timeoutMs })).page;
		} catch (e) {
			if (e instanceof BrowserLinkUnavailable && e.reason === 'not-logged-in') throw new BrowserLinkUnavailable('not-logged-in', siteName(url));
			throw e;
		}
		return {
			call: async (c: PageCall): Promise<PageAnswer> => (await ask(send, { op: 'call', page, call: c })).answer,
			read: async (v: PageValue): Promise<string> => {
				const value = (await ask(send, { op: 'read', page, value: v })).value;
				return typeof value === 'string' ? value : '';
			},
			close: () => void send({ op: 'close', page }).catch(() => undefined),
		};
	}
}
