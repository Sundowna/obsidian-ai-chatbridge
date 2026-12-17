// One Browser link request performed in this browser: a request from a tab of a supported site
// (with the browser's cookies), a signed call or a value from a background tab this extension
// opened, or whether a tab of a site is open. Used by the service worker for the plugin's
// requests over the link; no WebSocket here, so code running in the extension itself can use it
// too. It never parses, stores or logs what the sites answer.

import { fromBase64, MAX_BODY_BYTES, type LinkAnswer, type LinkRequest } from '../../src/link/protocol';
import { isLinkImage, isLinkPage, isLinkTarget } from '../../src/link/sites';
import { pageCall, pageFetch, pageRead, readyCheck } from './page';
import { lookAtTab, newWatch } from './tab-watch';

const READY_CHECKS = new Set(['gemini-signed-in', 'studio-ready', 'loaded']);
const PAGE_VALUES = new Set(['google-account-id']);
/** Site values and the one site each may be read from. */
const SITE_VALUES: Record<string, string> = { 'claude-org': 'https://claude.ai', 'chatgpt-device-id': 'https://chatgpt.com', 'chatgpt-workspace': 'https://chatgpt.com' };
/** A fetch tab this extension opened is closed after this long without use. */
const FETCH_TAB_IDLE_MS = 60_000;

// ---- tabs this extension opened (never the user's own) ---------------------------------------

interface OwnTab { tabId: number; origin: string; kind: 'page' | 'fetch'; lastUse: number }
const own = new Map<string, OwnTab>();
let nextPage = 1;

async function remember(): Promise<void> {
	await chrome.storage.session.set({ ownTabs: [...own.values()].map((t) => t.tabId) });
}

/** After a restart of this worker: close the tabs an earlier run opened. */
export async function closeLeftovers(): Promise<void> {
	const { ownTabs } = await chrome.storage.session.get<{ ownTabs?: number[] }>('ownTabs');
	for (const id of ownTabs ?? []) await chrome.tabs.remove(id).catch(() => undefined);
	await chrome.storage.session.set({ ownTabs: [] });
}

async function closeOwn(key: string): Promise<void> {
	const t = own.get(key);
	own.delete(key);
	if (t) await chrome.tabs.remove(t.tabId).catch(() => undefined);
	await remember();
}

export async function closeAllOwn(): Promise<void> {
	for (const key of [...own.keys()]) await closeOwn(key);
}

function originOf(url: string | undefined): string | null {
	try {
		return url ? new URL(url).origin : null;
	} catch {
		return null;
	}
}

export class LinkFail extends Error {
	constructor(readonly kind: 'not-allowed' | 'no-tab' | 'not-logged-in' | 'timeout' | 'blocked' | 'failed', message: string) {
		super(message);
	}
}

const sleep = (ms: number) => new Promise((r) => self.setTimeout(r, ms));

async function inPage<A extends unknown[], R>(tabId: number, func: (...args: A) => R | Promise<R>, args: A): Promise<R> {
	const [res] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func, args });
	if (!res) throw new LinkFail('failed', 'no result from the page');
	return res.result as R;
}

/** Opens a background tab and waits until it is on `origin`, loaded, and `ready` holds there. */
async function openTab(url: string, ready: string, timeoutMs: number): Promise<number> {
	const origin = originOf(url)!;
	const tab = await chrome.tabs.create({ url, active: false });
	const id = tab.id!;
	const until = Date.now() + timeoutMs;
	const w = newWatch();
	while (Date.now() < until) {
		await sleep(500);
		const t = await chrome.tabs.get(id).catch(() => null);
		if (!t) throw new LinkFail('no-tab', 'the tab was closed');
		const look = lookAtTab(w, t, origin, Date.now());
		if (look === 'hidden') {
			// On a page this extension cannot see, such as Google's sign-in (#170).
			await chrome.tabs.remove(id).catch(() => undefined);
			throw new LinkFail('not-logged-in', 'the site sent the tab to a page outside the supported sites');
		}
		if (look === 'wait') continue; // loading, or sent to a sign-in page
		if (await inPage(id, readyCheck, [ready]).catch(() => false)) return id;
	}
	await chrome.tabs.remove(id).catch(() => undefined);
	// Sent to a sign-in page, or the site loaded but never showed a login (Gemini can be used
	// signed out): both mean "not logged in". Only a page that never loaded is a timeout.
	if (w.lastOrigin && w.lastOrigin !== origin) throw new LinkFail('not-logged-in', 'the site sent the tab to a sign-in page');
	if (w.loadedThere && ready !== 'loaded') throw new LinkFail('not-logged-in', 'the site loaded without a login');
	throw new LinkFail('timeout', 'the page did not become ready');
}

/** A tab where a request to `origin` can run: one of yours (read only), or one this extension opens. */
async function fetchTab(origin: string): Promise<number> {
	const mine = own.get(`fetch:${origin}`);
	if (mine && await chrome.tabs.get(mine.tabId).then((t) => originOf(t.url) === origin, () => false)) {
		mine.lastUse = Date.now();
		return mine.tabId;
	}
	const yours = (await chrome.tabs.query({ url: `${origin}/*` })).find((t) => t.status === 'complete' && t.id !== undefined && !t.discarded);
	if (yours?.id !== undefined) return yours.id;
	const id = await openTab(`${origin}/`, 'loaded', 45_000);
	own.set(`fetch:${origin}`, { tabId: id, origin, kind: 'fetch', lastUse: Date.now() });
	await remember();
	return id;
}

/** Performs one request and gives back its answer; throws LinkFail when it cannot be done. */
export async function handleLinkRequest(msg: LinkRequest): Promise<LinkAnswer> {
	switch (msg.op) {
		case 'fetch': {
			// A picture Gemini made. Seen 2026-11-27: a fetch from a Gemini page and the extension's
			// own fetch both fail ("Failed to fetch"), while opening the address in a tab shows the
			// picture with your Google login. So it is opened in a background tab of its own and read
			// there (same site, so the browser allows it), then the tab is closed. GET only; only a
			// picture comes back.
			if (isLinkImage(msg.url)) {
				if (msg.method !== 'GET' || msg.body64 !== undefined) throw new LinkFail('not-allowed', 'method not allowed');
				const tabId = await openTab(msg.url, 'loaded', 45_000);
				try {
					const here = (await chrome.tabs.get(tabId)).url ?? '';
					if (!isLinkImage(here)) throw new LinkFail('not-logged-in', 'the picture opened somewhere else');
					const r = await inPage(tabId, pageFetch, [{ url: here, method: 'GET', headers: {}, redirect: 'follow' as const }]);
					const type = (Object.entries(r.headers).find(([k]) => k.toLowerCase() === 'content-type')?.[1] ?? '').toLowerCase();
					const bytes = type.startsWith('image/') ? fromBase64(r.body64) : new Uint8Array(0);
					if (bytes.byteLength > MAX_BODY_BYTES) throw new LinkFail('blocked', 'picture too large');
					return { status: r.status, headers: r.headers, body: bytes };
				} catch (e) {
					if (e instanceof LinkFail) throw e;
					throw new LinkFail('failed', `picture tab (extension ${chrome.runtime.getManifest().version}): ${e instanceof Error ? e.message : 'failed'}`);
				} finally {
					await chrome.tabs.remove(tabId).catch(() => undefined);
				}
			}
			if (!isLinkTarget(msg.url) || !isLinkPage(msg.url)) throw new LinkFail('not-allowed', 'site not allowed');
			if (msg.method !== 'GET' && msg.method !== 'POST') throw new LinkFail('not-allowed', 'method not allowed');
			const tabId = await fetchTab(originOf(msg.url)!);
			const r = await inPage(tabId, pageFetch, [{ url: msg.url, method: msg.method, headers: msg.headers ?? {}, body64: msg.body64, redirect: msg.redirect }]);
			return { status: r.status, headers: r.headers, body: fromBase64(r.body64) };
		}
		case 'open': {
			if (!isLinkPage(msg.url)) throw new LinkFail('not-allowed', 'site not allowed');
			if (!READY_CHECKS.has(msg.ready)) throw new LinkFail('not-allowed', 'unknown ready check');
			const tabId = await openTab(msg.url, msg.ready, Math.min(msg.timeoutMs || 45_000, 120_000));
			const page = `p${nextPage++}`;
			own.set(page, { tabId, origin: originOf(msg.url)!, kind: 'page', lastUse: Date.now() });
			await remember();
			return { page };
		}
		case 'call': {
			const t = own.get(msg.page);
			if (!t || t.kind !== 'page') throw new LinkFail('no-tab', 'no such page');
			const tab = await chrome.tabs.get(t.tabId).catch(() => null);
			if (!tab || originOf(tab.url) !== t.origin) throw new LinkFail('not-logged-in', 'the tab left the site');
			if (!isLinkTarget(msg.call.url)) throw new LinkFail('not-allowed', 'target not allowed');
			if (msg.call.sign !== 'wiz-at' && msg.call.sign !== 'sapisidhash') throw new LinkFail('not-allowed', 'unknown signing');
			t.lastUse = Date.now();
			const answer = await inPage(t.tabId, pageCall, [msg.call]);
			return { answer };
		}
		case 'read': {
			if ('site' in msg) {
				const origin = originOf(msg.site);
				if (!isLinkPage(msg.site) || !origin || SITE_VALUES[msg.value] !== origin) throw new LinkFail('not-allowed', 'value not allowed for this site');
				const tabId = await fetchTab(origin);
				return { value: await inPage(tabId, pageRead, [msg.value]) };
			}
			const t = own.get(msg.page);
			if (!t || t.kind !== 'page') throw new LinkFail('no-tab', 'no such page');
			if (!PAGE_VALUES.has(msg.value)) throw new LinkFail('not-allowed', 'unknown page value');
			const tab = await chrome.tabs.get(t.tabId).catch(() => null);
			if (!tab || originOf(tab.url) !== t.origin) throw new LinkFail('not-logged-in', 'the tab left the site');
			t.lastUse = Date.now();
			return { value: await inPage(t.tabId, pageRead, [msg.value]) };
		}
		case 'close':
			await closeOwn(msg.page);
			return {};
		case 'status': {
			if (!isLinkPage(msg.site)) throw new LinkFail('not-allowed', 'site not allowed');
			const tabs = await chrome.tabs.query({ url: `${originOf(msg.site)!}/*` });
			return { tabOpen: tabs.length > 0 };
		}
		default:
			throw new LinkFail('not-allowed', 'unknown request');
	}
}

/** Closes fetch tabs this extension opened once they sit unused. */
export async function tidy(): Promise<void> {
	for (const [key, t] of own) if (t.kind === 'fetch' && Date.now() - t.lastUse > FETCH_TAB_IDLE_MS) await closeOwn(key);
}
