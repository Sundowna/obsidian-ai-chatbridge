// Login windows: you sign in on the real website, in a window inside Obsidian.
// The login cookies stay in that window's own Electron storage (outside the vault,
// protected the way the system protects Obsidian's own: Windows DPAPI, the macOS Keychain,
// the Linux keyring if one runs) – never in data.json, never in a note, never logged.
// The plugin reads them in memory only, when it needs them for a sync.

export type Provider = 'claude' | 'chatgpt' | 'lumo' | 'gemini';

/** Which login window: the account's id picks its own separate cookie storage. */
export interface LoginRef {
	provider: Provider;
	id: string;
}

interface Site {
	start: string;
	origin: string;
	partition: string;
	title: string;
	/** Cookie that proves you are logged in (null = not known yet; you close the window yourself). */
	loginCookie: string | null;
	/** The login cookie's name only starts with `loginCookie` (Proton adds the session's ID). */
	loginCookieIsPrefix?: boolean;
	/** Read cookies by domain, for sites that scope them to a path below the origin. */
	cookieDomain?: string;
	/** Runs in the login window; the login is finished once it returns true. */
	loginDoneInPage?: string;
	/** Present the window as Firefox: Google refuses sign-in from embedded Chromium windows. */
	asFirefox?: boolean;
}

/** True in a Gemini page that belongs to a signed-in Google account. */
export const GEMINI_SIGNED_IN = `location.origin === 'https://gemini.google.com' && typeof (window.WIZ_global_data || {}).SNlM0e === 'string'`;

export const SITES: Record<Provider, Site> = {
	claude: {
		start: 'https://claude.ai/login',
		origin: 'https://claude.ai',
		partition: 'persist:claude-chat-sync-claude',
		title: 'Log in to claude.ai',
		loginCookie: 'sessionKey',
	},
	chatgpt: {
		// The dedicated sign-in page, not the chat screen (checked 2026-11-09).
		start: 'https://chatgpt.com/auth/login',
		origin: 'https://chatgpt.com',
		partition: 'persist:claude-chat-sync-chatgpt',
		title: 'Log in to ChatGPT',
		// Seen in the login window's cookies (2026-11-06); ChatGPT splits it into .0 and .1.
		loginCookie: '__Secure-next-auth.session-token',
	},
	lumo: {
		// Proton's sign-in page for Lumo (checked 2026-11-09). It hands over to lumo.proton.me.
		start: 'https://account.proton.me/lumo',
		origin: 'https://lumo.proton.me',
		partition: 'persist:ai-chatbridge-lumo',
		title: 'Log in to Lumo',
		loginCookie: 'AUTH-',
		loginCookieIsPrefix: true,
		cookieDomain: 'lumo.proton.me',
		// The cookie comes first; the sync also needs the session Proton then saves in the page.
		// account.proton.me keeps "ps-" entries too, so the page must be Lumo's own.
		loginDoneInPage: `location.origin === 'https://lumo.proton.me' && Object.keys(localStorage).some((k) => k.startsWith('ps-'))`,
	},
	gemini: {
		// Google's sign-in, handing over to Gemini. One Google login also opens AI Studio.
		start: 'https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fgemini.google.com%2Fapp',
		origin: 'https://gemini.google.com',
		partition: 'persist:ai-chatbridge-gemini',
		title: 'Log in to Google (Gemini and AI Studio)',
		// Google's session cookie, set on .google.com.
		loginCookie: '__Secure-1PSID',
		// Gemini puts its request token (SNlM0e) in the page only for a signed-in account.
		loginDoneInPage: GEMINI_SIGNED_IN,
		// Google answers "This browser or app may not be secure" to Obsidian's window (seen
		// 2026-11-10) but lets Firefox sign in, as other desktop apps with Google logins found.
		asFirefox: true,
	},
};

// --- the small part of Electron we use (through Obsidian's electron.remote) ---
interface Cookie {
	name: string;
	value: string;
}
interface Session {
	fetch?(url: string, init: RequestInit): Promise<Response>;
	cookies: {
		get(filter: { url: string } | { domain: string }): Promise<Cookie[]>;
		set(details: { url: string; name: string; value: string; domain?: string; path: string; secure: boolean; httpOnly: boolean }): Promise<void>;
	};
	clearStorageData(): Promise<void>;
	setPermissionRequestHandler?(handler: (webContents: unknown, permission: string, callback: (granted: boolean) => void) => void): void;
	setPermissionCheckHandler?(handler: (webContents: unknown, permission: string) => boolean): void;
	setUserAgent(ua: string): void;
	getUserAgent(): string;
	webRequest: {
		onBeforeSendHeaders(listener: (d: { requestHeaders: Record<string, string> }, callback: (r: { requestHeaders: Record<string, string> }) => void) => void): void;
		onBeforeSendHeaders(filter: { urls: string[] }, listener: (d: { requestHeaders: Record<string, string> }, callback: (r: { requestHeaders: Record<string, string> }) => void) => void): void;
		onSendHeaders(filter: { urls: string[] }, listener: (d: { id: number; requestHeaders: Record<string, string> }) => void): void;
		onSendHeaders(listener: null): void;
		onCompleted(filter: { urls: string[] }, listener: (d: { id: number; url: string; statusCode: number }) => void): void;
		onCompleted(listener: null): void;
	};
}
interface Win {
	loadURL(url: string): Promise<void>;
	isDestroyed(): boolean;
	close(): void;
	focus(): void;
	webContents: {
		removeAllListeners(event: string): void;
		on(event: 'did-start-navigation', listener: (e: { url?: string; isMainFrame?: boolean }, url?: string, isInPlace?: boolean, isMainFrame?: boolean) => void): void;
		setUserAgent(ua: string): void;
		setWindowOpenHandler(handler: (details: { url: string }) => unknown): void;
		executeJavaScript(code: string): Promise<unknown>;
	};
}
interface Remote {
	BrowserWindow: new (options: Record<string, unknown>) => Win;
	session: { fromPartition(partition: string): Session };
}

function remote(): Remote | null {
	const r = (window as unknown as { electron?: { remote?: Partial<Remote> } }).electron?.remote;
	return r?.BrowserWindow && r.session ? (r as Remote) : null;
}

/** The first account keeps the storage it always had, so upgrading does not log you out. */
function partition(login: LoginRef): string {
	const base = SITES[login.provider].partition;
	return login.id === 'default' ? base : `${base}-${login.id}`;
}

function session(login: LoginRef): Session {
	const r = remote();
	if (!r) throw new Error('Login windows are not available in this Obsidian (desktop only).');
	return r.session.fromPartition(partition(login));
}

/** Obsidian's browser name without the "Electron/…" and "obsidian/…" parts (some logins refuse those). */
function plainUserAgent(ses: Session): string {
	return ses.getUserAgent().replace(/\s(obsidian|Electron)\/\S+/gi, '');
}

/** Firefox's name for this system, at the version Firefox has today (a release every four weeks). */
export function firefoxUserAgent(chromeAgent: string, now = Date.now()): string {
	const version = 128 + Math.floor((now - Date.UTC(2024, 6, 9)) / (28 * 86_400_000));
	const system = /Windows/.test(chromeAgent) ? 'Windows NT 10.0; Win64; x64'
		: /Mac OS X/.test(chromeAgent) ? 'Macintosh; Intel Mac OS X 10.15'
		: 'X11; Linux x86_64';
	return `Mozilla/5.0 (${system}; rv:${version}.0) Gecko/20100101 Firefox/${version}.0`;
}

/** Google's sign-in pages. Every login window presents as Firefox there: Google blocks sign-in from embedded Chromium. */
export const GOOGLE_SIGN_IN_URLS = ['https://accounts.google.com/*', 'https://accounts.youtube.com/*'];

/** True for a page of Google's sign-in (a "Continue with Google" from claude.ai or ChatGPT lands there). */
export function isGoogleSignIn(url: string): boolean {
	try {
		const u = new URL(url);
		return u.protocol === 'https:' && (u.host === 'accounts.google.com' || u.host === 'accounts.youtube.com');
	} catch {
		return false;
	}
}

/** Request headers as Firefox would send them: its browser name, and no Chromium "client hints". */
export function asFirefoxHeaders(headers: Record<string, string>, firefox: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [name, value] of Object.entries(headers)) {
		if (/^sec-ch-ua/i.test(name)) continue;
		out[name] = /^user-agent$/i.test(name) ? firefox : value;
	}
	return out;
}

/** What a login window's pages may use. Signing in needs none of camera, microphone, location, notifications or devices. */
const ALLOWED_PERMISSIONS = new Set(['clipboard-sanitized-write']);

/**
 * Electron grants every permission a page asks for unless told otherwise, and these windows
 * open whatever the login sites link to. So: refuse everything a sign-in does not need.
 */
function lockPermissions(ses: Session): void {
	ses.setPermissionRequestHandler?.((_wc, permission, callback) => callback(ALLOWED_PERMISSIONS.has(permission)));
	ses.setPermissionCheckHandler?.((_wc, permission) => ALLOWED_PERMISSIONS.has(permission));
}

/** Sets the browser name a login's windows use. Firefox sends no Chromium "client hints", so those go too. */
function prepareSession(ses: Session, site: Site): void {
	lockPermissions(ses);
	if (!site.asFirefox) {
		const plain = plainUserAgent(ses);
		ses.setUserAgent(plain);
		// The site itself keeps this browser name (Cloudflare compares it with the sync's requests);
		// only Google's sign-in pages get Firefox's, as the Gemini window does everywhere.
		const firefox = firefoxUserAgent(plain);
		ses.webRequest.onBeforeSendHeaders({ urls: GOOGLE_SIGN_IN_URLS }, (d, callback) => callback({ requestHeaders: asFirefoxHeaders(d.requestHeaders, firefox) }));
		return;
	}
	ses.setUserAgent(firefoxUserAgent(plainUserAgent(ses)));
	ses.webRequest.onBeforeSendHeaders((d, callback) => {
		const requestHeaders = { ...d.requestHeaders };
		for (const name of Object.keys(requestHeaders)) if (/^sec-ch-ua/i.test(name)) delete requestHeaders[name];
		callback({ requestHeaders });
	});
}

/** The browser name the login window uses – requests must send the same one (Cloudflare checks it). */
export function loginUserAgent(login: LoginRef): string {
	return plainUserAgent(session(login));
}

/** True when requests can go through the login window's own storage (`loginFetch`). */
export function hasLoginFetch(login: LoginRef): boolean {
	try {
		return typeof session(login).fetch === 'function';
	} catch {
		return false;
	}
}

/** Login windows exist here (Obsidian on a computer). Not on a phone or tablet. */
export function hasLoginWindows(): boolean {
	return remote() !== null;
}

/** The app's own browser name, for a device without login windows; same clean-up as above. */
export function deviceUserAgent(): string {
	// Not used to tell systems apart: requests carry the same name the app itself sends.
	const { userAgent } = window.navigator;
	return userAgent.replace(/\s(obsidian|Electron)\/\S+/gi, '');
}

/** Use the login window's Chromium transport with redirects under caller control. */
export async function loginFetch(login: LoginRef, url: string, init: RequestInit, timeoutMs = 120_000): Promise<Response> {
	const ses = session(login);
	if (!ses.fetch) throw new Error('This Obsidian build does not support controlled downloads.');
	// The request runs in Obsidian's main process: an AbortSignal from this window cannot
	// cross over (Electron refuses the whole request, seen 2026-11-16), so time out here instead.
	const { signal: _unused, ...rest } = init;
	let timer: number | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = window.setTimeout(() => reject(new Error(`no answer within ${Math.round(timeoutMs / 1000)} s`)), timeoutMs);
	});
	try {
		return await Promise.race([ses.fetch(url, rest), timeout]);
	} finally {
		window.clearTimeout(timer);
	}
}

const open = new Map<string, Win>();
const sleep = (ms: number) => new Promise((r) => window.setTimeout(r, ms));
const MAX_WAIT_MS = 15 * 60_000;

export type LoginResult = 'logged-in' | 'closed';

async function loginDone(win: Win, site: Site): Promise<boolean> {
	if (!site.loginDoneInPage) return true;
	try {
		return (await win.webContents.executeJavaScript(site.loginDoneInPage)) === true;
	} catch {
		return false; // the page is between navigations
	}
}

/**
 * Opens the website's login page in its own window and waits. Ends when the login
 * cookie appears (window closes itself) or when you close the window.
 */
export async function openLogin(login: LoginRef, accountLabel?: string): Promise<LoginResult> {
	const windowKey = partition(login);
	const existing = open.get(windowKey);
	if (existing && !existing.isDestroyed()) {
		existing.focus();
		return 'closed';
	}
	const r = remote();
	if (!r) throw new Error('Login windows are not available in this Obsidian (desktop only).');
	const site = SITES[login.provider];
	const ses = r.session.fromPartition(windowKey);
	prepareSession(ses, site);
	const win = new r.BrowserWindow({
		width: 1000,
		height: 800,
		title: accountLabel ? `${site.title} (${accountLabel})` : site.title,
		autoHideMenuBar: true,
		webPreferences: { partition: windowKey, nodeIntegration: false, contextIsolation: true, sandbox: true },
	});
	open.set(windowKey, win);
	// Obsidian hands every jump to another website to your default browser (it does this
	// for all its windows). Logins jump between sites (e.g. chatgpt.com -> auth.openai.com),
	// so this window – and only this one – keeps those jumps inside itself.
	win.webContents.removeAllListeners('will-navigate');
	// Links that would open a new window open in this window instead.
	// (Called back asynchronously, so Obsidian's main process gets no answer and blocks the popup.)
	win.webContents.setWindowOpenHandler(({ url }) => {
		if (/^https:\/\//i.test(url) && !win.isDestroyed()) win.loadURL(url).catch(() => undefined);
		return { action: 'deny' };
	});
	// Google mode on Google's sign-in pages: the page itself sees Firefox's name too, not only
	// the requests (set above on the storage). Back on the site, the window's own name returns.
	if (!site.asFirefox) {
		const plain = plainUserAgent(ses);
		const firefox = firefoxUserAgent(plain);
		win.webContents.on('did-start-navigation', (e, url, _inPlace, isMainFrame) => {
			const to = typeof url === 'string' ? url : e?.url;
			const main = typeof isMainFrame === 'boolean' ? isMainFrame : e?.isMainFrame;
			if (!main || !to || win.isDestroyed()) return;
			win.webContents.setUserAgent(isGoogleSignIn(to) ? firefox : plain);
		});
	}
	// Redirects during login make loadURL report "aborted"; that is normal.
	win.loadURL(site.start).catch(() => undefined);

	const started = Date.now();
	try {
		while (!win.isDestroyed()) {
			await sleep(1000);
			if (win.isDestroyed()) break;
			if (site.loginCookie && (await isLoggedIn(login)) && (await loginDone(win, site))) {
				win.close();
				forgetVerdict(login);
				return 'logged-in';
			}
			if (Date.now() - started > MAX_WAIT_MS) {
				win.close();
				break;
			}
		}
		return 'closed';
	} finally {
		open.delete(windowKey);
	}
}

/** A site opened invisibly with this account's login, once it has a working session. */
/** Sign-in pages a site sends you to when it does not take the stored login. */
const SIGN_IN_ORIGINS = ['https://accounts.google.com', 'https://account.proton.me'];

/** Where a hidden page ended up, read in the page: its origin, whether it finished loading, and the HTTP status it got. */
const LANDED_CODE = `(() => { try { const n = performance.getEntriesByType('navigation')[0]; return JSON.stringify({ origin: location.origin, complete: document.readyState === 'complete', status: (n && n.responseStatus) || 0 }); } catch (e) { return '{}'; } })()`;

/**
 * Why the last hidden page of each login did not get ready (#43): 'refused' when the site
 * answered without the login, 'unclear' when it did not answer (offline, too slow, a server
 * error). Only a refusal may tell the login row; the rest is not the site's verdict.
 */
const openFailures = new Map<string, 'refused' | 'unclear'>();

/** 'refused' when the last hidden page of this login failed because the site did not take the login. */
export function lastOpenFailure(login: LoginRef): 'refused' | 'unclear' | undefined {
	return openFailures.get(verdictKey(login));
}

/**
 * True when a page that never got ready was answered by the site without the login: it ended
 * on a sign-in page, or (with `ownPage`) on the site's own page, loaded and not an error.
 * Offline, Chromium shows its own error page (no http origin); a destroyed window cannot say.
 */
async function siteAnsweredSignedOut(win: Win, origin: string, ownPage: boolean): Promise<boolean> {
	try {
		const l = JSON.parse(String(await win.webContents.executeJavaScript(LANDED_CODE))) as { origin?: string; complete?: boolean; status?: number };
		const served = typeof l.status === 'number' && (l.status === 0 || (l.status >= 200 && l.status < 400));
		if (!l.origin || !served) return false;
		if (SIGN_IN_ORIGINS.includes(l.origin)) return true;
		return ownPage && l.origin === origin && l.complete === true;
	} catch {
		return false;
	}
}

export interface HiddenPage {
	uid: string;
	appVersion: string;
	/** Runs code in the page; the code must produce a string. Never log the result. */
	run(code: string): Promise<string>;
	close(): void;
}

function requestHeader(headers: Record<string, string>, name: string): string {
	const key = Object.keys(headers).find((h) => h.toLowerCase() === name);
	return key ? (headers[key] ?? '') : '';
}

/**
 * Opens `url` in a hidden window and waits until the page itself gets a 200 from a `ready`
 * API path, then keeps the identity headers that request used. Null if it never does.
 */
export async function openHiddenPage(login: LoginRef, url: string, apiUrls: string, ready: RegExp, timeoutMs: number): Promise<HiddenPage | null> {
	const r = remote();
	if (!r) throw new Error('Login windows are not available in this Obsidian (desktop only).');
	const windowKey = partition(login);
	const ses = r.session.fromPartition(windowKey);
	lockPermissions(ses);
	ses.setUserAgent(plainUserAgent(ses));
	const sent = new Map<number, { uid: string; appVersion: string }>();
	let identity: { uid: string; appVersion: string } | null = null;
	let apiRefused = false; // the page's own API said the login is not valid (401/403)
	ses.webRequest.onSendHeaders({ urls: [apiUrls] }, (d) => {
		sent.set(d.id, { uid: requestHeader(d.requestHeaders, 'x-pm-uid'), appVersion: requestHeader(d.requestHeaders, 'x-pm-appversion') });
	});
	ses.webRequest.onCompleted({ urls: [apiUrls] }, (d) => {
		const headers = sent.get(d.id);
		sent.delete(d.id);
		if (d.statusCode === 200 && headers?.uid && headers.appVersion && ready.test(new URL(d.url).pathname)) identity = headers;
		if (d.statusCode === 401 || d.statusCode === 403) apiRefused = true;
	});
	const stopWatching = () => {
		ses.webRequest.onSendHeaders(null);
		ses.webRequest.onCompleted(null);
	};
	const win = new r.BrowserWindow({
		show: false,
		webPreferences: { partition: windowKey, nodeIntegration: false, contextIsolation: true, sandbox: true },
	});
	const key = `${windowKey}:hidden`;
	open.set(key, win);
	const close = () => {
		stopWatching();
		open.delete(key);
		if (!win.isDestroyed()) win.close();
	};
	win.webContents.removeAllListeners('will-navigate');
	win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
	win.loadURL(url).catch(() => undefined);

	const started = Date.now();
	while (!identity && !win.isDestroyed() && Date.now() - started < timeoutMs) await sleep(250);
	if (!identity || win.isDestroyed()) {
		// Its own page loading is no verdict here: the API must say no, or the page must be the sign-in.
		const refused = apiRefused || (await siteAnsweredSignedOut(win, SITES[login.provider].origin, false));
		openFailures.set(verdictKey(login), refused ? 'refused' : 'unclear');
		close();
		return null;
	}
	openFailures.delete(verdictKey(login));
	const { uid, appVersion } = identity as { uid: string; appVersion: string };
	stopWatching();
	return {
		uid,
		appVersion,
		close,
		run: async (code) => {
			if (win.isDestroyed()) throw new Error('The hidden window was closed.');
			return String(await win.webContents.executeJavaScript(code));
		},
	};
}

/** A site opened invisibly with this account's login. */
export interface ReadyPage {
	/** Runs code in the page; the code must produce a string. Never log the result. */
	run(code: string): Promise<string>;
	/** Opens another address in the same hidden window and waits until `ready` is true there. */
	goTo(url: string, ready: string, timeoutMs: number): Promise<boolean>;
	close(): void;
}

/** Cookies pasted in the settings, for a hidden window when the login window has no login. */
export interface PastedCookies {
	pairs: readonly [string, string][];
	/** Where they are set, e.g. ".google.com". */
	domain: string;
}

/**
 * Opens `url` in a hidden window and waits until the expression `ready` is true in the page.
 * Null if it never is (not logged in, or the site changed).
 * With `pasted`, the window gets a storage of its own, in memory only, holding just those
 * cookies; it is emptied on close and the login window's own storage is never touched.
 */
export async function openReadyPage(login: LoginRef, url: string, ready: string, timeoutMs: number, pasted?: PastedCookies): Promise<ReadyPage | null> {
	const r = remote();
	if (!r) throw new Error('Login windows are not available in this Obsidian (desktop only).');
	// No "persist:" prefix: Electron keeps such a storage in memory and never writes it to disk.
	const windowKey = pasted ? `${partition(login).replace(/^persist:/, '')}-pasted` : partition(login);
	const ses = r.session.fromPartition(windowKey);
	prepareSession(ses, SITES[login.provider]);
	if (pasted) {
		await ses.clearStorageData();
		const at = SITES[login.provider].origin;
		for (const [name, value] of pasted.pairs) {
			// __Host- cookies must not name a domain; the rest go on the whole site.
			const domain = name.startsWith('__Host-') ? undefined : pasted.domain;
			await ses.cookies.set({ url: at, name, value, domain, path: '/', secure: true, httpOnly: false });
		}
	}
	const win = new r.BrowserWindow({
		show: false,
		webPreferences: { partition: windowKey, nodeIntegration: false, contextIsolation: true, sandbox: true },
	});
	const key = `${windowKey}:hidden`;
	open.set(key, win);
	const close = () => {
		open.delete(key);
		if (!win.isDestroyed()) win.close();
		if (pasted) void ses.clearStorageData().catch(() => undefined);
	};
	win.webContents.removeAllListeners('will-navigate');
	win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
	const goTo = async (to: string, until: string, ms: number): Promise<boolean> => {
		win.loadURL(to).catch(() => undefined);
		const started = Date.now();
		await sleep(500); // let the old page go before asking the new one
		while (!win.isDestroyed() && Date.now() - started < ms) {
			try {
				if ((await win.webContents.executeJavaScript(until)) === true) return true;
			} catch {
				// between navigations
			}
			await sleep(250);
		}
		return false;
	};
	if (!(await goTo(url, ready, timeoutMs))) {
		const refused = await siteAnsweredSignedOut(win, new URL(url).origin, true);
		openFailures.set(verdictKey(login), refused ? 'refused' : 'unclear');
		close();
		return null;
	}
	openFailures.delete(verdictKey(login));
	return {
		close,
		goTo,
		run: async (code) => {
			if (win.isDestroyed()) throw new Error('The hidden window was closed.');
			return String(await win.webContents.executeJavaScript(code));
		},
	};
}

/** The site's cookies, read in memory. Never store or log the values. */
async function cookies(login: LoginRef): Promise<Cookie[]> {
	const site = SITES[login.provider];
	const list = await session(login).cookies.get(site.cookieDomain ? { domain: site.cookieDomain } : { url: site.origin });
	return Array.from(list, (c) => ({ name: String(c.name), value: String(c.value) }));
}

export async function cookieValue(login: LoginRef, name: string): Promise<string | null> {
	try {
		const c = (await cookies(login)).find((x) => x.name === name);
		return c?.value ? c.value : null;
	} catch {
		return null;
	}
}

/** Names only (not secret) – shown in settings so you can see what the login left. */
export async function cookieNames(login: LoginRef): Promise<string[]> {
	try {
		return (await cookies(login)).map((c) => c.name).sort();
	} catch {
		return [];
	}
}

/** "name=value; …" for a request to the site. In memory only. */
export async function cookieHeader(login: LoginRef): Promise<string> {
	return (await cookies(login)).map((c) => `${c.name}=${c.value}`).join('; ');
}

/** The login cookie is there – also when the site splits it into parts ("name.0", "name.1"). */
export async function isLoggedIn(login: LoginRef): Promise<boolean> {
	const site = SITES[login.provider];
	const want = site.loginCookie;
	if (!want) return (await cookieNames(login)).length > 0;
	const prefix = site.loginCookieIsPrefix ? want : `${want}.`;
	try {
		return (await cookies(login)).some((c) => (c.name === want || c.name.startsWith(prefix)) && c.value !== '');
	} catch {
		return false;
	}
}

/**
 * What the site said about each account's stored login this session: true = accepted,
 * false = refused (the login cookie is there, but chatgpt.com answered without a login, #43).
 * Kept until Obsidian closes; forgotten by "Log out" and a new "Log in".
 */
const verdicts = new Map<string, boolean>();
const verdictKey = (login: LoginRef) => `${login.provider}:${login.id}`;
const listeners = new Set<(login: LoginRef) => void>();

function tell(login: LoginRef): void {
	for (const l of [...listeners]) l(login);
}

/** Notes whether the site took the login stored in this account's login window, and tells the open login rows. */
export function noteLoginAccepted(login: LoginRef, accepted: boolean): void {
	verdicts.set(verdictKey(login), accepted);
	tell(login);
}

/** Forgets what the site said, so the next look at the settings checks again. */
function forgetVerdict(login: LoginRef): void {
	if (verdicts.delete(verdictKey(login))) tell(login);
}

/** True when a login is stored but the site refused it at the last try. */
export function loginRefused(login: LoginRef): boolean {
	return verdicts.get(verdictKey(login)) === false;
}

/** True once the site has answered about this login this session (a check, a sync or Fetch projects). */
export function loginChecked(login: LoginRef): boolean {
	return verdicts.has(verdictKey(login));
}

/** Calls `listener` whenever the site's answer about a login changes; returns the way to stop. */
export function onLoginNoted(listener: (login: LoginRef) => void): () => void {
	listeners.add(listener);
	return () => void listeners.delete(listener);
}

/** Forgets the login: clears that window's cookies and storage. */
export async function logout(login: LoginRef): Promise<void> {
	await session(login).clearStorageData();
	forgetVerdict(login);
}

export function closeLoginWindows(): void {
	for (const w of open.values()) if (!w.isDestroyed()) w.close();
	open.clear();
}
