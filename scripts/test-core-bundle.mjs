// The browser-safe core (src/core/index.ts) built for the browser, with no Obsidian alias:
//   1. it builds, and the output names no obsidian, electron or node: module;
//   2. it exposes everything the standalone extension needs;
//   3. it reads a chat through a fake transport and renders the note, and reads whole chats
//      (readClaudeChat, readGptChat with its older pages) through fake transports;
//   4. with no `window` at all (as in an extension's service worker): a failed request is tried
//      again, the error log saves through a LogStore, and the browser's failures map to the
//      shared errors (toError).
// Run: npm run test:core-bundle

import esbuild from 'esbuild';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

let failures = 0;
function expect(label, ok, detail = '') {
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
	if (!ok) failures++;
}

const NAMES = [
	'ClaudeApi', 'StopError', 'RateLimitError', 'GptApi', 'GptRateLimitError', 'activeBranch', 'renderTranscript',
	'renderGptTranscript', 'chatFiles', 'safeTitle', 'safeFileName', 'BrowserLinkUnavailable', 'setPlainRequester', 'InBrowserTransport',
	'BrowserLinkError', 'toError', 'initErrorLog', 'flushErrorLog', 'readClaudeChat', 'readGptChat',
];

let code = '';
try {
	const result = await esbuild.build({
		entryPoints: ['src/core/index.ts'], bundle: true, platform: 'browser', format: 'esm', write: false, logLevel: 'silent', charset: 'utf8',
	});
	code = result.outputFiles[0].text;
	expect('core: builds for the browser', true);
} catch (e) {
	const errors = e && e.errors ? e.errors.map((x) => `${x.text} ${x.location ? `${x.location.file}:${x.location.line}` : ''}`).join('; ') : String(e);
	expect('core: builds for the browser', false, errors);
}
for (const bad of ['"obsidian"', '"electron"', '"node:']) expect(`core: output has no ${bad}`, !code.includes(bad));

const dir = mkdtempSync(join(tmpdir(), 'core-bundle-'));
try {
	if (code) {
		// No window stub: the core must run where there is none (a service worker). A service
		// worker's global scope is `self`; Node has no `self`, so it gets one here, as in a worker.
		expect('setup: no window is defined', typeof globalThis.window === 'undefined');
		globalThis.self ??= globalThis;
		const file = join(dir, 'core.mjs');
		writeFileSync(file, code);
		const core = await import(pathToFileURL(file).href);
		for (const n of NAMES) expect(`core: exports ${n}`, n in core);

		const ORG = '11111111-1111-4111-8111-111111111111';
		const UUID = '22222222-2222-4222-8222-222222222222';
		const chat = {
			uuid: UUID, name: 'Core bundle chat', created_at: '2026-11-30T10:00:00Z', updated_at: '2026-11-30T10:05:00Z',
			current_leaf_message_uuid: 'm2',
			chat_messages: [
				{ uuid: 'm1', parent_message_uuid: '00000000-0000-4000-8000-000000000000', sender: 'human', index: 0, created_at: '2026-11-30T10:00:00Z', updated_at: '2026-11-30T10:00:00Z', text: 'What is the capital of France?', content: [{ type: 'text', text: 'What is the capital of France?' }], files: [], attachments: [] },
				{ uuid: 'm2', parent_message_uuid: 'm1', sender: 'assistant', index: 1, created_at: '2026-11-30T10:01:00Z', updated_at: '2026-11-30T10:01:00Z', text: 'Paris is the capital.', content: [{ type: 'text', text: 'Paris is the capital.' }], files: [], attachments: [] },
			],
		};
		const list = [{ uuid: UUID, name: chat.name, created_at: chat.created_at, updated_at: chat.updated_at }];
		const asked = [];
		const transport = {
			request: async (req) => {
				asked.push(req.url);
				const json = req.url.includes('chat_conversations_v2') ? list : chat;
				const bytes = new TextEncoder().encode(JSON.stringify(json));
				return { status: 200, headers: { 'content-type': 'application/json' }, arrayBuffer: bytes.buffer, text: JSON.stringify(json), json };
			},
		};
		const api = new core.ClaudeApi(ORG, () => 'k', undefined, transport);
		const page = await api.get(api.listPath(0));
		expect('behaviour: the chat list comes through the fake transport', Array.isArray(page.json) && page.json[0].uuid === UUID && asked.length === 1);
		const got = await api.get(api.chatPath(UUID));
		const note = core.renderTranscript(got.json, { jsonFileName: 'chat.json' });
		// The note does not repeat the title (the file name carries it); it carries the chat's ID and link.
		expect('behaviour: the chat list names the chat, the note links it', page.json[0].name === 'Core bundle chat' && note.includes(`url: https://claude.ai/chat/${UUID}`));
		expect('behaviour: the note has both messages', note.includes('What is the capital of France?') && note.includes('Paris is the capital.'));
		expect('behaviour: the second request asks for that chat', typeof asked[1] === 'string' && asked[1].includes(`/chat_conversations/${UUID}`), asked[1]);

		// The whole-chat readers, for any host: a Claude chat read and checked in one call.
		const whole = await core.readClaudeChat(api, UUID);
		expect('readClaudeChat returns the checked chat', whole.chat.uuid === UUID && whole.chat.chat_messages.length === 2
			&& new TextDecoder().decode(whole.bytes) === JSON.stringify(chat) && asked.length === 3 && asked[2].includes(`/chat_conversations/${UUID}`));

		// A long ChatGPT chat: the newest turns first, then two older parts (made up, not a real chat).
		const GPT_ID = '33333333-3333-4333-8333-333333333333';
		const msg = (id, role, text) => ({ id, author: { role }, content: { content_type: 'text', parts: [text] }, create_time: 1_780_000_000 });
		const first = {
			conversation_id: GPT_ID, title: 'Long made-up chat', create_time: 1_780_000_000, update_time: 1_780_000_600,
			messages: [msg('msg-00005', 'user', 'five'), msg('msg-00006', 'assistant', 'six')],
			page_info: { has_previous_page: true, start_cursor: 'msg-00005' },
		};
		const older1 = { messages: [msg('msg-00003', 'user', 'three'), msg('msg-00004', 'assistant', 'four')], page_info: { has_previous_page: true, start_cursor: 'msg-00003' } };
		const older2 = { messages: [msg('msg-00001', 'user', 'one'), msg('msg-00002', 'assistant', 'two')], page_info: { has_previous_page: false } };
		const KEY = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEyMyJ9.c2lnbmF0dXJlLXZhbHVlLTEyMw';
		const gptAsked = [];
		const reply = (type, text, json) => ({ status: 200, headers: { 'content-type': type }, arrayBuffer: new TextEncoder().encode(text).buffer, text, json });
		const gptTransport = {
			kind: 'fake',
			canFetchInBrowser: () => false,
			siteValue: async () => null,
			request: async (req) => {
				gptAsked.push(req.url);
				const u = new URL(req.url);
				if (u.pathname === '/') return reply('text/html', `<script>window.__x={"accessToken":"${KEY}"}</script>`, null);
				const json = u.searchParams.get('before') === 'msg-00005' ? older1 : u.searchParams.get('before') === 'msg-00003' ? older2 : first;
				return reply('application/json', JSON.stringify(json), json);
			},
		};
		const gpt = await core.GptApi.connectWith({ provider: 'chatgpt', id: 'g1' }, gptTransport, 'dev-1', 'Test/1');
		gptAsked.length = 0;
		const long = await core.readGptChat(gpt, GPT_ID, 5);
		const texts = long === 'too-long' ? [] : long.chat.messages.map((m) => m.content.parts[0]);
		expect('readGptChat joins two older pages in order', long !== 'too-long' && texts.join(',') === 'one,two,three,four,five,six' && long.bytes.length === 3
			&& gptAsked.length === 3 && gptAsked[1].includes('before=msg-00005') && gptAsked[2].includes('before=msg-00003'), `${texts.join(',')} asked=${gptAsked.length}`);
		gptAsked.length = 0;
		const cut = await core.readGptChat(gpt, GPT_ID, 1);
		expect("readGptChat stops at maxOlder with 'too-long'", cut === 'too-long' && gptAsked.length === 2, `got ${typeof cut === 'string' ? cut : 'a chat'}, asked=${gptAsked.length}`);

		// A request that gets no answer once is tried again (net-retry's pause, about 2 s), without window.
		let tries = 0;
		const flaky = {
			request: async (req) => {
				tries++;
				if (tries === 1) throw new Error('connection reset');
				return transport.request(req);
			},
		};
		const retried = await new core.ClaudeApi(ORG, () => 'k', undefined, flaky).get(api.chatPath(UUID));
		expect('no window: a failed request is tried again and then succeeds', tries === 2 && retried.json.uuid === UUID, `tries=${tries}`);

		// The error log saves through a LogStore by its own timer, without window.
		const files = new Map();
		const store = {
			exists: async (p) => files.has(p),
			read: async (p) => files.get(p),
			write: async (p, d) => { files.set(p, d); },
		};
		await core.initErrorLog(store, 'plugin-dir', 'core bundle test');
		const refusing = { request: async () => ({ status: 500, headers: { 'content-type': 'text/plain' }, arrayBuffer: new TextEncoder().encode('server trouble').buffer, text: 'server trouble', json: null }) };
		let stopped = false;
		try {
			await new core.ClaudeApi(ORG, () => 'k', { provider: 'claude', accountId: 'a1' }, refusing).get(api.chatPath(UUID));
		} catch (e) {
			stopped = e instanceof core.StopError;
		}
		await new Promise((r) => setTimeout(r, 800)); // longer than the log's save delay (500 ms)
		const saved = files.get('plugin-dir/error-log.json') ?? '';
		expect('no window: a 500 stops the read', stopped);
		expect('no window: the error log saved itself through the LogStore', saved.includes('claude.ai answered 500') && saved.includes('server trouble'), saved.slice(0, 200));

		// The browser's failures, as the extension reports them, become the shared errors.
		const notLoggedIn = core.toError('not-logged-in', 'whatever');
		expect('toError: not-logged-in is BrowserLinkUnavailable (not-logged-in)', notLoggedIn instanceof core.BrowserLinkUnavailable && notLoggedIn.reason === 'not-logged-in');
		const late = core.toError('timeout', '');
		const noTab = core.toError('no-tab', '');
		expect('toError: timeout and no-tab are BrowserLinkUnavailable (tab-failed)', late instanceof core.BrowserLinkUnavailable && late.reason === 'tab-failed' && noTab instanceof core.BrowserLinkUnavailable && noTab.reason === 'tab-failed');
		const refused = core.toError('not-allowed', '');
		const failed = core.toError('failed', 'Failed to fetch https://claude.ai/x?y=1');
		expect('toError: not-allowed and failed are BrowserLinkError', refused instanceof core.BrowserLinkError && failed instanceof core.BrowserLinkError
			&& failed.message === 'The browser could not do this request (failed: Failed to fetch (address)).', failed.message);
		const linked = new core.InBrowserTransport(async () => { throw core.toError('not-logged-in', ''); });
		let skipped;
		try {
			await linked.openPage('https://claude.ai/new', 'claude', 1000);
		} catch (e) {
			skipped = e;
		}
		expect('toError: through InBrowserTransport a not-logged-in page names the site', skipped instanceof core.BrowserLinkUnavailable && skipped.reason === 'not-logged-in' && skipped.message.includes('claude.ai'), skipped?.message);
	}
} catch (e) {
	expect('core: loads and reads a chat', false, e instanceof Error ? e.stack ?? e.message : String(e));
} finally {
	rmSync(dir, { recursive: true, force: true });
}

console.log(failures ? `${failures} core bundle check(s) FAILED.` : 'All core bundle checks passed.');
process.exit(failures ? 1 : 0);
