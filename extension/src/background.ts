// AI ChatBridge Browser link: the extension's service worker. A remote hand for the Obsidian
// plugin in your own, logged-in browser. It connects to the plugin on 127.0.0.1 only, and does
// two things there: a request from a tab of a supported site (with the browser's cookies), and
// a signed call from a background tab it opened itself. It never parses, stores or logs what
// the sites answer, and talks to nothing but those sites and 127.0.0.1.

import { fetchFrames, type LinkRequest } from '../../src/link/protocol';
import { isLinkOpenPage } from '../../src/link/sites';
import { closeAllOwn, closeLeftovers, handleLinkRequest, LinkFail, tidy } from './handle';

// Timers go through self: this is a service worker, which has no window.
const PING_MS = 20_000;

export type LinkState = 'not-paired' | 'connecting' | 'linked' | 'plugin-closed' | 'refused';

interface Pairing { port: number; token: string }

let ws: WebSocket | null = null;
let state: LinkState = 'not-paired';
let pingTimer: number | undefined;

async function onRequest(sock: WebSocket, raw: string): Promise<void> {
	let msg: (LinkRequest & { id: number }) | { op: 'pong' };
	try {
		msg = JSON.parse(raw) as typeof msg;
	} catch {
		return;
	}
	if (msg.op === 'pong' || typeof (msg as { id?: unknown }).id !== 'number') return;
	const req = msg;
	let frames: unknown[];
	try {
		const a = await handleLinkRequest(req);
		frames = req.op === 'fetch' && 'body' in a ? fetchFrames(req.id, a.status, a.headers, a.body) : [{ id: req.id, ok: true, ...a }];
	} catch (e) {
		const kind = e instanceof LinkFail ? e.kind : 'failed';
		frames = [{ id: req.id, ok: false, error: { kind, message: e instanceof Error ? e.message : 'failed' } }];
	}
	for (const f of frames) if (sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify(f));
}

// ---- connection ---------------------------------------------------------------------------

async function setState(s: LinkState): Promise<void> {
	state = s;
	await chrome.storage.session.set({ state: s }).catch(() => undefined);
}

function disconnected(sock: WebSocket, refused: boolean): void {
	if (ws !== sock) return;
	ws = null;
	self.clearInterval(pingTimer);
	void closeAllOwn();
	void setState(refused ? 'refused' : 'plugin-closed');
}

/**
 * This install's own random ID (one per browser or browser profile), so the plugin can pair
 * several browsers and send each account's requests to its own one. Made once, kept.
 */
let browserIdOnce: Promise<string> | null = null;
function browserId(): Promise<string> {
	// Asked once per start: two connects at the same moment must not each make a new ID.
	browserIdOnce ??= (async () => {
		const { browserId: saved } = await chrome.storage.local.get<{ browserId?: string }>('browserId');
		if (typeof saved === 'string' && /^[A-Za-z0-9_-]{6,64}$/.test(saved)) return saved;
		const id = self.crypto.randomUUID().replace(/-/g, '');
		await chrome.storage.local.set({ browserId: id });
		return id;
	})();
	return browserIdOnce;
}

/**
 * Opens the link with the saved pairing, or with `code` to pair. Resolves with the state
 * once the plugin has answered (or the attempt failed).
 */
async function connect(code?: string): Promise<LinkState> {
	const { pairing } = await chrome.storage.local.get<{ pairing?: Pairing }>('pairing');
	const port = code ? Number(/^(\d{2,5})-/.exec(code.trim())?.[1]) : pairing?.port;
	if (!port || port > 65535) {
		await setState(code ? 'refused' : 'not-paired');
		return state;
	}
	if (!code && ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return state;
	if (ws) {
		const old = ws;
		ws = null;
		old.close();
	}
	await setState('connecting');
	const browser = await browserId();
	const sock = new WebSocket(`ws://127.0.0.1:${port}`);
	ws = sock;
	return new Promise<LinkState>((resolve) => {
		let answered = false;
		sock.onopen = () => {
			sock.send(JSON.stringify(code ? { op: 'pair', code: code.trim(), browser } : { op: 'hello', token: pairing?.token ?? '', browser }));
		};
		sock.onmessage = (ev) => {
			const text = String(ev.data);
			if (!answered) {
				answered = true;
				let first: { op?: string; token?: string } = {};
				try {
					first = JSON.parse(text) as typeof first;
				} catch { /* not a welcome */ }
				void (async () => {
					if (first.op === 'paired' && typeof first.token === 'string') await chrome.storage.local.set({ pairing: { port, token: first.token } });
					if (first.op !== 'paired' && first.op !== 'welcome') {
						sock.close();
						resolve(state);
						return;
					}
					self.clearInterval(pingTimer);
					pingTimer = self.setInterval(() => { if (sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify({ op: 'ping' })); }, PING_MS);
					await setState('linked');
					resolve('linked');
				})();
				return;
			}
			void onRequest(sock, text);
		};
		sock.onclose = (ev) => {
			disconnected(sock, ev.code === 1008);
			if (!answered) {
				answered = true;
				resolve(ev.code === 1008 ? 'refused' : 'plugin-closed');
			}
		};
		sock.onerror = () => undefined;
	});
}

async function unpair(): Promise<void> {
	await chrome.storage.local.remove('pairing');
	const s = ws;
	ws = null;
	s?.close();
	self.clearInterval(pingTimer);
	await closeAllOwn();
	await setState('not-paired');
}

chrome.runtime.onMessage.addListener((m: { op?: string; code?: string }, sender, send) => {
	if (sender.id !== chrome.runtime.id) return false;
	if (m.op === 'pair' && typeof m.code === 'string') {
		void connect(m.code).then((s) => send({ state: s }));
		return true;
	}
	if (m.op === 'unpair') {
		void unpair().then(() => send({ state }));
		return true;
	}
	if (m.op === 'state') {
		send({ state });
		return false;
	}
	return false;
});

chrome.action?.onClicked.addListener(() => void chrome.runtime.openOptionsPage());
// Obsidian's "Open in browser" opens a small page on 127.0.0.1; that tab becomes the extension's
// page. Chrome: the page asks for it (works without site access); also: the tab is seen loading.
chrome.runtime.onMessageExternal?.addListener((m: { op?: string }, sender) => {
	if (m?.op === 'open-options' && sender.tab?.id !== undefined && isLinkOpenPage(sender.url)) void chrome.tabs.update(sender.tab.id, { url: chrome.runtime.getURL('options.html') });
});
chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
	if (isLinkOpenPage(info.url ?? (info.status === 'loading' ? tab.url : undefined))) void chrome.tabs.update(tabId, { url: chrome.runtime.getURL('options.html') });
});
void chrome.alarms.create('link', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((a) => {
	if (a.name !== 'link') return;
	void tidy();
	void connect();
});
chrome.runtime.onStartup.addListener(() => void connect());
chrome.runtime.onInstalled.addListener((d) => {
	// Right after installing: open the page where you paste the pairing code.
	if (d.reason === 'install') void chrome.runtime.openOptionsPage();
	void connect();
});
void closeLeftovers().then(() => connect());
