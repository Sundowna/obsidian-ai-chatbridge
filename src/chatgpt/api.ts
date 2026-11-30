// The ONLY place that talks to chatgpt.com.
// Rules: https://chatgpt.com only, GET only, only the addresses seen in DevTools
// (allowlist below), no retries, stop on anything odd.
// One exception to GET only (user decision, 2026-11-16): the memory summary has no GET, so it
// is read with the same empty POST the settings page sends. It never carries a body.
// Login: the cookies of the ChatGPT login window (or, without one, a pasted session cookie
// from secret storage) + the key the chatgpt.com page carries.
// Both stay in memory; every error text is cleaned of them before it is shown or logged.

import { requestUrl, RequestUrlResponse } from 'obsidian';
import { StopError } from '../api';
import { cookieHeader, cookieValue, deviceUserAgent, hasLoginFetch, isLoggedIn, loginFetch, loginUserAgent, noteLoginAccepted, type LoginRef } from '../login';
import { readGpt, type Answer } from '../mobile/probe';
import { BrowserLinkUnavailable } from '../link/errors';
import { transportFor, type Transport } from '../transport';
import { checkGptFileInfo, isChatId, isFileId, isGptFileGone, isMessageId } from './schema';
import { fingerprint, GptRateLimitError, retryDeadline } from './recovery';
import { sandboxPath } from './files';
import { CodexAppServer } from '../cloud/codex-app-server';
import { describePage, fallbackCookie, findAccessToken, inventoryIdentity, maskSecrets } from './token';
import { recordAnswer, recordError, recordFetchAnswer, type ErrorSource } from '../error-log';

const ORIGIN = 'https://chatgpt.com';
/** The headers that carry the login window's login (its cookies and its browser name). */
const LOGIN_HEADERS = ['Cookie', 'User-Agent'] as const;

/** Paths we may GET (exact, or the prefix before an ID). */
const ALLOWED = [
	/^\/$/,
	/^\/backend-api\/conversations$/,
	/^\/backend-api\/conversations\/[0-9a-f-]{36}$/,
	/^\/backend-api\/conversations\/[0-9a-f-]{36}\/messages$/,
	/^\/backend-api\/gizmos\/snorlax\/sidebar$/,
	/^\/backend-api\/files\/download\/file[-_][0-9A-Za-z]{10,64}$/,
	/^\/backend-api\/estuary\/content$/,
	/^\/api\/library\/files\/libfile_[0-9A-Za-z]{10,64}\/project-content$/,
	/^\/backend-api\/memories$/,
	/^\/backend-api\/user_system_messages$/,
];
/** A file's own download link on chatgpt.com. */
const ESTUARY = '/backend-api/estuary/content';
/** The per-file lookup: a JSON 403 here skips only that file. */
const FILE_INFO = /^\/backend-api\/files\/download\//;

/**
 * A ChatGPT Library file (uploads and long pastes saved in the Library). Seen 2026-11-26 with the owner's
 * login: the file lookup hands out `/api/library/files/libfile_…/project-content?file_id=file_…`
 * (no signature). With the login it answers 200 with the exact bytes (size = file_size_bytes),
 * named in `content-disposition`: `attachment; filename=…` for most files, `inline; filename=…`
 * for pasted text (`text/plain`, "Pasted text(…).txt", seen in the owner's sync after 0.41.2).
 * Without the login: 401 "Missing or invalid access token"; for one pasted item: 415
 * "Could not resolve file URL".
 */
const LIBRARY_FILE = /^\/api\/library\/files\/libfile_[0-9A-Za-z]{10,64}\/project-content$/;
/** A Library answer that names its file (attachment or inline); a page without one is never saved. */
const NAMED_FILE = /^\s*(attachment|inline)\s*;.*\bfilename\*?\s*=/i;

/** The one path that is read with POST, always without a body (see the rules above). */
const SUMMARY_STREAM = '/backend-api/memories/about_you/summary/stream';

/**
 * Turns per chat request – the value ChatGPT's own page uses (seen in DevTools).
 * 1000 was refused with 422 (2026-11-06). How the page asks for older turns is not
 * known yet, so a chat that does not fit is skipped (never half-saved) and logged.
 */
const NUM_TURNS = 10;

/**
 * Pauses before a ChatGPT GET is sent again after a network error (no HTTP answer at all, such as
 * a broken TLS connection). Two more tries, then the sync stops as before (issue #48).
 */
export const NETWORK_RETRY_WAITS_MS = [2000, 5000];

/** chatgpt.com handed out a download link to an address we have not checked yet. */
export class BlockedLinkError extends Error {
	constructor(readonly where: string) {
		super(`download link points to ${where}`);
	}
}

export interface Raw {
	bytes: ArrayBuffer;
	json: unknown;
}

/**
 * The download link inside a JSON answer of the generated-file route, or null if the answer is
 * not { status: "success", download_url } (then it is a preview or an error, not the file).
 */
export function sandboxLink(text: string): string | null {
	try {
		return checkGptFileInfo(JSON.parse(text)).url;
	} catch {
		return null;
	}
}

/** A JSON answer saying chatgpt.com no longer has the file (`file_not_found`). */
function gone(text: string): boolean {
	try {
		return isGptFileGone(JSON.parse(text));
	} catch {
		return false;
	}
}

function header(headers: Record<string, string>, name: string): string {
	const k = Object.keys(headers).find((h) => h.toLowerCase() === name);
	return k ? (headers[k] ?? '') : '';
}

/**
 * "Test mobile connection" only: one GET of chatgpt.com/api/auth/session with the pasted
 * session cookie, sent the way the sync sends its requests. The answer holds a login key, so
 * it stays in memory: the caller reads the status and type and never shows the text.
 */
export async function probeAuthSession(cookie: string, ua: string): Promise<{ status: number; headers: Record<string, string>; text: string }> {
	let res;
	try {
		res = await requestUrl({ url: `${ORIGIN}/api/auth/session`, method: 'GET', headers: { Accept: 'application/json', Cookie: cookie, 'User-Agent': ua, 'OAI-Language': 'en-US' }, throw: false });
	} catch (e) {
		let why = e instanceof Error ? e.message : String(e);
		for (const part of cookie.split('; ')) {
			const secret = part.slice(part.indexOf('=') + 1);
			if (secret.length >= 8) why = why.split(secret).join('[hidden]');
		}
		throw new Error(`Network error: ${maskSecrets(why)}`);
	}
	let text = '';
	try {
		text = res.text;
	} catch {
		text = '';
	}
	return { status: res.status, headers: res.headers, text };
}

/**
 * The light login check behind the settings' login row (#43): one GET of /api/auth/session
 * with the login window's login, instead of the whole start page a sync reads. Through the
 * window's own storage where it can, so a renewed login cookie is kept. Returns true
 * (accepted), false (refused) or null (no login stored, or no clear answer: nothing noted).
 * Login-window accounts only; the caller skips Browser link accounts.
 */
export async function checkStoredLogin(login: LoginRef): Promise<boolean | null> {
	if (!(await isLoggedIn(login))) return null;
	let answer: Answer;
	try {
		if (hasLoginFetch(login)) {
			const res = await loginFetch(login, `${ORIGIN}/api/auth/session`, { method: 'GET', headers: { Accept: 'application/json', 'User-Agent': loginUserAgent(login) }, credentials: 'include' }, 20_000);
			answer = { status: res.status, headers: { 'content-type': res.headers.get('content-type') ?? '' }, text: await res.text() };
		} else {
			answer = await probeAuthSession(await cookieHeader(login), loginUserAgent(login));
		}
	} catch {
		return null; // offline or no answer: leave the row as it is
	}
	const r = readGpt('', answer);
	if (r.challenge || (r.login !== 'accepted' && r.login !== 'refused')) return null;
	const accepted = r.login === 'accepted';
	noteLoginAccepted(login, accepted);
	return accepted;
}

export class GptApi {
	inventoryKey = '';
	/** The workspace of this login, if the key names one. Not secret. */
	workspaceId: string | undefined;
	private constructor(
		private readonly login: LoginRef,
		private cookie: string,
		private readonly deviceId: string | null,
		private readonly ua: string,
		private token: string | null,
	) {}

	private chosen?: Transport;
	/** How this account's requests reach chatgpt.com (made on first use). */
	private get transport(): Transport {
		return (this.chosen ??= transportFor(this.login));
	}

	/**
	 * Reads the login window's cookies and gets the page key. Without a login there, uses the
	 * pasted session cookie (`fallback`, from secret storage) instead. Stops if neither works.
	 */
	static async connect(login: LoginRef, fallback: string | null = null): Promise<GptApi> {
		let api: GptApi;
		const transport = transportFor(login);
		// Browser link: your own browser sends its login; only its device ID is read here.
		const viaLink = transport.kind === 'browser-link';
		const pasted = !viaLink && !(await transport.isLoggedIn());
		if (viaLink) {
			await transport.isLoggedIn(); // says why when the browser cannot be reached
			api = new GptApi(login, '', await transport.siteValue('chatgpt-device-id'), deviceUserAgent(), null);
		} else if (!pasted) {
			api = new GptApi(login, await cookieHeader(login), await cookieValue(login, 'oai-did'), loginUserAgent(login), null);
		} else {
			const cookie = fallback ? fallbackCookie(fallback) : null;
			if (fallback && !cookie) throw new StopError('The ChatGPT session cookie in the plugin settings does not look right. Paste the value of "__Secure-next-auth.session-token", or log in instead.');
			if (!cookie) throw new StopError('Not logged in to ChatGPT. Select "Log in" for this account in the plugin settings.');
			api = new GptApi(login, cookie, null, loginUserAgent(login), null);
		}
		let html: string;
		api.chosen = transport;
		if (!pasted && transport.canFetchInBrowser()) {
			// Through the login window's own storage, so the renewed login cookie chatgpt.com
			// sends back is kept there. Before 0.33 it was dropped, and after some days the
			// stored login no longer counted (seen 2026-11-16).
			html = await api.loginPage();
			if (!viaLink) api.cookie = await cookieHeader(login);
		} else {
			html = (await api.request('/', 'text/html', false, false)).text;
		}
		const token = findAccessToken(html);
		if (!token && viaLink) throw new BrowserLinkUnavailable('not-logged-in', 'ChatGPT');
		// The settings then say the stored login was refused, not "Logged in." (#43).
		if (!pasted) noteLoginAccepted(login, !!token);
		if (!token) {
			recordError(api.source, { service: 'ChatGPT', method: 'GET', url: `${ORIGIN}/`, status: 200, headers: { 'content-type': 'text/html' }, body: html, message: 'the chatgpt.com page held no login key', secrets: api.secrets });
			const fix = pasted ? 'the pasted session cookie may have expired – paste a fresh one or log in instead' : 'select "Log out", then "Log in" for this account in the plugin settings';
			throw new StopError(`chatgpt.com did not hand out a login key – ${fix}. If that does not help, send this to Claude: ${api.redact(describePage(html))}`);
		}
		api.token = token;
		// Use the workspace cookie from the same snapshot used for requests.
		const workspace = viaLink ? await transport.siteValue('chatgpt-workspace') : /(?:^|;\s*)_account=([^;]+)/.exec(api.cookie)?.[1] ?? null;
		const identity = inventoryIdentity(token, workspace);
		api.workspaceId = identity?.[1];
		api.inventoryKey = identity
			? 'account:' + await fingerprint(JSON.stringify(identity))
			: 'session:' + await fingerprint(JSON.stringify([token, workspace]));
		return api;
	}

	/** The account, so failed answers land in its error log. */
	private get source(): ErrorSource {
		return { provider: 'chatgpt', accountId: this.login.id };
	}

	/** Every login value, removed from what goes into the error log. */
	private get secrets(): string[] {
		return [this.token ?? '', ...this.cookie.split('; ').map((c) => c.slice(c.indexOf('=') + 1))];
	}

	/** Removes the login from any text before it is shown or logged. */
	redact(text: string): string {
		let t = text;
		for (const secret of [this.token, ...this.cookie.split('; ').map((c) => c.slice(c.indexOf('=') + 1))]) {
			if (secret && secret.length >= 8) t = t.split(secret).join('[hidden]');
		}
		return t.replace(/Bearer\s+[^\s"']+/gi, 'Bearer [hidden]');
	}

	/** One page of the chat list. `tpp` = the second list ChatGPT keeps separately; pinned chats appear only with `pinned`. */
	listPath(offset: number, tpp: boolean, archived = false, pinned = false): string {
		const origin = tpp ? 'conversation_origin=tpp' : 'exclude_conversation_origin=tpp';
		return `/backend-api/conversations?${origin}&expand=false&hide_snorlax=false&is_archived=${archived}&is_starred=${pinned}&limit=20&order=updated&offset=${offset}`;
	}

	readonly sidebarPath = '/backend-api/gizmos/snorlax/sidebar?conversations_per_gizmo=5&limit=20&owned_only=false';

	projectPagePath(cursor?: string): string {
		return cursor ? `${this.sidebarPath}&cursor=${encodeURIComponent(cursor)}` : this.sidebarPath;
	}

	chatPath(id: string): string {
		if (!isChatId(id)) throw new StopError('Refusing to fetch: ChatGPT chat ID has an odd format.');
		return `/backend-api/conversations/${id}?num_turns=${NUM_TURNS}&include_has_versions=true`;
	}

	/** The older part of a long chat, before the given message (as ChatGPT's page asks for it). */
	olderPath(id: string, beforeMessageId: string): string {
		if (!isChatId(id) || !isMessageId(beforeMessageId)) throw new StopError('Refusing to fetch: ChatGPT chat or message ID has an odd format.');
		return `/backend-api/conversations/${id}/messages?before=${beforeMessageId}&num_turns=${NUM_TURNS}&include_has_versions=true`;
	}

	/** Codex's cloud connection (chatgpt.com/codex), with the same login key. Read only. */
	async codexAppServer(pluginVersion: string): Promise<CodexAppServer> {
		if (!this.token) throw new StopError('Not connected to ChatGPT yet.');
		return CodexAppServer.open(this.token, pluginVersion, undefined, 180_000);
	}

	fileInfoPath(fileId: string, chatId: string): string {
		if (!isFileId(fileId) || !isChatId(chatId)) throw new StopError('Refusing to fetch: ChatGPT file ID has an odd format.');
		return `/backend-api/files/download/${fileId}?conversation_id=${chatId}&download_intent=false&inline=true`;
	}

	/** JSON answer, checked to really be JSON. */
	async get(path: string): Promise<Raw> {
		const res = await this.request(path, 'application/json', true, false);
		const ct = header(res.headers, 'content-type');
		if (!ct.includes('application/json')) {
			recordAnswer(this.source, 'ChatGPT', 'GET', new URL(path, ORIGIN).toString(), res, `sent "${ct || 'unknown type'}" instead of JSON`, this.secrets);
			throw new StopError(`chatgpt.com sent "${ct || 'unknown type'}" instead of JSON (maybe a Cloudflare check page).`);
		}
		try {
			return { bytes: res.arrayBuffer, json: JSON.parse(res.text) as unknown };
		} catch {
			recordAnswer(this.source, 'ChatGPT', 'GET', new URL(path, ORIGIN).toString(), res, 'answer was not valid JSON', this.secrets);
			throw new StopError('chatgpt.com\'s answer was not valid JSON.');
		}
	}

	/**
	 * The memory summary as chatgpt.com streams it (server-sent events). An empty POST, as the
	 * settings page sends it: no body, so it can never ask for a rewrite with a hint. If the
	 * stored summary is out of date, ChatGPT may write a fresh one first, as it does for the page.
	 */
	async memorySummaryStream(): Promise<string> {
		return (await this.request(`${SUMMARY_STREAM}?source=personalization-setting`, 'text/event-stream', true, false, 'POST')).text;
	}

	/** File info (JSON) or null if chatgpt.com says 404. */
	async fileInfo(fileId: string, chatId: string): Promise<unknown> {
		const res = await this.request(this.fileInfoPath(fileId, chatId), 'application/json', true, true);
		if (!res) return null;
		try {
			return JSON.parse(res.text) as unknown;
		} catch {
			throw new StopError('chatgpt.com\'s file answer was not valid JSON.');
		}
	}

	/**
	 * A file's exact bytes from the download link chatgpt.com handed out, or null on 404.
	 * chatgpt.com links: only estuary/content and Library files (only `?file_id=<file ID>`), with
	 * the login; a Library file must come back named as a file (attachment or inline). Links to other addresses
	 * (decided 2026-11-06: trust what chatgpt.com hands out): https only, and WITHOUT any
	 * login – no cookies, no key; the signed link itself grants access. If such a link
	 * fails, only that file is skipped (BlockedLinkError).
	 */
	async fileBytes(downloadUrl: string): Promise<ArrayBuffer | null> {
		const url = new URL(downloadUrl, ORIGIN);
		// The place without the query (which carries the signature), for the log.
		const where = `${url.host}${url.pathname.split('/').slice(0, 3).join('/')}/…`;
		if (url.origin !== ORIGIN) {
			if (url.protocol !== 'https:' || url.username || url.password) throw new BlockedLinkError(`${where} (unsafe URL)`);
			let res;
			try {
				res = await requestUrl({ url: url.toString(), method: 'GET', headers: { 'User-Agent': this.ua }, throw: false });
			} catch {
				recordError(this.source, { service: 'ChatGPT file link', method: 'GET', url: `https://${where}`, status: null, message: 'network error' });
				throw new BlockedLinkError(`${where} (network error)`);
			}
			if (res.status !== 200 && res.status !== 404) recordAnswer(this.source, 'ChatGPT file link', 'GET', `https://${where}`, res, `file link answered ${res.status}`);
			if (res.status === 429) throw new GptRateLimitError(retryDeadline(header(res.headers, 'retry-after')));
			if (res.status === 404) return null;
			if (res.status !== 200) throw new BlockedLinkError(`${where} (answered ${res.status})`);
			return res.arrayBuffer;
		}
		if (LIBRARY_FILE.test(url.pathname)) {
			const keys = [...url.searchParams.keys()];
			if (keys.length !== 1 || keys[0] !== 'file_id' || !isFileId(url.searchParams.get('file_id'))) throw new BlockedLinkError(`${where} (unexpected link)`);
			const res = await this.request(url.pathname + url.search, '*/*', true, true);
			if (!res) return null;
			if (!NAMED_FILE.test(header(res.headers, 'content-disposition'))) throw new BlockedLinkError(`${where} (not a file download)`);
			return res.arrayBuffer;
		}
		if (url.pathname !== ESTUARY) throw new BlockedLinkError(where);
		const res = await this.request(url.pathname + url.search, '*/*', true, true);
		return res ? res.arrayBuffer : null;
	}

	/** Browser-observed generated-file route, separate from file-ID downloads. */
	async sandboxBytes(chatId: string, messageId: string, path: string): Promise<ArrayBuffer | null> {
		if (!isChatId(chatId) || !isMessageId(messageId) || sandboxPath('sandbox:' + encodeURIComponent(path)) !== path) {
			throw new BlockedLinkError('invalid generated-file reference');
		}
		const url = new URL(`/backend-api/conversation/${chatId}/interpreter/download`, ORIGIN);
		url.search = new URLSearchParams({ message_id: messageId, sandbox_path: path, download_intent: 'true' }).toString();
		let res: Response;
		try {
			res = await this.sandboxFetch(url.href);
		} catch {
			recordError(this.source, { service: 'ChatGPT', method: 'GET', url: url.href, status: null, message: 'generated-file request failed' });
			throw new BlockedLinkError('generated-file request failed');
		}
		if (res.status !== 200 && res.status !== 404 && res.status !== 410 && !(res.status >= 300 && res.status < 400)) {
			await recordFetchAnswer(this.source, 'ChatGPT', 'GET', url.href, res, `generated-file download answered ${res.status}`, this.secrets);
		}
		if (res.status === 429) throw new GptRateLimitError(retryDeadline(res.headers.get('retry-after') ?? ''));
		if (res.status === 401) throw new StopError('ChatGPT login expired. Log in again in the plugin settings.');
		if (res.status === 404 || res.status === 410) return null;
		if (res.status >= 300 && res.status < 400) {
			const location = res.headers.get('location');
			if (!location) throw new BlockedLinkError('generated-file redirect had no usable location');
			return this.fileBytes(location);
		}
		const type = res.headers.get('content-type') ?? '';
		const attachment = /attachment/i.test(res.headers.get('content-disposition') ?? '');
		if (res.ok && !attachment && /application\/json/i.test(type)) {
			// Seen 2026-11-26: the route answers 200 with the same JSON as a file-ID download
			// ({ status: "success", download_url: …/backend-api/estuary/content?… }) instead of a
			// redirect. The bytes come from that link, under fileBytes' usual rules.
			const text = await res.text();
			const link = sandboxLink(text);
			if (!link && gone(text)) return null;
			if (!link) throw new BlockedLinkError('generated-file download returned JSON without a download link');
			return this.fileBytes(link);
		}
		if (!res.ok || (!attachment && /text\/html|application\/json/i.test(type))) {
			throw new BlockedLinkError(`generated-file download returned ${res.status} or a preview`);
		}
		return res.arrayBuffer();
	}

	/** The generated-file request itself, through the login window (redirects left to the caller). */
	protected async sandboxFetch(href: string): Promise<Response> {
		return this.transport.fetchInBrowser(href, { method: 'GET', headers: this.headers('*/*', true), redirect: 'manual' });
	}

	/**
	 * The chatgpt.com start page, fetched with the login window's storage: it sends that
	 * window's cookies itself and saves the ones chatgpt.com sends back (the renewed login).
	 */
	private async loginPage(): Promise<string> {
		const headers: Record<string, string> = { Accept: 'text/html', 'User-Agent': this.ua, 'OAI-Language': 'en-US' };
		if (this.deviceId) headers['OAI-Device-Id'] = this.deviceId;
		let res: Response;
		try {
			res = await this.transport.fetchInBrowser(ORIGIN + '/', { method: 'GET', headers, credentials: 'include', redirect: 'manual' }, 60_000);
		} catch (e) {
			if (e instanceof BrowserLinkUnavailable) throw e;
			const why = `Network error: ${this.redact(e instanceof Error ? e.message : String(e))}`;
			recordError(this.source, { service: 'ChatGPT', method: 'GET', url: `${ORIGIN}/ (login window)`, status: null, message: why, secrets: this.secrets });
			throw new StopError(why);
		}
		const s = res.status;
		if (s !== 200) await recordFetchAnswer(this.source, 'ChatGPT', 'GET', `${ORIGIN}/ (login window)`, res, `start page answered ${s}`, this.secrets);
		if (s === 401) throw new StopError('chatgpt.com answered 401 (not logged in). Log in to ChatGPT again in the plugin settings.');
		if (s === 403) throw new StopError('chatgpt.com answered 403 (forbidden). Login expired, or Cloudflare blocked the request – log in again.');
		if (s === 429) throw new GptRateLimitError(retryDeadline(res.headers.get('retry-after') ?? ''));
		if (s !== 200) throw new StopError(`chatgpt.com answered ${s} – unexpected, so the sync stopped.`);
		return res.text();
	}

	private headers(accept: string, auth: boolean): Record<string, string> {
		const headers: Record<string, string> = { Accept: accept, Cookie: this.cookie, 'User-Agent': this.ua, 'OAI-Language': 'en-US' };
		if (this.deviceId) headers['OAI-Device-Id'] = this.deviceId;
		if (auth) {
			if (!this.token) throw new StopError('No ChatGPT login key.');
			headers.Authorization = `Bearer ${this.token}`;
		}
		return headers;
	}

	/** Pause before a network retry (tests replace it). */
	protected pause(ms: number): Promise<void> {
		return new Promise((r) => window.setTimeout(r, ms));
	}

	/** The single request used by everything above. Stops on anything but 200 (and 404 if allowed). */
	private async request(path: string, accept: string, auth: boolean, notFoundOk: true): Promise<RequestUrlResponse | null>;
	private async request(path: string, accept: string, auth: boolean, notFoundOk: false, method?: 'GET' | 'POST'): Promise<RequestUrlResponse>;
	private async request(path: string, accept: string, auth: boolean, notFoundOk: boolean, method: 'GET' | 'POST' = 'GET'): Promise<RequestUrlResponse | null> {
		const url = new URL(path, ORIGIN);
		const allowed = method === 'POST' ? url.pathname === SUMMARY_STREAM : ALLOWED.some((re) => re.test(url.pathname));
		if (url.origin !== ORIGIN || !allowed) {
			throw new StopError('Blocked a request to a chatgpt.com address the plugin does not use.');
		}
		const headers = this.headers(accept, auth);
		let res;
		// A GET that fails below HTTP (seen: net::ERR_SSL_BAD_RECORD_MAC_ALERT, issue #48) is tried
		// again after a short pause; only when every try fails does the sync stop. The POST is
		// never sent twice.
		const waits = method === 'GET' ? NETWORK_RETRY_WAITS_MS : [];
		for (let attempt = 0; ; attempt++) {
			try {
				res = await this.transport.request({ url: url.toString(), method, headers, loginOnly: LOGIN_HEADERS });
				break;
			} catch (e) {
				// The Browser link went away (browser closed): the sync skips this account.
				if (e instanceof BrowserLinkUnavailable) throw e;
				const wait = waits[attempt];
				if (wait !== undefined) {
					await this.pause(wait);
					continue;
				}
				const tries = attempt + 1;
				const why = `Network error: ${this.redact(e instanceof Error ? e.message : String(e))}${tries > 1 ? ` (tried ${tries} times)` : ''}`;
				recordError(this.source, { service: 'ChatGPT', method, url: url.toString(), status: null, message: why, secrets: this.secrets });
				throw new StopError(why);
			}
		}
		const s = res.status;
		if (s !== 200 && !(s === 404 && notFoundOk)) recordAnswer(this.source, 'ChatGPT', method, url.toString(), res, `chatgpt.com answered ${s}`, this.secrets);
		if (s === 401) throw new StopError('chatgpt.com answered 401 (not logged in). Log in to ChatGPT again in the plugin settings.');
		// One file refused with a JSON 403 ({"detail":"Forbidden"}, issue #48) while the chat itself
		// loaded: skip only that file (retried later). A Cloudflare page (HTML) or any other 403 still stops.
		if (s === 403 && FILE_INFO.test(url.pathname) && header(res.headers, 'content-type').includes('application/json')) {
			throw new BlockedLinkError('chatgpt.com refused this file (403), will retry');
		}
		if (s === 403) throw new StopError('chatgpt.com answered 403 (forbidden). Login expired, or Cloudflare blocked the request – log in again.');
		if (s === 429) throw new GptRateLimitError(retryDeadline(header(res.headers, 'retry-after')));
		if (s === 404 && notFoundOk) return null;
		// One Library file it cannot serve (seen: 415 "Could not resolve file URL"): skip only that file, retried later.
		if (s !== 200 && LIBRARY_FILE.test(url.pathname)) throw new BlockedLinkError(`chatgpt.com library file answered ${s}, will retry`);
		// The same for a file's own download (seen 2026-11-27: 415 for one generated .js file), which
		// used to stop the whole sync.
		if (s !== 200 && url.pathname === ESTUARY) throw new BlockedLinkError(`chatgpt.com file download answered ${s}, will retry`);
		if (s !== 200) {
			let why = '';
			try {
				why = maskSecrets(this.redact(res.text)).replace(/\s+/g, ' ').slice(0, 300);
			} catch {
				why = '';
			}
			throw new StopError(`chatgpt.com answered ${s} – unexpected, so the sync stopped.${why ? ` Its explanation: ${why}` : ''}`);
		}
		return res;
	}
}
