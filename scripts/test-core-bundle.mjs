// The browser-safe core (src/core/index.ts) built for the browser, with no Obsidian alias:
//   1. it builds, and the output names no obsidian, electron or node: module;
//   2. it exposes everything the standalone extension needs;
//   3. it reads a chat through a fake transport and renders the note.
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
		globalThis.window = globalThis;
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
	}
} catch (e) {
	expect('core: loads and reads a chat', false, e instanceof Error ? e.stack ?? e.message : String(e));
} finally {
	rmSync(dir, { recursive: true, force: true });
}

console.log(failures ? `${failures} core bundle check(s) FAILED.` : 'All core bundle checks passed.');
process.exit(failures ? 1 : 0);
