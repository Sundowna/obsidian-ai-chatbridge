import assert from 'node:assert/strict';
import { Notice, Platform, TFile, TFolder, testHooks } from 'obsidian';
import { listFiles, metadataOver } from './fake-vault';
import { BlockedLinkError, ChatDeletedError, GptApi, NETWORK_RETRY_WAITS_MS, sandboxLink } from '../src/chatgpt/api';
import { runGptSync } from '../src/chatgpt/sync';
import { GptRateLimitError, retryDeadline } from '../src/chatgpt/recovery';
import { sandboxKey } from '../src/chatgpt/files';
import { checkGptChat, checkGptOlderPage } from '../src/chatgpt/schema';
import { DEFAULT_SETTINGS, DEFAULT_GPT } from '../src/settings';
import AIChatBridge, { formatClock } from '../src/main';
import { normalizeSettings } from '../src/migrate';
import { forgetLogin } from '../src/login-check';
import { RateLimitError, StopError } from '../src/api';
import { LumoApi } from '../src/lumo/api';
import { gptChatFiles } from '../src/chatgpt/files';
import { NOT_SAVED_YET, renderGptTranscript } from '../src/chatgpt/transcript';
import { DESKTOP_ALL } from '../src/last-run';
import { planArchiveLinks, rebaseArchiveLinks } from '../src/archive-links';
import { hasArchiveToRestore, restoreSavedChats, separateSavedChats } from '../src/archive-local';
import { noteHash } from '../src/versions';
import { ARRIVING_FILES, MAX_WAIT_MS, QUIET_MS } from '../src/computers/arrivals';
import { appendLog, setLogComputer } from '../src/log';
import { emptyArchiveReport, moveArchivedChats } from '../src/archive-move';
import { planChatFolderMove } from '../src/chat-folder-move';

const id = '12345678-1234-1234-1234-123456789abc';
const date = '2026-11-06T09:00:00Z';
const message = (messageId: string, text: string) => ({
	id: messageId, author: { role: 'assistant' },
	content: { content_type: 'text', parts: [text] },
});
const marker = '\uE200cite\uE202test\uE201';
const top = {
	conversation_id: id, title: 'Fixture', create_time: 1793955600, update_time: 1793955600, gizmo_id: null,
	messages: [{ ...message('message-new', '[PDF](sandbox:/mnt/data/demo%20(1).pdf) ' + marker), metadata: {
		content_references: [{ matched_text: marker, items: [{ url: 'https://example.org/reference' }] }],
	} }],
	page_info: { has_previous_page: true, start_cursor: 'message-new' },
};
const older = { messages: [message('message-old', 'Older text')], page_info: { has_previous_page: false } };
const encoder = new TextEncoder();
const bytes = (text: string) => encoder.encode(text).buffer;
const raw = (json: unknown) => ({ json, bytes: bytes(JSON.stringify(json)) });

/** Issue #119: image galleries and the Sources list reach the note. */
function testShownContent() {
	const group = '\uE200image_group\uE202{"query":["cats"]}\uE201';
	const fetched = '【{"image_fetch": "a dog"}】';
	const chat = { ...top, messages: [{ ...message('m1', `Look:\n\n${group}\n\n:::contextList\nDog\n${fetched}\n:::\n\nEnd`), metadata: { content_references: [
		{ type: 'image_group', matched_text: group, alt: '![x](https://img.example/wrong.jpg)', images: [{ image_result: { url: 'https://page.example/cat', content_url: 'https://img.example/cat.jpg', title: 'Cat [1]' } }, { image_result: { url: 'https://p.example', content_url: 'javascript:1', title: 'bad' } }] },
		{ type: 'image_v2', matched_text: fetched, images: [{ url: 'https://page.example/dog', content_url: 'https://img.example/dog.jpg', title: 'Dog' }] },
		{ type: 'sources_footnote', matched_text: ' ', sources: [{ title: 'Paper', url: 'https://src.example/1', attribution: 'Src' }, { title: 'Paper again', url: 'https://src.example/1' }] },
	] } }] };
	const md = renderGptTranscript(chat as never, { jsonFileName: 'x.json' });
	assert.ok(md.includes('[![Cat 1|240](<https://img.example/cat.jpg>)](<https://page.example/cat>)'), md);
	assert.ok(md.includes('[![Dog|240](<https://img.example/dog.jpg>)](<https://page.example/dog>)'), md);
	assert.ok(md.includes('> [!info]- Sources (1)\n> - [Paper](<https://src.example/1>) · Src'), md);
	assert.ok(!md.includes('javascript') && !md.includes('wrong.jpg') && !md.includes('[Source'), md);
	// A layout answer with a card, state, pictures, a place and a map (seen 2026-12-02).
	const layoutText = 'Intro words Euler \\(e^{i}\\) and `\\(code\\)`\n\n<svg viewBox="0 0 9 9">\n{#each [10] as x,i}<text x={x+10}>{["B","C"][i]}</text>{/each}\n</svg>\n\n{@body const [v,setV] = DIL.useState(5)}\n<card gap={3}>\n  <text>Selected {v}, squared {v*v}</text>\n</card>\n\n<AsyncImage ref="turn1image0" aspectRatio="1:1"/>\n\n<MapWidgetV2 points={[{"ref":"turn1business0"}]}/>\n\n<row><box>**<Entity ref="turn1business0" value={turn1business0.name}/>**<caption>{turn1business0.address}</caption></box></row>\n\n![Code picture](sandbox:/mnt/data/pic.png)';
	const layoutChat = { ...top, messages: [{ ...message('m2', layoutText), metadata: {
		model_dil_v2: { fallbackMarkdown: 'Intro words Selected squared', appData: { opGenui: { componentResults: { c1: { state: { images: [{ url: 'https://page.example/x', content_url: 'https://img.example/x.jpg', title: 'Big cat' }] } } } } } },
		genui_components: [{ type: 'async_image', component_resolution_id: 'c1', entities: [{ ref: 'turn1image0' }] }, { type: 'map_widget_v2', entities: [{ ref: 'turn1business0' }] }],
		content_references: [{ type: 'client_defined_widget', category: 'map', data: { points: [{ name: 'Old church', latitude: -22.5, longitude: 17.1, address: 'Main road 1' }] } }],
	} }] };
	const pic = sandboxKey(id, 'm2', '/mnt/data/pic.png');
	const lmd = renderGptTranscript(layoutChat as never, { jsonFileName: 'x.json', filePaths: new Map([[pic, 'A/pic.png']]) });
	assert.ok(lmd.includes('Selected 5, squared 25'), lmd);
	assert.ok(lmd.includes('<text x="20">B</text>'), lmd);
	assert.ok(lmd.includes('Euler $e^{i}$ and `\\(code\\)`'), lmd);
	assert.ok(lmd.includes('<a href="https://page.example/x"><img src="https://img.example/x.jpg" alt="Big cat"'), lmd);
	assert.ok(lmd.includes('<a href="https://www.openstreetmap.org/?mlat=-22.5&amp;mlon=17.1#map=16/-22.5/17.1">Old church</a>') && lmd.includes('Main road 1'), lmd);
	assert.ok(lmd.includes('![[A/pic.png]]'), lmd);
	console.log('ChatGPT shown content passed: galleries and sources.');
}

async function testAutomaticResume() {
	const originalWindow = globalThis.window;
	const realNow = Date.now;
	const connect = GptApi.connect;
	let now = realNow();
	let calls = 0;
	let outcome: 'limit' | 'success' | 'login-error' = 'limit';
	let serial = 0;
	let status = '';
	const timers = new Map<number, { due: number; callback: () => void }>();
	const h = harness();
	let persisted = structuredClone(h.settings);
	persisted.chatgpt[0]!.web.chatProgress = { inventoryKey: 'account:retry-test', scope: '[true,[],"",[]]', saved: 285, total: 926 };
	persisted.chatgpt[0]!.desktop.enabled = true; // Codex local turned on (new vaults start with it off)
	const commands = new Map<string, { checkCallback?: (checking: boolean) => boolean }>();
	const flush = async (done: () => boolean) => {
		for (let n = 0; n < 100; n++) {
			if (done()) return;
			await new Promise((resolve) => setTimeout(resolve, 0));
		}
		throw new Error('Timed out waiting for automatic retry');
	};
	const load = async () => {
		const p = Object.assign(new AIChatBridge(), {
			app: { ...h.plugin.app, workspace: { onLayoutReady: (fn: () => void) => fn(), on: () => ({}) },
				// Device storage (role, device name): nothing saved, so this is a computer that syncs itself.
				loadLocalStorage: () => null, saveLocalStorage: () => {},
				vault: { ...h.plugin.app.vault, on: () => ({}) } },
			loadData: async () => structuredClone(persisted),
			saveData: async (settings: typeof persisted) => { persisted = structuredClone(settings); },
			addStatusBarItem: () => ({ setText: (text: string) => { status = text; }, toggleClass: () => {}, setAttr: () => {}, removeAttribute: () => {} }),
			addRibbonIcon: () => ({ addClass: () => {}, toggleClass: () => {}, setAttr: () => {} }),
			registerDomEvent: () => {},
			addCommand: (command: { id: string; checkCallback?: (checking: boolean) => boolean }) => commands.set(command.id, command),
			addSettingTab: () => {},
			registerInterval: () => 0,
			registerEvent: () => {},
			registerMarkdownPostProcessor: () => {},
			registerEditorExtension: () => {},
		});
		await p.onload();
		return p;
	};
	Date.now = () => now;
	Object.assign(globalThis, { window: {
		setTimeout: (callback: () => void, delay: number) => {
			if (delay === h.settings.delaySeconds * 1000) return setTimeout(callback, 0);
			timers.set(++serial, { due: now + delay, callback });
			return serial;
		},
		clearTimeout: (id: number) => { timers.delete(id); },
		setInterval: () => 999,
		clearInterval: () => {},
	}, document: { visibilityState: 'visible' } });
	GptApi.connect = async () => {
		calls++;
		if (outcome === 'limit') throw new GptRateLimitError(now + 1000);
		if (outcome === 'login-error') throw new StopError('Login required');
		return {
			inventoryKey: 'account:retry-test',
			listPath: () => 'list',
			projectPagePath: () => 'projects',
			get: async (path: string) => raw(path === 'list' ? { items: [], offset: 0, total: 0 } : { items: [] }),
		} as unknown as GptApi;
	};
	const fire = (due: number) => {
		const [entry] = timers.entries();
		assert(entry);
		assert(entry[1].due <= due);
		now = due;
		timers.delete(entry[0]);
		entry[1].callback();
	};
	try {
		let p = await load();
		// Audit 2026-12-04 (#135): the command "Save a Gemini chat by its link" is registered under its stable ID.
		assert(commands.has('save-gemini-chat-by-link'), 'command save-gemini-chat-by-link is registered');
		await p.syncGpt('auto');
		assert.equal(calls, 1);
		assert.equal(persisted.chatgpt[0]!.web.cooldownUntil, now + 30_000);
		assert.equal(persisted.chatgpt[0]!.web.resumeAfter429?.consecutive, 1);
		assert.equal(status, 'ChatGPT: 285 of 926 chats saved · retry in 00:30');
		p.onunload();
		assert.equal(timers.size, 0);
		assert.equal(status, '');
		p = await load();
		assert.equal(calls, 1);
		const due = persisted.chatgpt[0]!.web.cooldownUntil!;
		fire(now + 1000);
		assert.equal(status, 'ChatGPT: 285 of 926 chats saved · retry in 00:29');
		assert.equal(calls, 1);
		fire(due);
		await flush(() => timers.size === 1 && persisted.chatgpt[0]!.web.resumeAfter429?.consecutive === 2);
		assert.equal(calls, 2);
		assert.equal(persisted.chatgpt[0]!.web.cooldownUntil, due + 60_000);
		assert.equal(status, 'ChatGPT: 285 of 926 chats saved · retry in 01:00');
		outcome = 'success';
		fire(persisted.chatgpt[0]!.web.cooldownUntil!);
		await flush(() => calls === 3 && !persisted.chatgpt[0]!.web.resumeAfter429 && status === '');
		assert.equal(timers.size, 0);
		// Idle after a finished sync: the status bar is cleared.
		assert.equal(status, '');

		outcome = 'limit';
		await p.syncGpt('auto');
		assert.equal(timers.size, 1);
		assert(commands.get('cancel-chatgpt-retry')?.checkCallback?.(false));
		await flush(() => persisted.chatgpt[0]!.web.resumeAfter429 === null);
		assert.equal(timers.size, 0);
		assert(persisted.chatgpt[0]!.web.cooldownUntil! > now);
		p.onunload();
		p = await load();
		assert.equal(timers.size, 0);

		// A pre-upgrade cooldown can be adopted, then a login error disarms it.
		delete persisted.chatgpt[0]!.web.resumeAfter429;
		p.onunload();
		p = await load();
		assert.equal(timers.size, 1);
		outcome = 'login-error';
		fire(persisted.chatgpt[0]!.web.cooldownUntil!);
		await flush(() => !persisted.chatgpt[0]!.web.resumeAfter429);
		assert.equal(timers.size, 0);

		// Automatic sync on and idle: the status bar says so, and names the source an error paused.
		p.settings.intervalMinutes = 30;
		p.restartTimer();
		assert.equal(status, `AI ChatBridge: next sync ${formatClock(now + 30 * 60_000)} · waiting for you: ChatGPT`, 'paused after the login error');

		// Sync all: ChatGPT's expired login must not keep the desktop apps (Claude Code) from syncing.
		// (No computer here, so the desktop run itself reports an error; what counts is that it ran.)
		p.canSyncWeb = async (provider) => provider === 'chatgpt';
		p.settings.claude[0]!.desktop.enabled = true;
		// A sync by hand shows a progress notice; give it stand-in elements.
		const el: Record<string, unknown> = { style: {}, parentElement: null, setText: () => {}, toggleClass: () => {}, addEventListener: () => {} };
		el.createDiv = el.createEl = () => el;
		const realHide = (Notice.prototype as { hide?: () => void }).hide;
		Object.assign(Notice.prototype, { hide: () => {} });
		Object.assign(globalThis, { createFragment: (fn: (f: unknown) => void) => (fn(el), el) });
		const before = calls;
		now += 1000;
		await p.syncAll('manual');
		assert.equal(calls, before + 1, 'Sync all tried ChatGPT');
		assert.equal(p.settings.lastRuns['web:chatgpt:default']?.outcome, 'error');
		assert.equal(p.settings.lastRuns[DESKTOP_ALL]?.at, now, 'the desktop apps still ran after ChatGPT failed');
		// The automatic Sync all leaves out only what stopped with an error, and still runs the rest.
		const desktopBefore = p.settings.lastRuns[DESKTOP_ALL]!.at;
		outcome = 'success';
		now += 1000;
		p.settings.lastRuns[DESKTOP_ALL]!.at = 0;
		await p.syncAll('auto');
		assert.equal(calls, before + 1, 'the paused ChatGPT is skipped by the automatic sync');
		assert.equal(p.settings.lastRuns[DESKTOP_ALL]?.at, 0, 'the desktop apps failed too, so they are paused as well');
		p.settings.lastRuns[DESKTOP_ALL]!.at = desktopBefore;
		// A sync by hand that works clears the pause for that source.
		// The ChatGPT button syncs everything from ChatGPT: its chats, then Codex on this computer.
		now += 1000;
		await p.syncGpt('manual');
		assert.equal(calls, before + 2);
		assert.equal(p.settings.lastRuns['desktop:chatgpt:*']?.at, now, 'the ChatGPT button ran Codex too');
		assert.equal(p.settings.lastRuns['desktop:claude:*'], undefined, 'and not Claude Code');
		p.restartTimer();
		assert.equal(status, `AI ChatBridge: next sync ${formatClock(now + 30 * 60_000)} · waiting for you: Desktop apps, Codex`, 'ChatGPT no longer waits');
		// The Claude button: claude.ai, then Claude Code, even though claude.ai fails here (no network in tests).
		now += 1000;
		await p.sync('manual');
		assert.equal(p.settings.lastRuns['desktop:claude:*']?.at, now, 'the Claude button ran Claude Code too');
		assert.equal(p.settings.lastRuns['desktop:claude:*']?.label, 'Claude Code');
		Object.assign(Notice.prototype, { hide: realHide });
		delete (globalThis as { createFragment?: unknown }).createFragment;
		p.onunload();
		p = await load();
		p.settings.intervalMinutes = 30;
		p.restartTimer();
		assert.equal(status, `AI ChatBridge: next sync ${formatClock(now + 30 * 60_000)}`);
		p.settings.intervalMinutes = 0;
		p.restartTimer();
		assert.equal(status, '');
		p.onunload();
		console.log('Automatic 429 retry passed: visible countdown, persisted timer, restart, backoff, success, cancellation, login-error stop and next-sync time.');
	} finally {
		Date.now = realNow;
		GptApi.connect = connect;
		Object.assign(globalThis, { window: originalWindow });
	}
}

/** The same pause and automatic retry for another provider (Lumo here): countdown, backoff, success, and cancel for any provider. */
async function testOtherProviderRetry() {
	const originalWindow = globalThis.window;
	const realNow = Date.now;
	const connect = LumoApi.connect;
	let now = realNow();
	let calls = 0;
	let outcome: 'limit' | 'success' = 'limit';
	let serial = 0;
	let status = '';
	const timers = new Map<number, { due: number; callback: () => void }>();
	const h = harness();
	let persisted = structuredClone(h.settings);
	persisted.lumo[0]!.web.cooldownUntil = now + 5000;
	persisted.lumo[0]!.web.resumeAfter429 = { consecutive: 1 };
	const commands = new Map<string, { checkCallback?: (checking: boolean) => boolean }>();
	const flush = async (done: () => boolean) => {
		for (let n = 0; n < 200; n++) {
			if (done()) return;
			await new Promise((resolve) => setTimeout(resolve, 0));
		}
		throw new Error('Timed out waiting for the automatic retry of another provider');
	};
	const load = async () => {
		const p = Object.assign(new AIChatBridge(), {
			app: { ...h.plugin.app, workspace: { onLayoutReady: (fn: () => void) => fn(), on: () => ({}) },
				loadLocalStorage: () => null, saveLocalStorage: () => {},
				vault: { ...h.plugin.app.vault, on: () => ({}) } },
			loadData: async () => structuredClone(persisted),
			saveData: async (settings: typeof persisted) => { persisted = structuredClone(settings); },
			addStatusBarItem: () => ({ setText: (text: string) => { status = text; }, toggleClass: () => {}, setAttr: () => {}, removeAttribute: () => {} }),
			addRibbonIcon: () => ({ addClass: () => {}, toggleClass: () => {}, setAttr: () => {} }),
			registerDomEvent: () => {},
			addCommand: (command: { id: string; checkCallback?: (checking: boolean) => boolean }) => commands.set(command.id, command),
			addSettingTab: () => {},
			registerInterval: () => 0,
			registerEvent: () => {},
			registerMarkdownPostProcessor: () => {},
			registerEditorExtension: () => {},
		});
		await p.onload();
		return p;
	};
	Date.now = () => now;
	Object.assign(globalThis, { window: {
		setTimeout: (callback: () => void, delay: number) => {
			if (delay === h.settings.delaySeconds * 1000) return setTimeout(callback, 0);
			timers.set(++serial, { due: now + delay, callback });
			return serial;
		},
		clearTimeout: (id: number) => { timers.delete(id); },
		setInterval: () => 999,
		clearInterval: () => {},
	}, document: { visibilityState: 'visible' } });
	LumoApi.connect = async () => {
		calls++;
		if (outcome === 'limit') throw new RateLimitError('Lumo', now + 1000);
		return { userId: 'proton-user', masterKeys: [], spaces: async () => [], close: () => {} } as unknown as LumoApi;
	};
	const fire = (due: number) => {
		const [entry] = timers.entries();
		assert(entry);
		assert(entry[1].due <= due);
		now = due;
		timers.delete(entry[0]);
		entry[1].callback();
	};
	const lumo = () => persisted.lumo[0]!.web;
	try {
		const p = await load();
		assert.equal(status, 'Lumo retry in 00:05', 'a paused Lumo account counts down in the status bar after a restart');
		assert.equal(calls, 0, 'nothing is asked of Lumo while it is paused');
		const due = lumo().cooldownUntil!;
		fire(now + 1000);
		assert.equal(status, 'Lumo retry in 00:04');
		fire(due);
		await flush(() => timers.size === 1 && lumo().resumeAfter429?.consecutive === 2);
		assert.equal(calls, 1, 'the retry runs by itself when the pause ends');
		assert.equal(lumo().cooldownUntil, due + 60_000, 'a second 429 in a row waits longer');
		assert.equal(status, 'Lumo retry in 01:00');
		outcome = 'success';
		fire(lumo().cooldownUntil!);
		await flush(() => calls === 2 && !lumo().resumeAfter429 && lumo().cooldownUntil === undefined && status === '');
		assert.equal(timers.size, 0, 'a run that gets through ends the pause');

		// "Cancel pending chat sync retry" cancels whichever provider is waiting.
		p.settings.claude[0]!.web.cooldownUntil = now + 9000;
		p.settings.claude[0]!.web.resumeAfter429 = { consecutive: 1 };
		assert(commands.get('cancel-chatgpt-retry')?.checkCallback?.(true), 'offered while a Claude retry waits');
		assert(commands.get('cancel-chatgpt-retry')?.checkCallback?.(false));
		await flush(() => p.settings.claude[0]!.web.resumeAfter429 === null);
		assert(p.settings.claude[0]!.web.cooldownUntil! > now, 'the pause itself still applies');
		assert.equal(timers.size, 0);
		p.onunload();
		console.log('Other-provider 429 retry passed: Lumo counts down, retries by itself, backs off, clears on success; cancel works for any provider.');
	} finally {
		Date.now = realNow;
		LumoApi.connect = connect;
		Object.assign(globalThis, { window: originalWindow });
	}
}

/** A Map whose every write moves that path's modified time on, like a real disk. */
class StampedMap<V> extends Map<string, V> {
	clock = 0;
	times = new Map<string, number>();
	override set(key: string, value: V): this {
		this.times?.set(key, ++this.clock);
		return super.set(key, value);
	}
}

async function testArchiveSettingTiming() {
	const h = harness();
	const { settings } = h;
	const gpt = settings.chatgpt[0]!;
	const claude = settings.claude[0]!;
	const runs: { kind: string; forceFull?: boolean }[] = [];
	let saved = 0;
	const plugin = new AIChatBridge();
	const hooks = {
		settings,
		app: h.plugin.app,
		saveSettings: async () => { saved++; },
		guarded: async (_trigger: string, fn: () => Promise<unknown>) => { await fn(); },
		runOne: async ({ kind, forceFull }: typeof runs[number]) => { runs.push({ kind, forceFull }); },
	};
	Object.assign(plugin, hooks);
	Object.assign(globalThis, { createFragment: () => ({}) });
	gpt.web.separateArchived = true;
	await plugin.syncArchivedNow('chatgpt', gpt.id);
	assert.deepEqual(runs, [], 'inclusion is required even if the saved separation preference is on');
	gpt.web.includeArchived = true;
	gpt.web.cooldownUntil = Date.now() + 60_000;
	gpt.web.resumeAfter429 = { consecutive: 3, forceFull: false };
	const md = 'Chats/Unknown.md';
	const json = 'Chats/Unknown.json';
	gpt.web.index[id] = { md, json, synced: date, updated_at: date };
	await plugin.app.vault.create(json, JSON.stringify({ conversation_id: id, is_archived: false }));
	await plugin.syncArchivedNow('chatgpt', gpt.id);
	assert.deepEqual(runs, [], 'a known status needs no server check');
	assert.deepEqual(gpt.web.resumeAfter429, { consecutive: 3, forceFull: false });
	await plugin.app.vault.modify(plugin.app.vault.getAbstractFileByPath(json) as TFile, JSON.stringify({ conversation_id: id }));
	await plugin.syncArchivedNow('chatgpt', gpt.id);
	assert.deepEqual(runs, [], 'during cooldown no manual sync starts');
	assert.equal(saved, 1);
	assert.deepEqual(gpt.web.resumeAfter429, { consecutive: 3, forceFull: true });
	gpt.web.cooldownUntil = Date.now() - 1;
	await plugin.syncArchivedNow('chatgpt', gpt.id);
	assert.deepEqual(runs.pop(), { kind: 'chatgpt', forceFull: true });
	claude.web.includeArchived = claude.web.separateArchived = true;
	claude.web.index[id] = { md, json: 'Chats/Missing.json', synced: date, updated_at: date };
	await plugin.syncArchivedNow('claude', claude.id);
	assert.deepEqual(runs.pop(), { kind: 'claude', forceFull: true });
	assert.deepEqual(runs, []);
	console.log('Archive settings timing passed: inclusion guard, account sync, full check and cooldown retry.');
}

function harness() {
	const entries = new Map<string, TFile | TFolder>();
	const contents = new StampedMap<ArrayBuffer>();
	/** The plugin's own main.js: a new build moves its time on. */
	const manifest = { dir: '.obsidian/plugins/ai-chatbridge', version: 'test' };
	let buildTime = 1;
	/** Raw pages read by path: shows which chats the sync opened. */
	const reads: string[] = [];
	const settings = structuredClone({ ...DEFAULT_SETTINGS, logPath: 'Logs/sync.md' });
	// A deep copy: the defaults' index objects must not carry one test's chats into the next.
	settings.chatgpt[0]!.web = { ...structuredClone(DEFAULT_GPT), folder: 'Chats', includeArchived: true };
	let saved = structuredClone(settings);
	/** How often the index was written. */
	let saves = 0;
	let crashOnOlder = false;
	let crashAfterRename = false;
	const moved: [string, string][] = [];
	/** Paths whose content was replaced (the one-note rule), in order. */
	const rewritten: string[] = [];
	const read = (path: string) => new TextDecoder().decode(contents.get(path));
	const put = (path: string, content: ArrayBuffer) => {
		assert(!entries.has(path), 'original was overwritten');
		if (crashOnOlder && path.endsWith('(older 1).json')) {
			crashOnOlder = false;
			throw new Error('simulated interruption while saving an older page');
		}
		const f = Object.assign(new TFile(path, { size: content.byteLength, ctime: entries.size + 1, mtime: entries.size + 1 } as { size: number }), {
			name: path.split('/').at(-1),
		});
		entries.set(path, f);
		const parent = entries.get(path.slice(0, path.lastIndexOf('/')));
		if (parent instanceof TFolder) parent.children.push(f);
		contents.set(path, content);
		return f;
	};
	const vault = {
		getAbstractFileByPath: (path: string) => entries.get(path) ?? null,
		// The metadata cache has read nothing here (the archive tests use the fallback without it),
		// so the look-up by chat ID before a restore finds nothing and deleted chats are restored as before.
		getFiles: () => [],
		createFolder: async (path: string) => { entries.set(path, new TFolder(path)); },
		createBinary: async (path: string, content: ArrayBuffer) => put(path, content),
		create: async (path: string, text: string) => put(path, bytes(text)),
		process: async (file: TFile, fn: (value: string) => string) => { contents.set(file.path, bytes(fn(read(file.path)))); },
		read: async (file: TFile) => read(file.path),
		readBinary: async (file: TFile) => contents.get(file.path)!,
		modify: async (file: TFile, text: string) => { rewritten.push(file.path); contents.set(file.path, bytes(text)); },
		modifyBinary: async (file: TFile, content: ArrayBuffer) => { rewritten.push(file.path); contents.set(file.path, content); },
		adapter: {
			readBinary: async (path: string) => { reads.push(path); return contents.get(path)!; },
			read: async (path: string) => { reads.push(path); return read(path); },
			stat: async (path: string) => {
				if (path === `${manifest.dir}/main.js`) return { type: 'file', size: 1000, mtime: buildTime };
				if (!(entries.get(path) instanceof TFile) || !contents.has(path)) return null;
				return { type: 'file', size: contents.get(path)!.byteLength, mtime: contents.times.get(path)! };
			},
			exists: async (path: string) => entries.has(path),
			list: async (path: string) => {
				const children = [...entries.values()].filter((entry) => entry.path.startsWith(path + '/') && !entry.path.slice(path.length + 1).includes('/'));
				return { folders: children.filter((entry) => entry instanceof TFolder).map((entry) => entry.path), files: children.filter((entry) => entry instanceof TFile).map((entry) => entry.path) };
			},
			rmdir: async (path: string, recursive: boolean) => {
				assert.equal(recursive, false);
				assert(![...entries.keys()].some((entry) => entry.startsWith(path + '/')));
				assert(entries.get(path) instanceof TFolder);
				entries.delete(path);
			},
		},
	};
	const plugin = {
		manifest, settings, app: { vault, metadataCache: { getFileCache: () => undefined, getFirstLinkpathDest: () => null }, fileManager: {
			processFrontMatter: async () => {},
			trashFile: async (file: TFile) => { entries.delete(file.path); contents.delete(file.path); },
			renameFile: async (file: TFile, path: string) => {
				assert(!entries.has(path), 'a move would overwrite a file');
				const from = file.path;
				moved.push([from, path]);
				entries.set(path, file);
				contents.set(path, contents.get(from)!);
				entries.delete(from);
				contents.delete(from);
				file.path = path;
				if (crashAfterRename) {
					crashAfterRename = false;
					throw new Error('simulated interruption after moving a file');
				}
			},
		} },
		saveSettings: async () => { saves++; saved = structuredClone(settings); },
	} as unknown as AIChatBridge;
	return { settings, entries, contents, plugin, read, rewritten, reads, moved,
		newBuild: () => { buildTime++; },
		interrupt: () => { crashOnOlder = true; },
		interruptMove: () => { crashAfterRename = true; },
		restart: () => { Object.assign(settings.chatgpt[0]!.web, structuredClone(saved.chatgpt[0]!.web)); },
		saves: () => saves,
	};
}

async function testLocalArchiveToggle() {
	const h = harness();
	const { settings, plugin } = h;
	const account = settings.chatgpt[0]!;
	const { web } = account;
	const target = { kind: 'chatgpt', account } as const;
	const { vault } = plugin.app;
	const stages: string[] = [];
	const progress = (msg: string) => stages.push(msg);
	web.projectSubfolders = true;
	web.separateArchived = true;
	const activeFolders = ['Chats/Project', 'Chats/Unclassified', 'My own/Other chats'];
	const saved = activeFolders.map((folder, i) => {
		const key = `chat-${i}`;
		const md = `${folder}/Renamed ${i}.md`;
		const json = `80 Archive/raw/${folder}/Renamed ${i}.json`;
		web.index[key] = { md, json, synced: date, updated_at: date };
		return { key, md, json };
	});
	for (const { key, md, json } of saved) {
		await vault.create(md, 'A hand edit');
		await vault.create(json, JSON.stringify({ conversation_id: key, gizmo_id: null, is_archived: true }));
	}
	const unknownId = 'unknown';
	const unknownMd = 'Chats/Unclassified/Unknown.md';
	const unknownJson = '80 Archive/raw/Chats/Unclassified/Unknown.json';
	await vault.create(unknownMd, 'Unclassified');
	await vault.create(unknownJson, JSON.stringify({ conversation_id: 'different', gizmo_id: null, is_archived: true }));
	web.index[unknownId] = { md: unknownMd, json: unknownJson, synced: date, updated_at: date };
	const parked = await separateSavedChats(plugin, target, progress);
	assert.equal(parked.unresolved, 1, 'a JSON with the wrong chat ID is never used');
	assert.equal(parked.report.moved, 3);
	assert(stages.includes('moving archived chats 3 of 3'));
	assert.equal(web.index[unknownId]!.md, unknownMd);
	assert.match(web.index[saved[2]!.key]!.md, /^Chats\/Archived\/_External\/My own\/Other chats\//);

	web.separateArchived = false;
	await vault.create(saved[0]!.md, 'A collision');
	await vault.create('Chats/Archived/Keep.md', 'A private note');
	const partial = await restoreSavedChats(plugin, target, progress);
	assert.equal(partial.report.moved, 2);
	assert.equal(partial.report.skipped.length, 1);
	assert.deepEqual(partial.retained.sort(), ['80 Archive/raw/Chats/Archived', 'Chats/Archived']);
	assert(hasArchiveToRestore(target));
	assert.equal(h.read(saved[0]!.md), 'A collision');
	h.entries.delete(saved[0]!.md);
	h.contents.delete(saved[0]!.md);
	const recovered = await restoreSavedChats(plugin, target, progress);
	assert.equal(recovered.report.moved, 1);
	assert(stages.includes('returning archived chats 3 of 3'));
	assert.deepEqual(recovered.retained, ['Chats/Archived']);
	assert(!h.entries.has('80 Archive/raw/Chats/Archived'));
	assert.equal(h.read('Chats/Archived/Keep.md'), 'A private note');
	assert(!hasArchiveToRestore(target));
	for (const { key, md, json } of saved) {
		assert.equal(web.index[key]!.md, md);
		assert.equal(web.index[key]!.json, json);
		assert.equal(h.read(md), 'A hand edit');
		assert.equal(JSON.parse(h.read(json)).is_archived, true);
	}
	h.entries.delete('Chats/Archived/Keep.md');
	h.contents.delete('Chats/Archived/Keep.md');
	assert.equal((await restoreSavedChats(plugin, target, progress)).retained.length, 0);
	assert(!h.entries.has('Chats/Archived'));
	web.separateArchived = true;
	assert.equal((await separateSavedChats(plugin, target, progress)).report.moved, 3);
	console.log('Local archive toggle passed: JSON identity, project and custom paths, safe cleanup and retry.');
}

async function testArchiveRelativeLink() {
	const h = harness();
	const vault = h.plugin.app.vault;
	const from = 'Chats/First/Chat.md';
	const to = 'Chats/Archived/First/Chat.md';
	const target = await vault.create('Index files/Guide (1).md', 'Heading');
	const original = '[keep the label](<../../Index files/Guide (1).md#Heading> "keep the title")';
	const note = await vault.create(from, original);
	const index = { md: from, json: 'Chats/First/Chat.json', synced: date, updated_at: date };
	Object.assign(h.plugin.app, { metadataCache: {
		getFileCache: () => ({ links: [{ original, link: '../../Index files/Guide (1).md#Heading', position: { start: { offset: 0 }, end: { offset: original.length } } }] }),
		getFirstLinkpathDest: () => target,
	} });
	const plan = planArchiveLinks(h.plugin.app, index, note, to, new Map());
	await h.plugin.app.fileManager.renameFile(note, to);
	await rebaseArchiveLinks(h.plugin.app, index, note, plan);
	assert.equal(h.read(to), '[keep the label](<../../../Index%20files/Guide%20%281%29.md#Heading> "keep the title")');
}

async function testArchivedPlacement() {
	const h = harness();
	const account = h.settings.chatgpt[0]!;
	const web = account.web;
	web.downloadFiles = true;
	const projectA = 'g-p-0000000000000001';
	const projectB = 'g-p-0000000000000002';
	const other = '12345678-1234-1234-1234-123456789abd';
	const loose = '12345678-1234-1234-1234-123456789abe';
	const firstProject = '12345678-1234-1234-1234-123456789abf';
	const archivedFirst = new Set([other, loose, firstProject]);
	const projects = (key: string, name: string) => ({ gizmo: { gizmo: { id: key, display: { name } } } });
	const rows = [id, other, loose, firstProject].map((chatId, i) => ({
		id: chatId, title: chatId === firstProject ? 'Separate fixture' : 'Fixturé',
		create_time: date, update_time: date, gizmo_id: [projectA, projectB, null, projectA][i],
	}));
	let both = false;
	let incomplete = false;
	let limited = false;
	let requests = 0;
	let repeatAssets = 0;
	let showNew = false;
	const connect = GptApi.connect;
	GptApi.connect = async () => ({
		inventoryKey: 'account:archive-test',
		listPath: (offset: number, tpp: boolean, archived: boolean, pinned: boolean) => `list:${offset}:${tpp}:${archived}:${pinned}`,
		projectPagePath: () => 'projects', chatPath: (chatId: string) => `chat:${chatId}`, olderPath: () => 'older', redact: (v: string) => v,
		get: async (path: string) => {
			if (path === 'projects') return raw({ items: [projects(projectA, 'First'), projects(projectB, 'Second')] });
			if (path.startsWith('list:')) {
				const [, offset, tpp, archived, pinned] = path.split(':');
				if (limited && archived === 'true') throw new GptRateLimitError(Date.now() + 60_000);
				const items = tpp === 'true' || pinned === 'true' ? [] : rows.filter((row) =>
					(showNew || row.id === id) && (archivedFirst.has(row.id) === (archived === 'true') || (both && row.id === id)));
				return raw({ items: incomplete && archived === 'true' ? [] : items, offset: Number(offset), total: items.length });
			}
			requests++;
			if (path === 'older') return raw(older);
			const chatId = path.slice(5);
			return raw({ ...top, conversation_id: chatId, messages: chatId === id ? top.messages : [message('message-two', 'Another fixture')] });
		},
		sandboxBytes: async () => { repeatAssets++; return bytes('synthetic PDF'); },
	} as unknown as GptApi);
	try {
		web.recentFolderName = 'Unclassified';
		h.settings.maxChatsPerRun = 1;
		assert.equal((await runGptSync(h.plugin, account)).newCount, 1);
		const active = web.index[id]!.md;
		const activeRaw = web.index[id]!.json;
		const activeOlder = web.index[id]!.older![0]!;
		assert.match(active, /^Chats\/First\//);
		assert.equal(web.index[other], undefined);
		const ownVersion = activeRaw.replace('.json', ' (version fixture).json');
		await h.plugin.app.vault.createBinary(ownVersion, bytes('historic bytes'));
		web.index[id]!.versions = [{ at: date, files: [ownVersion] }];
		// Render the existing history before simulating a manual edit.
		h.settings.maxChatsPerRun = 0;
		await runGptSync(h.plugin, account);
		h.settings.maxChatsPerRun = 1;
		h.contents.set(active, bytes(h.read(active).replace('unread:', 'fixture_property: true\nunread:') + '\nManual text\n'));
		await h.plugin.app.vault.create('Chats/First/PROJECT.md', 'Unrelated');
		const asset = web.fileIndex[sandboxKey(id, 'message-new', '/mnt/data/demo (1).pdf')]!;
		const beforeRequests = requests;
		web.separateArchived = true;
		showNew = true;
		archivedFirst.add(id);
		const archiveFolder = 'Chats/Archived/First';
		const collision = `${archiveFolder}/${active.split('/').at(-1)!.toLowerCase().normalize('NFD')}`;
		await h.plugin.app.vault.createFolder('Chats/Archived');
		await h.plugin.app.vault.createFolder(archiveFolder);
		await h.plugin.app.vault.create(collision, 'unrelated collision');
		const previousMac = Platform.isMacOS;
		Object.assign(Platform, { isMacOS: true });
		// The stub has no root entry, so let file lookups at the root return an empty folder.
		Object.assign(h.plugin.app.vault, { getRoot: () => new TFolder('') });
		const first = await runGptSync(h.plugin, account).finally(() => Object.assign(Platform, { isMacOS: previousMac }));
		assert.equal(first.fullLists, 6);
		assert.equal(first.archive?.skipped.length, 1);
		assert.equal(h.moved.length, 0);
		assert.match(web.index[other]!.md, /^Chats\/Archived\/Second\//);
		assert.equal(h.read(collision), 'unrelated collision');
		h.entries.delete(collision);
		h.contents.delete(collision);
		const parent = h.entries.get(archiveFolder) as TFolder;
		parent.children = parent.children.filter((file) => file.path !== collision);
		h.interruptMove();
		assert.equal((await runGptSync(h.plugin, account)).archive?.failed.length, 1);
		assert(web.index[id]!.archiveMove);
		h.restart();
		const stages: string[] = [];
		const resumed = await runGptSync(h.plugin, account, (phase) => stages.push(phase));
		assert.equal(resumed.archive?.moved, 1, JSON.stringify(resumed));
		assert(stages.includes('moving archived chats 1 of 1'));
		const parked = web.index[id]!;
		assert.match(web.index[loose]!.md, /^Chats\/Archived\/Unclassified\//);
		assert.match(web.index[firstProject]!.md, /^Chats\/Archived\/First\//);
		assert.equal(parked.md, active.replace('/First/', '/Archived/First/'));
		assert.equal(parked.json, activeRaw.replace('/First/', '/Archived/First/'));
		assert.equal(parked.older?.[0], activeOlder.replace('/First/', '/Archived/First/'));
		assert.equal(h.read(parked.versions![0]!.files[0]!), 'historic bytes');
		assert.match(h.read(parked.md), /fixture_property: true[\s\S]*Manual text/);
		assert.equal(h.read('Chats/First/PROJECT.md'), 'Unrelated');
		assert(!h.entries.has(asset));
		assert.equal(h.read(asset.replace('/First/', '/Archived/First/')), 'synthetic PDF');
		assert(h.read(parked.md).includes(asset.replace('/First/', '/Archived/First/')));
		assert.equal(requests - beforeRequests, 6, 'body and older page only for the three new chats');
		assert.equal(repeatAssets, 1, 'moving the asset does not redownload it');
		const moveCount = h.moved.length;
		assert.equal((await runGptSync(h.plugin, account)).archive?.moved, 0);
		h.restart();
		assert.equal((await runGptSync(h.plugin, account)).archive?.moved, 0);
		assert.equal(h.moved.length, moveCount);
		archivedFirst.delete(id);
		both = true;
		assert.equal((await runGptSync(h.plugin, account)).archive?.skipped.length, 1);
		assert.equal(h.moved.length, moveCount);
		both = false;
		incomplete = true;
		assert.match((await runGptSync(h.plugin, account)).stopped ?? '', /reported total/);
		assert.equal(h.moved.length, moveCount);
		incomplete = false;
		limited = true;
		assert.match((await runGptSync(h.plugin, account)).stopped ?? '', /429/);
		assert.equal(h.moved.length, moveCount);
		limited = false;
		web.cooldownUntil = Date.now() - 1;
		web.includeArchived = false;
		assert.equal((await runGptSync(h.plugin, account)).archive, undefined);
		assert.equal(h.moved.length, moveCount);
		web.includeArchived = true;
		assert.equal((await runGptSync(h.plugin, account)).archive?.moved, 1);
		assert.equal(web.index[id]!.md, active);
		assert.equal(web.index[id]!.json, activeRaw);
		assert.equal(web.index[id]!.older?.[0], activeOlder);
		assert.equal(web.index[id]!.versions?.[0]?.files[0], ownVersion);
		assert.equal(h.read(asset), 'synthetic PDF');
		assert.match(h.read(active), /Manual text/);
		assert.match(h.read('Logs/sync.md'), /Archived chats: 1 moved, 0 skipped, 0 failed/);
		assert.equal(requests - beforeRequests, 6);
		console.log('ChatGPT archive placement, unchanged revisions, contradiction, collision, partial rename and restart passed.');
	} finally {
		GptApi.connect = connect;
	}
}

/** A voice chat saved by an older version has its one note brought up to date once; syncing again changes nothing. */
async function testVoiceReimport() {
	const voiceId = '87654321-4321-4321-4321-cba987654321';
	const pointer = { content_type: 'real_time_user_audio_video_asset_pointer', frames_asset_pointers: [], video_container_asset_pointer: null,
		audio_asset_pointer: { content_type: 'audio_asset_pointer', asset_pointer: 'sediment://file_00000000000000000000cccc', metadata: { transcription: null } } };
	const voiceChat = {
		conversation_id: voiceId, title: 'Voice', create_time: 1793955600, update_time: 1793955600, gizmo_id: null,
		messages: [
			{ id: 'u1', author: { role: 'user' }, create_time: 1793955600, content: { content_type: 'multimodal_text', parts: [pointer, { content_type: 'audio_transcription', text: 'Spoken user words', direction: 'in' }] } },
			{ id: 'a1', author: { role: 'assistant' }, create_time: 1793955610, content: { content_type: 'multimodal_text', parts: [{ content_type: 'audio_transcription', text: 'Spoken answer', direction: 'out' }] }, recipient: 'all', channel: 'final' },
		],
		page_info: { has_previous_page: false },
	};
	const h = harness();
	const connect = GptApi.connect;
	GptApi.connect = async () => ({
		inventoryKey: 'account:voice-test',
		listPath: (offset: number, tpp: boolean, archived: boolean, pinned = false) => 'list:' + [offset, tpp, archived].join(':') + (pinned ? ':pinned' : ''),
		projectPagePath: (cursor?: string) => 'projects:' + (cursor ?? ''),
		chatPath: () => 'chat',
		olderPath: () => 'older',
		redact: (value: string) => value,
		get: async (path: string) => {
			if (path === 'list:0:false:true') return raw({ items: [{ id: voiceId, title: 'Voice', create_time: date, update_time: date, gizmo_id: null }], offset: 0, total: 1 });
			if (path.startsWith('list:')) return raw({ items: [], offset: 0, total: 0 });
			if (path.startsWith('projects:')) return raw({ items: [] });
			if (path === 'chat') return raw(voiceChat);
			throw new Error('Unexpected request ' + path);
		},
	} as unknown as GptApi);
	try {
		const first = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.equal(first.newCount, 1, first.stopped);
		const entry = h.settings.chatgpt[0]!.web.index[voiceId]!;
		const note = h.read(entry.md);
		assert.equal(note.split('Spoken user words').length, 2, 'user words once');
		assert.equal(note.split('Spoken answer').length, 2, 'answer once');
		assert(!note.includes('see raw JSON'));

		// Simulate the note an older version wrote (placeholders) with its own hash.
		const oldNote = note.replace('Spoken user words', '*[real_time_user_audio_video_asset_pointer – see raw JSON]*');
		h.contents.set(entry.md, bytes(oldNote));
		entry.viewHash = 'old-renderer';
		delete entry.view;
		delete entry.noteHash; // older versions saved no fingerprint
		const files = h.entries.size;
		const second = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.equal(second.refreshedViews, 1);
		assert.equal(h.entries.size, files, 'the note is rewritten in place: no "(transcript …)" copy');
		assert.equal(entry.view, entry.md);
		assert(!!entry.noteHash, 'fingerprint saved from now on');
		const view = h.read(entry.md);
		assert.equal(view.split('Spoken user words').length, 2);
		assert.equal(view.split('Spoken answer').length, 2);

		const settled = h.entries.size;
		const third = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.equal(third.refreshedViews, 0);
		assert.equal(third.newCount + third.changedCount, 0);
		assert.equal(h.entries.size, settled, 'syncing again adds no files');
		assert.equal(h.read(entry.view!), view);
	} finally {
		GptApi.connect = connect;
	}
}

/** One chat in an odd shape is skipped, named and tried again next run; it never stops the sync alone. With the switch on, the shown reasoning is in the note. */
async function testOddChatAndReasoning() {
	const goodId = '11111111-2222-4333-8444-555555555555';
	const oddId = '66666666-7777-4888-8999-aaaaaaaaaaaa';
	const chatOf = (id: string, title: string) => ({
		conversation_id: id, title, create_time: 1793955600, update_time: 1793955600, gizmo_id: null,
		messages: [
			{ id: 'u1', author: { role: 'user' }, create_time: 1793955600, content: { content_type: 'text', parts: ['Why?'] } },
			{ id: 't1', author: { role: 'assistant' }, create_time: 1793955605, content: { content_type: 'thoughts', thoughts: [{ summary: 'Weighing it', content: 'First thought.\nSecond thought.' }] } },
			{ id: 'a1', author: { role: 'assistant' }, create_time: 1793955610, content: { content_type: 'text', parts: ['Because.'] } },
		],
		page_info: { has_previous_page: false },
	});
	let oddIsOdd = true;
	const h = harness();
	const connect = GptApi.connect;
	GptApi.connect = async () => ({
		inventoryKey: 'account:odd-test',
		listPath: (offset: number, tpp: boolean, archived: boolean, pinned = false) => 'list:' + [offset, tpp, archived].join(':') + (pinned ? ':pinned' : ''),
		projectPagePath: (cursor?: string) => 'projects:' + (cursor ?? ''),
		chatPath: (id: string) => 'chat:' + id,
		olderPath: () => 'older',
		redact: (value: string) => value,
		get: async (path: string) => {
			if (path === 'list:0:false:false') return raw({ items: [{ id: goodId, title: 'Good', create_time: date, update_time: date, gizmo_id: null }, { id: oddId, title: 'Odd', create_time: date, update_time: date, gizmo_id: null }], offset: 0, total: 2 });
			if (path.startsWith('list:')) return raw({ items: [], offset: 0, total: 0 });
			if (path.startsWith('projects:')) return raw({ items: [] });
			if (path === 'chat:' + goodId) return raw(chatOf(goodId, 'Good'));
			if (path === 'chat:' + oddId) return raw(oddIsOdd ? { conversation_id: oddId, title: 'Odd', messages: 'not a list' } : chatOf(oddId, 'Odd'));
			throw new Error('Unexpected request ' + path);
		},
	} as unknown as GptApi);
	try {
		const web = h.settings.chatgpt[0]!.web;
		h.settings.maxChatsPerRun = 0;
		const first = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.equal(first.stopped, undefined, 'one odd chat does not stop the sync');
		assert.equal(first.newCount, 1, 'the good chat is saved');
		assert.deepEqual(first.oddChats, ['Odd']);
		assert(!web.index[oddId], 'nothing is saved for the odd chat');
		const good = h.read(web.index[goodId]!.md);
		assert(good.includes('Because.') && !good.includes('First thought') && !good.includes('[!note]'), 'reasoning is left out by default');

		oddIsOdd = false;
		const second = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.equal(second.stopped, undefined);
		assert.equal(second.newCount, 1, 'the odd chat is tried again and saved');
		assert.deepEqual(second.oddChats, []);

		web.showReasoning = true;
		const third = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.equal(third.stopped, undefined);
		const shown = h.read(web.index[goodId]!.md);
		assert(shown.includes('> [!note]- Reasoning\n> **Weighing it**\n> First thought.\n> Second thought.'), 'with the switch on, the reasoning is folded into the saved note on the next sync');
		assert(shown.indexOf('[!note]- Reasoning') < shown.indexOf('Because.'), 'above the answer');
	} finally {
		GptApi.connect = connect;
	}
	console.log('Odd chat and reasoning passed: one odd ChatGPT chat is skipped, named and retried; the reasoning switch adds the shown reasoning to saved notes.');
}

/** With a JSON folder, the raw files go there (mirrored), the transcript links them by path, and a deleted .json comes back there. */
async function testJsonFolder() {
	const chatId = '11111111-2222-3333-4444-555555555555';
	const chat = {
		conversation_id: chatId, title: 'Split', create_time: 1793955600, update_time: 1793955600, gizmo_id: null,
		messages: [
			{ id: 'u1', author: { role: 'user' }, create_time: 1793955600, content: { content_type: 'text', parts: ['Hello'] } },
			{ id: 'a1', author: { role: 'assistant' }, create_time: 1793955610, content: { content_type: 'text', parts: ['Hi'] }, recipient: 'all', channel: 'final' },
		],
		page_info: { has_previous_page: false },
	};
	const h = harness();
	h.settings.rawRootOn = false; // the account's own JSON folder is only used with the raw files folder off
	h.settings.chatgpt[0]!.web.rawFolder = 'Raw/ChatGPT';
	const connect = GptApi.connect;
	let chatFetches = 0;
	GptApi.connect = async () => ({
		inventoryKey: 'account:json-folder-test',
		listPath: (offset: number, tpp: boolean, archived: boolean, pinned = false) => 'list:' + [offset, tpp, archived].join(':') + (pinned ? ':pinned' : ''),
		projectPagePath: (cursor?: string) => 'projects:' + (cursor ?? ''),
		chatPath: () => 'chat',
		olderPath: () => 'older',
		redact: (value: string) => value,
		get: async (path: string) => {
			if (path === 'list:0:false:true') return raw({ items: [{ id: chatId, title: 'Split', create_time: date, update_time: date, gizmo_id: null }], offset: 0, total: 1 });
			if (path.startsWith('list:')) return raw({ items: [], offset: 0, total: 0 });
			if (path.startsWith('projects:')) return raw({ items: [] });
			if (path === 'chat') {
				chatFetches++;
				return raw(chat);
			}
			throw new Error('Unexpected request ' + path);
		},
	} as unknown as GptApi);
	try {
		const first = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.equal(first.newCount, 1, first.stopped);
		const entry = h.settings.chatgpt[0]!.web.index[chatId]!;
		assert.match(entry.md, /^Chats\/Recent\/[^/]+\.md$/, 'transcript in the chat folder');
		assert.match(entry.json, /^Raw\/ChatGPT\/Recent\/[^/]+\.json$/, 'raw .json in the JSON folder, same subfolder');
		assert(![...h.entries.keys()].some((p) => p.startsWith('Chats/') && p.endsWith('.json')), 'no .json in the chat folder');
		assert(h.read(entry.md).includes(`raw: "[[${entry.json}]]"`), 'transcript links the raw file by its path');

		const settled = h.entries.size;
		const again = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.equal(again.newCount + again.changedCount + again.refreshedViews, 0, 'second sync changes nothing');
		assert.equal(h.entries.size, settled);

		// Deleted raw file: fetched again into the JSON folder, never next to the transcript.
		h.entries.delete(entry.json);
		const fetches = chatFetches;
		await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		const back = h.settings.chatgpt[0]!.web.index[chatId]!;
		assert.equal(chatFetches, fetches + 1, 'fetched once more');
		assert.match(back.json, /^Raw\/ChatGPT\/Recent\//);
		assert(h.entries.has(back.json));
		assert(![...h.entries.keys()].some((p) => p.startsWith('Chats/') && p.endsWith('.json')), 'still no .json in the chat folder');
		console.log('JSON folder passed: raw files mirrored into their own folder, linked by path, restored there.');
	} finally {
		GptApi.connect = connect;
	}
}

/**
 * An unchanged saved chat is checked without reading its raw pages once a full check found
 * nothing to do; any change it depends on (file, raw page, note, build) brings the full check back.
 */
async function testQuickCheck() {
	const h = harness();
	h.settings.chatgpt[0]!.web.downloadFiles = true;
	const connect = GptApi.connect;
	let chatFetches = 0;
	let fileFetches = 0;
	GptApi.connect = async () => ({
		inventoryKey: 'account:quick-check-test',
		listPath: (offset: number, tpp: boolean, archived: boolean, pinned = false) => 'list:' + [offset, tpp, archived].join(':') + (pinned ? ':pinned' : ''),
		projectPagePath: (cursor?: string) => 'projects:' + (cursor ?? ''),
		chatPath: () => 'chat',
		olderPath: () => 'older',
		redact: (value: string) => value,
		get: async (path: string) => {
			if (path === 'list:0:false:true') return raw({ items: [{ id, title: 'Fixture', create_time: date, update_time: date, gizmo_id: null }], offset: 0, total: 1 });
			if (path.startsWith('list:')) return raw({ items: [], offset: 0, total: 0 });
			if (path.startsWith('projects:')) return raw({ items: [] });
			if (path === 'chat') { chatFetches++; return raw(top); }
			if (path === 'older') return raw(older);
			throw new Error('Unexpected request ' + path);
		},
		sandboxBytes: async () => { fileFetches++; return bytes('%PDF-1.7 fixture'); },
	} as unknown as GptApi);
	const sync = () => runGptSync(h.plugin, h.settings.chatgpt[0]!);
	const pagesRead = async () => {
		const entry = h.settings.chatgpt[0]!.web.index[id]!;
		const pages = [entry.json, ...(entry.older ?? [])];
		h.reads.length = 0;
		const r = await sync();
		assert.equal(r.stopped, undefined);
		return { r, read: h.reads.filter((p) => pages.includes(p)).length };
	};
	try {
		const first = await sync();
		assert.equal(first.newCount, 1, first.stopped);
		assert.equal(first.filesSaved, 1);
		const entry = () => h.settings.chatgpt[0]!.web.index[id]!;
		assert.equal(entry().older?.length, 1, 'a chat of two raw pages');

		// The first check of a saved chat is a full one; it remembers what it depended on.
		const full = await pagesRead();
		assert.equal(full.read, 2, 'both raw pages read once');
		assert(entry().quick, 'the check is remembered');
		const quiet = await pagesRead();
		assert.equal(quiet.read, 0, 'then the raw pages are not read');
		assert.equal(quiet.r.refreshedViews + quiet.r.filesSaved + quiet.r.restored.length, 0);
		assert.equal(chatFetches, 1, 'and nothing is fetched');

		// A saved file deleted: full check, fetched again, then quiet.
		const pdf = Object.values(h.settings.chatgpt[0]!.web.fileIndex)[0]!;
		const folder = h.entries.get(pdf.slice(0, pdf.lastIndexOf('/')));
		if (folder instanceof TFolder) folder.children = folder.children.filter((f) => f.path !== pdf);
		h.entries.delete(pdf);
		const refetch = await pagesRead();
		assert.equal(refetch.read, 2);
		assert.equal(fileFetches, 2, 'the deleted file is fetched again');
		assert.equal(refetch.r.filesSaved, 1);
		assert.equal((await pagesRead()).read, 0);

		// F-file-rules: documents left out by your file rules are not fetched, and nothing is asked
		// for again until the rules change; allowed again, the next sync saves the file.
		const pdfPath = Object.values(h.settings.chatgpt[0]!.web.fileIndex)[0]!;
		const pdfFolder = h.entries.get(pdfPath.slice(0, pdfPath.lastIndexOf('/')));
		if (pdfFolder instanceof TFolder) pdfFolder.children = pdfFolder.children.filter((f) => f.path !== pdfPath);
		h.entries.delete(pdfPath);
		h.settings.fileRules = { skipGroups: ['documents'] };
		const ruled = await pagesRead();
		assert.equal(fileFetches, 2, 'file rules: a left-out document is not fetched');
		assert.equal(ruled.r.filesRuledOut, 1, 'file rules: counted for the log');
		assert.equal(ruled.r.pendingAssets, 0, 'file rules: not counted as a file still to come');
		const ruledQuiet = await pagesRead();
		assert.equal(ruledQuiet.read, 0, 'file rules: then quiet, raw pages not read');
		assert.equal(fileFetches, 2);
		delete h.settings.fileRules;
		const allowed = await pagesRead();
		assert.equal(fileFetches, 3, 'file rules: allowed again, fetched at the next sync');
		assert.equal(allowed.r.filesSaved, 1);
		assert(h.entries.has(Object.values(h.settings.chatgpt[0]!.web.fileIndex)[0]!), 'file rules: and saved');
		assert.equal((await pagesRead()).read, 0);
		console.log('PASS  file rules: ChatGPT leaves a document out, then saves it once allowed');

		// F-redraw-all: a note drawn differently, as the plugin left it, is redrawn only when asked.
		const drawnNow = h.read(entry().md);
		const olderDrawing = drawnNow.replace('\n## ', '\nAn older plugin drew this line.\n\n## ');
		h.contents.set(entry().md, bytes(olderDrawing));
		entry().noteHash = noteHash(olderDrawing);
		const unasked = await pagesRead();
		assert.equal(unasked.read, 0, 'redraw: without the ask the chat is skipped');
		assert.equal(h.read(entry().md), olderDrawing);
		h.settings.redrawAll = '2026-12-08T10:00:00.000Z';
		const asked = await pagesRead();
		assert.equal(asked.r.refreshedViews, 1, 'redraw: asked, the note is drawn again from its raw pages');
		assert.equal(h.read(entry().md), drawnNow);
		assert.equal(asked.r.edits.copies.length, 0, 'redraw: a note as the plugin left it needs no copy');
		assert.equal(chatFetches, 1, 'redraw: nothing fetched');
		assert.equal((await pagesRead()).read, 0, 'redraw: once per ask');
		// The ask stays remembered (it is never cleared), so the chats stay quiet.
		console.log('PASS  redraw: ChatGPT note drawn again from its raw pages when asked, once');

		// A note you edited: same as before the shortcut, it is left alone and nothing is read.
		const edited = h.read(entry().md) + '\nMy own line.\n';
		h.contents.set(entry().md, bytes(edited));
		const afterEdit = await pagesRead();
		assert.equal(afterEdit.read, 0);
		assert.equal(afterEdit.r.refreshedViews, 0);
		assert.equal(h.read(entry().md), edited, 'your edit stays');

		// A new plugin build: every chat is checked fully once.
		h.newBuild();
		const build = await pagesRead();
		assert.equal(build.read, 2, 'a new build reads the raw pages again');
		assert.equal(build.r.refreshedViews, 0, 'same layout: the note is not rewritten');
		assert.equal((await pagesRead()).read, 0);

		// The note drawn differently now (as after a layout change): redrawn.
		entry().viewHash = 'older-layout';
		const redraw = await pagesRead();
		assert.equal(redraw.read, 2);
		assert.equal(redraw.r.refreshedViews, 1, 'the note is brought up to date');
		assert.equal(redraw.r.edits.copies.length, 1, 'your edited version saved as a copy first, as before');
		assert.equal((await pagesRead()).read, 0);

		// An older raw page changed on disk: its fingerprint no longer matches, so the chat is fetched again.
		const olderPage = entry().older![0]!;
		h.contents.set(olderPage, bytes(h.read(olderPage).replace('Older text', 'Older text, changed')));
		const fetches = chatFetches;
		const changed = await pagesRead();
		assert(changed.read >= 2, 'the raw pages are read (and compared once more before they are replaced)');
		assert.equal(chatFetches, fetches + 1, 'fetched again');
		assert.equal(changed.r.restored.length, 1);
		assert.equal((await pagesRead()).read, 0);

		// The note deleted: written again from the raw pages.
		const md = entry().md;
		h.entries.delete(md);
		const restore = await pagesRead();
		assert.equal(restore.read, 2);
		assert(h.entries.has(md), 'the note is back');
		assert.equal((await pagesRead()).read, 0);

		// The note's fingerprint cleared, as the merge does: the note still reads as drawn, so it is
		// not rewritten; its fingerprint comes back and the next run skips the chat again.
		const asDrawn = h.read(entry().md);
		delete entry().viewHash;
		const cleared = await pagesRead();
		assert.equal(cleared.read, 2, 'a full check once');
		assert.equal(cleared.r.refreshedViews, 0, 'the note is not rewritten');
		assert.equal(h.read(entry().md), asDrawn);
		assert(entry().viewHash, 'its fingerprint is stored again');
		h.reads.length = 0;
		assert.equal((await pagesRead()).read, 0, 'then the chat is skipped again');
		assert(!h.reads.includes(entry().md), 'and its note is not read either');

		// A vault that cannot tell file times: always the full check.
		const adapter = h.plugin.app.vault.adapter as { stat?: unknown };
		delete adapter.stat;
		assert.equal((await pagesRead()).read, 2);
		assert.equal((await pagesRead()).read, 2);
		console.log('Quick check passed: unchanged chats are not read again; a deleted file or note, a changed raw page, a new build or a stale note brings the full check back; your edits are left alone.');
	} finally {
		GptApi.connect = connect;
	}
}

/**
 * Audit 2026-11-24: things the full check reacts to that the raw pages do not show. With the
 * quick check on, each must still give the full check's result: a file that failed to download
 * (on its retry delay, then fetched), a renamed project, a saved file deleted while file
 * downloads are off, and a changed list of earlier versions.
 */
async function testQuickCheckSameResult() {
	const h = harness();
	const g = h.settings.chatgpt[0]!.web;
	g.downloadFiles = true;
	const connect = GptApi.connect;
	const projectId = 'g-p-0123456789abcdef';
	let projectName = 'Alpha';
	let sandboxOk = false;
	let fileTries = 0;
	GptApi.connect = async () => ({
		inventoryKey: 'account:quick-same-result-test',
		listPath: (offset: number, tpp: boolean, archived: boolean, pinned = false) => 'list:' + [offset, tpp, archived].join(':') + (pinned ? ':pinned' : ''),
		projectPagePath: (cursor?: string) => 'projects:' + (cursor ?? ''),
		chatPath: () => 'chat',
		olderPath: () => 'older',
		redact: (value: string) => value,
		get: async (path: string) => {
			if (path === 'list:0:false:true') return raw({ items: [{ id, title: 'Fixture', create_time: date, update_time: date, gizmo_id: projectId }], offset: 0, total: 1 });
			if (path.startsWith('list:')) return raw({ items: [], offset: 0, total: 0 });
			if (path.startsWith('projects:')) return raw({ items: [{ gizmo: { gizmo: { id: projectId, display: { name: projectName } } } }] });
			if (path === 'chat') return raw(top);
			if (path === 'older') return raw(older);
			throw new Error('Unexpected request ' + path);
		},
		sandboxBytes: async () => { fileTries++; return sandboxOk ? bytes('%PDF-1.7 fixture') : null; },
	} as unknown as GptApi);
	const entry = () => g.index[id]!;
	const sync = async () => {
		const entryNow = g.index[id];
		const pages = entryNow ? [entryNow.json, ...(entryNow.older ?? [])] : [];
		h.reads.length = 0;
		const r = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.equal(r.stopped, undefined);
		return { r, read: h.reads.filter((p) => pages.includes(p)).length };
	};
	try {
		// A file that fails to download waits for its retry; every run reports it as pending.
		const first = await sync();
		assert.equal(first.r.newCount, 1);
		assert.equal(first.r.filesSaved, 0, 'the file could not be downloaded');
		assert.equal(first.r.pendingAssets, 1);
		// The first check after saving is a full one; while the file waits, the chat is then skipped,
		// and the waiting file is still reported as pending, as the full check reports it.
		const firstCheck = await sync();
		assert.equal(firstCheck.read, 2, 'the first check of the saved chat is a full one');
		assert.equal(firstCheck.r.pendingAssets, 1);
		const tries = fileTries;
		for (const n of [1, 2]) {
			const waiting = await sync();
			assert.equal(waiting.r.pendingAssets, 1, `run ${n} after: the waiting file is still reported`);
			assert.equal(waiting.read, 0, `run ${n} after: a chat whose missing file is still waiting is not read`);
		}
		assert.equal(fileTries, tries, 'no download is tried while the file waits, as before');
		// Its retry time has come and the download works now: fetched, then quiet.
		for (const r of Object.values(g.assetRetries ?? {})) r.nextAttempt = 0;
		sandboxOk = true;
		const fetched = await sync();
		assert.equal(fetched.r.filesSaved, 1, 'the file is fetched once its retry time has come');
		assert.equal(fetched.r.pendingAssets, 0);
		await sync();
		assert.equal((await sync()).read, 0, 'then quiet');

		// The project renamed on chatgpt.com: the note shows the new name, as the full check draws it.
		assert(h.read(entry().md).includes('Alpha'));
		projectName = 'Beta';
		const renamed = await sync();
		assert.equal(renamed.r.refreshedViews, 1, 'the note is redrawn for the renamed project');
		assert(h.read(entry().md).includes('project: "Beta"'), 'the note names the new project');
		assert.equal((await sync()).read, 0, 'then quiet');

		// File downloads off, a saved file deleted: the note no longer links it, as the full check draws it.
		g.downloadFiles = false;
		await sync();
		assert.equal((await sync()).read, 0, 'quiet with file downloads off');
		const pdf = Object.values(g.fileIndex)[0]!;
		const pdfName = pdf.split('/').pop()!;
		assert(h.read(entry().md).includes(pdfName), 'the note links the saved file');
		const folder = h.entries.get(pdf.slice(0, pdf.lastIndexOf('/')));
		if (folder instanceof TFolder) folder.children = folder.children.filter((f) => f.path !== pdf);
		h.entries.delete(pdf);
		const unlinked = await sync();
		assert.equal(unlinked.r.refreshedViews, 1, 'the note is redrawn without the deleted file');
		assert(!h.read(entry().md).includes(pdfName), 'the deleted file is no longer linked');
		assert.equal((await sync()).read, 0, 'then quiet');

		// The list of earlier versions changed (as an index merged from another computer can): the note shows it.
		entry().versions = [{ at: '2026-01-01T00:00:00Z', files: ['Chats/raw/Fixture (version 2026-01-01).json'] }];
		const versioned = await sync();
		assert.equal(versioned.r.refreshedViews, 1, 'the note is redrawn with its earlier version');
		assert(h.read(entry().md).includes('earlier_versions: 1'));
		assert.equal((await sync()).read, 0, 'then quiet');
		console.log('Quick check, same result as the full check: a waiting file (skipped while it waits, still pending, fetched when due), a renamed project, a deleted file with downloads off and changed versions all bring the full check back.');
	} finally {
		GptApi.connect = connect;
	}
}

// F-redraw-all (2026-12-08, parity): a chat whose raw file is gone is fetched again by the restore
// every sync does (FEATURES.md "deleted `.json` fetched again"), with or without the ask. The
// redraw itself must add no request: the same sync with and without settings.redrawAll asks the same.
async function testRedrawNoRawFile() {
	const h = harness();
	const connect = GptApi.connect;
	let requests = 0;
	GptApi.connect = async () => ({
		inventoryKey: 'account:redraw-no-raw-test',
		listPath: (offset: number, tpp: boolean, archived: boolean, pinned = false) => 'list:' + [offset, tpp, archived].join(':') + (pinned ? ':pinned' : ''),
		projectPagePath: (cursor?: string) => 'projects:' + (cursor ?? ''),
		chatPath: () => 'chat',
		olderPath: () => 'older',
		redact: (value: string) => value,
		get: async (path: string) => {
			if (path === 'list:0:false:true') return raw({ items: [{ id, title: 'Fixture', create_time: date, update_time: date, gizmo_id: null }], offset: 0, total: 1 });
			if (path.startsWith('list:')) return raw({ items: [], offset: 0, total: 0 });
			if (path.startsWith('projects:')) return raw({ items: [] });
			if (path === 'chat') { requests++; return raw(top); }
			if (path === 'older') { requests++; return raw(older); }
			throw new Error('Unexpected request ' + path);
		},
		sandboxBytes: async () => { requests++; return bytes('%PDF-1.7 fixture'); },
	} as unknown as GptApi);
	const g = h.settings.chatgpt[0]!.web;
	const sync = async () => {
		const r = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.equal(r.stopped, undefined);
		return r;
	};
	const dropRaw = () => {
		const p = g.index[id]!.json;
		const folder = h.entries.get(p.slice(0, p.lastIndexOf('/')));
		if (folder instanceof TFolder) folder.children = folder.children.filter((f) => f.path !== p);
		h.entries.delete(p);
	};
	/** Requests one sync makes for the chat whose raw file was just deleted. */
	const withRawGone = async (ask?: string) => {
		await sync();
		await sync(); // settled: the quick check skips the chat
		if (ask) h.settings.redrawAll = ask;
		else delete h.settings.redrawAll;
		dropRaw();
		const before = requests;
		const r = await sync();
		return { r, requests: requests - before };
	};
	try {
		assert.equal((await sync()).newCount, 1);
		const plain = await withRawGone();
		const asked = await withRawGone('2026-12-08T15:00:00.000Z');
		assert(plain.requests > 0, 'redraw: ChatGPT, without the ask a deleted raw file is fetched again (restore)');
		assert.equal(asked.requests, plain.requests, 'redraw: ChatGPT, a chat with no raw file left: the redraw makes no request for it');
		assert.equal(asked.r.restored.length, plain.r.restored.length);
		assert(h.entries.has(g.index[id]!.json), 'the raw file is back');
		console.log('PASS  redraw: ChatGPT, a chat with no raw file left: the redraw makes no request for it');
	} finally {
		GptApi.connect = connect;
		delete h.settings.redrawAll;
	}
}

/** New quick-check keys are saved in batches, not once per chat; none is lost at the end of the run. */
async function testQuickCheckSavedInBatches() {
	const h = harness();
	h.settings.maxChatsPerRun = 0;
	const chats = Array.from({ length: 120 }, (_, i) => `aaaaaaaa-0000-4000-8000-${String(i).padStart(12, '0')}`);
	const one = (cid: string) => ({
		conversation_id: cid, title: 'Chat ' + cid.slice(-3), create_time: 1793955600, update_time: 1793955600, gizmo_id: null,
		messages: [{ id: 'a1', author: { role: 'assistant' }, create_time: 1793955610, content: { content_type: 'text', parts: ['Hi'] }, recipient: 'all', channel: 'final' }],
		page_info: { has_previous_page: false },
	});
	const connect = GptApi.connect;
	GptApi.connect = async () => ({
		inventoryKey: 'account:batch-test',
		listPath: (offset: number, tpp: boolean, archived: boolean, pinned = false) => 'list:' + [offset, tpp, archived].join(':') + (pinned ? ':pinned' : ''),
		projectPagePath: (cursor?: string) => 'projects:' + (cursor ?? ''),
		chatPath: (cid: string) => 'chat:' + cid,
		olderPath: () => 'older',
		redact: (value: string) => value,
		get: async (path: string) => {
			if (path === 'list:0:false:true') return raw({ items: chats.map((cid) => ({ id: cid, title: 'Chat ' + cid.slice(-3), create_time: date, update_time: date, gizmo_id: null })), offset: 0, total: chats.length });
			if (path.startsWith('list:')) return raw({ items: [], offset: 0, total: 0 });
			if (path.startsWith('projects:')) return raw({ items: [] });
			if (path.startsWith('chat:')) return raw(one(path.slice(5)));
			throw new Error('Unexpected request ' + path);
		},
	} as unknown as GptApi);
	const web = () => h.settings.chatgpt[0]!.web;
	try {
		const first = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.equal(first.newCount, chats.length, first.stopped);
		const check = async () => {
			const before = h.saves();
			const r = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
			assert.equal(r.stopped, undefined);
			return h.saves() - before;
		};
		// The first full check of 120 chats gives each one a new key.
		const firstCheck = await check();
		assert(firstCheck < 12, `new keys saved in batches, not once per chat (${firstCheck} writes)`);
		h.restart(); // as after a restart: only what was saved is there
		assert.equal(chats.filter((cid) => web().index[cid]?.quick).length, chats.length, 'every key was saved by the end of the run');
		// A new build changes every key: again a few writes, not 120.
		h.newBuild();
		const afterBuild = await check();
		assert(afterBuild < 12, `after a new build, keys saved in batches (${afterBuild} writes)`);
		h.restart();
		const keys = chats.map((cid) => web().index[cid]!.quick!.key);
		h.reads.length = 0;
		await check();
		assert.equal(h.reads.filter((p) => p.endsWith('.json')).length, 0, 'the saved keys are the new ones: nothing is read next run');
		assert.deepEqual(chats.map((cid) => web().index[cid]!.quick!.key), keys);
		console.log('Quick check keys saved in batches: 120 chats checked with a handful of index writes, every key there after a restart.');
	} finally {
		GptApi.connect = connect;
	}
}

/**
 * Generated files (code interpreter): seen 2026-11-26, the route answers 200 with the same JSON as a
 * file-ID download instead of a redirect. The bytes must come from its download_url; a JSON answer
 * without one is still refused as a preview; a redirect and a real attachment still work.
 */
async function testSandboxJsonAnswer() {
	const CHAT = '6b07f8d8-f574-83ea-881e-18216fb4a0c8';
	const MSG = '11111111-2222-4333-8444-555555555555';
	const LINK = 'https://chatgpt.com/backend-api/estuary/content?id=file_00000000aaaa&sig=abc';
	assert.equal(sandboxLink(JSON.stringify({ status: 'success', download_url: LINK, file_name: 'test-rows.csv', mime_type: 'text/csv', file_size_bytes: null })), LINK);
	assert.equal(sandboxLink('{"status":"error","error_code":"x"}'), null);
	assert.equal(sandboxLink('<html>'), null);

	const api = Object.create(GptApi.prototype) as GptApi & { sandboxFetch: (href: string) => Promise<Response> };
	let answer: Response = new Response('');
	const asked: string[] = [];
	const followed: string[] = [];
	api.sandboxFetch = async (href) => { asked.push(href); return answer; };
	api.fileBytes = async (link: string) => { followed.push(link); return new TextEncoder().encode('id,name\n1,a\n').buffer; };
	const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

	answer = json({ status: 'success', download_url: LINK, file_name: 'test-rows.csv' });
	const csv = await api.sandboxBytes(CHAT, MSG, '/mnt/data/test-rows.csv');
	assert.equal(new TextDecoder().decode(csv!), 'id,name\n1,a\n', 'JSON answer: bytes come from its download link');
	assert.deepEqual(followed, [LINK]);
	const askedUrl = new URL(asked[0]!);
	assert.equal(askedUrl.pathname, `/backend-api/conversation/${CHAT}/interpreter/download`);
	assert.equal(askedUrl.searchParams.get('sandbox_path'), '/mnt/data/test-rows.csv');

	answer = json({ status: 'error' });
	await assert.rejects(api.sandboxBytes(CHAT, MSG, '/mnt/data/test-rows.csv'), /without a download link/, 'JSON without a link is not saved as the file');
	// Seen 2026-11-27 for expired generated files: the file is gone, so "download unavailable".
	answer = json({ status: 'error', error_code: 'file_not_found', error_type: 'GetDownloadLinkError', error_message: null });
	assert.equal(await api.sandboxBytes(CHAT, MSG, '/mnt/data/test-rows.csv'), null, 'file_not_found = download unavailable');

	answer = new Response(null, { status: 302, headers: { location: LINK } });
	followed.length = 0;
	await api.sandboxBytes(CHAT, MSG, '/mnt/data/test-rows.csv');
	assert.deepEqual(followed, [LINK], 'a redirect is still followed');

	answer = new Response('id,name\n', { status: 200, headers: { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="test-rows.csv"' } });
	assert.equal(new TextDecoder().decode((await api.sandboxBytes(CHAT, MSG, '/mnt/data/test-rows.csv'))!), 'id,name\n', 'a direct attachment is still saved');

	answer = new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } });
	await assert.rejects(api.sandboxBytes(CHAT, MSG, '/mnt/data/test-rows.csv'), /preview/, 'an HTML page is still refused');
	console.log('Generated-file route passed: JSON answer followed to its download link, JSON without a link refused, redirect and attachment unchanged, HTML refused.');
}

/** Issue #48: one file refused with a JSON 403 skips that file; the sync goes on. Other 403s still stop. */
async function testFileForbiddenSkipsFile() {
	const CHAT = '6b07f8d8-f574-83ea-881e-18216fb4a0c8';
	const FILE = 'file_00000000abcdef0123456789';
	const api = Object.create(GptApi.prototype) as GptApi;
	Object.assign(api, { cookie: 'c', deviceId: null, ua: 'test', token: 'key', login: { id: "a" } });
	let answer: { status: number; headers: Record<string, string>; text: string } = { status: 403, headers: { 'content-type': 'application/json' }, text: '{"detail":"Forbidden"}' };
	const asked: string[] = [];
	testHooks.requestUrl = async (r) => { asked.push(r.url); return { ...answer, arrayBuffer: new ArrayBuffer(0), json: null }; };
	try {
		await assert.rejects(api.fileInfo(FILE, CHAT), (e: unknown) => e instanceof BlockedLinkError && /403/.test(e.where), 'a JSON 403 on one file skips only that file');
		assert.ok(asked[0]?.includes(`/backend-api/files/download/${FILE}`));
		answer = { status: 403, headers: { 'content-type': 'text/html' }, text: '<html>Just a moment...</html>' };
		await assert.rejects(api.fileInfo(FILE, CHAT), (e: unknown) => e instanceof StopError, 'a Cloudflare page (HTML 403) on a file still stops the sync');
		answer = { status: 403, headers: { 'content-type': 'application/json' }, text: '{"detail":"Forbidden"}' };
		await assert.rejects(api.get(`/backend-api/conversations/${CHAT}`), (e: unknown) => e instanceof StopError && !(e instanceof BlockedLinkError), 'a 403 on a chat still stops the sync');
	} finally {
		testHooks.requestUrl = null;
	}
	console.log('File 403 passed: a JSON 403 on one file skips that file (#48); an HTML 403 or a 403 on a chat still stops.');
}

/** Issue #48: a GET that fails below HTTP (broken TLS) is tried again; only repeated failures stop. The POST is never repeated. */
async function testNetworkErrorRetried() {
	const CHAT = '6b07f8d8-f574-83ea-881e-18216fb4a0c8';
	const api = Object.create(GptApi.prototype) as GptApi;
	const waits: number[] = [];
	Object.assign(api, { cookie: 'c', deviceId: null, ua: 'test', token: 'key', login: { id: 'a' }, pause: async (ms: number) => { waits.push(ms); } });
	let failures = 0;
	let calls = 0;
	testHooks.requestUrl = async () => {
		calls++;
		if (calls <= failures) throw new Error('net::ERR_SSL_BAD_RECORD_MAC_ALERT');
		return { status: 200, headers: { 'content-type': 'application/json' }, text: '{"ok":true}', arrayBuffer: new ArrayBuffer(0), json: null };
	};
	try {
		failures = 1;
		const got = await api.get(`/backend-api/conversations/${CHAT}`);
		assert.deepEqual(got.json, { ok: true }, 'one broken connection: the second try gets the answer');
		assert.equal(calls, 2);
		assert.deepEqual(waits, [NETWORK_RETRY_WAITS_MS[0]]);

		calls = 0; waits.length = 0; failures = 2;
		await api.get(`/backend-api/conversations/${CHAT}`);
		assert.equal(calls, 3, 'two broken connections: the third try gets the answer');
		assert.deepEqual(waits, NETWORK_RETRY_WAITS_MS);

		calls = 0; waits.length = 0; failures = 99;
		await assert.rejects(api.get(`/backend-api/conversations/${CHAT}`), (e: unknown) => e instanceof StopError && /ERR_SSL_BAD_RECORD_MAC_ALERT/.test(e.message) && /tried 3 times/.test(e.message), 'every try broken: the sync stops and names the error');
		assert.equal(calls, 3, 'no more than three tries');

		calls = 0; waits.length = 0; failures = 99;
		await assert.rejects(api.memorySummaryStream(), (e: unknown) => e instanceof StopError && !/tried/.test(e.message), 'the memory summary POST is not sent twice');
		assert.equal(calls, 1);
		assert.deepEqual(waits, []);
	} finally {
		testHooks.requestUrl = null;
	}
	console.log('Network retry passed: a broken connection on a ChatGPT GET is tried up to 3 times (#48); the POST is sent once.');
}

/** A Library file link exactly as chatgpt.com handed it out (seen 2026-11-26, IDs made up). */
const LIB_FILE = 'file_00000000aa1181f4b25c2516dad77baa';
const LIB_LINK = `https://chatgpt.com/api/library/files/libfile_a1ccd46a034c8191ad570fbdf773da5a/project-content?file_id=${LIB_FILE}`;
type Answer = { status: number; headers: Record<string, string>; text: string; arrayBuffer: ArrayBuffer };
const answerOf = (status: number, headers: Record<string, string>, body: string): Answer => ({ status, headers, text: body, arrayBuffer: bytes(body) });
const libraryFile = (body: string) => answerOf(200, { 'content-type': 'text/markdown; charset=utf-8', 'content-disposition': 'attachment; filename="Pasted markdown.md"', 'cache-control': 'private, no-store' }, body);
const signedInApi = () => {
	const api = Object.create(GptApi.prototype) as GptApi;
	Object.assign(api, { cookie: '__Secure-next-auth.session-token=cookie-value-123', deviceId: null, ua: 'test', token: 'login-key-456', login: { id: 'a' } });
	return api;
};

/**
 * Library files (`/api/library/files/libfile_…/project-content?file_id=…`): fetched with the same
 * login as estuary/content. 200 attachment = the file; 401 stops; 404 = gone; any other answer
 * (seen: 415 "Could not resolve file URL") or a non-attachment skips only that file; links of any
 * other shape are refused before a request is sent.
 */
async function testLibraryFileLink() {
	const api = signedInApi();
	let answer = libraryFile('# Notes\n');
	const asked: { url: string; headers: Record<string, string> }[] = [];
	testHooks.requestUrl = async (r) => { asked.push(r as { url: string; headers: Record<string, string> }); return answer; };
	try {
		assert.equal(new TextDecoder().decode((await api.fileBytes(LIB_LINK))!), '# Notes\n', 'a Library file is saved as it comes');
		assert.equal(asked[0]!.url, LIB_LINK);
		assert.equal(asked[0]!.headers.Cookie, '__Secure-next-auth.session-token=cookie-value-123', 'sent with the login cookies');
		assert.equal(asked[0]!.headers.Authorization, 'Bearer login-key-456', 'and the login key, as for estuary/content');
		assert.equal(new TextDecoder().decode((await api.fileBytes(LIB_LINK.replace('https://chatgpt.com', '')))!), '# Notes\n', 'a link without the origin works too');
		// Pasted text comes back "inline" with its name (seen in the owner's sync after 0.41.2): still the file.
		answer = answerOf(200, { 'content-type': 'text/plain; charset=utf-8', 'content-disposition': 'inline; filename="Pasted text(20260916-105510).txt"; filename*=UTF-8\'\'Pasted%20text%2820260916-105510%29.txt' }, '<!DOCTYPE html> pasted page source');
		assert.equal(new TextDecoder().decode((await api.fileBytes(LIB_LINK))!), '<!DOCTYPE html> pasted page source', 'pasted text named inline is saved as it comes');
		for (const disposition of ['inline', 'attachment', 'form-data; name="x"']) {
			answer = answerOf(200, { 'content-type': 'text/plain', 'content-disposition': disposition }, 'x');
			await assert.rejects(api.fileBytes(LIB_LINK), (e: unknown) => e instanceof BlockedLinkError && /not a file download/.test(e.where), `refused without a file name: ${disposition}`);
		}

		answer = answerOf(415, { 'content-type': 'text/plain; charset=utf-8' }, 'Could not resolve file URL');
		await assert.rejects(api.fileBytes(LIB_LINK), (e: unknown) => e instanceof BlockedLinkError && /library file answered 415/.test(e.where), 'a 415 skips only that file');
		answer = answerOf(500, { 'content-type': 'text/plain' }, 'oops');
		await assert.rejects(api.fileBytes(LIB_LINK), (e: unknown) => e instanceof BlockedLinkError && /500/.test(e.where), 'a 500 skips only that file');
		answer = answerOf(401, { 'content-type': 'text/plain; charset=utf-8' }, 'Missing or invalid access token');
		await assert.rejects(api.fileBytes(LIB_LINK), (e: unknown) => e instanceof StopError && !(e instanceof BlockedLinkError) && /401/.test(e.message), 'a 401 still stops the sync (login)');
		answer = answerOf(404, { 'content-type': 'text/plain' }, 'not found');
		assert.equal(await api.fileBytes(LIB_LINK), null, '404 = download unavailable');
		answer = answerOf(200, { 'content-type': 'text/html' }, '<html>sign in</html>');
		await assert.rejects(api.fileBytes(LIB_LINK), (e: unknown) => e instanceof BlockedLinkError && /not a file download/.test(e.where), 'a page instead of an attachment is never saved as the file');

		asked.length = 0;
		answer = libraryFile('# Notes\n');
		for (const odd of [
			`${LIB_LINK}&sig=abc`,
			LIB_LINK.replace(`file_id=${LIB_FILE}`, 'file_id=../x'),
			LIB_LINK.replace('?file_id=', '?id='),
			LIB_LINK.replace('/project-content', '/other'),
			LIB_LINK.replace('libfile_a1ccd46a034c8191ad570fbdf773da5a', '..'),
			'https://chatgpt.com/api/library/list',
		]) {
			await assert.rejects(api.fileBytes(odd), (e: unknown) => e instanceof BlockedLinkError && /api\/library/.test(e.where), `refused: ${odd}`);
		}
		assert.equal(asked.length, 0, 'odd Library links are refused before any request');
	} finally {
		testHooks.requestUrl = null;
	}
	console.log('Library file links passed: fetched with the login, saved only when named as a file (attachment, or inline for pasted text), 415/500 skip one file, 401 stops, 404 = unavailable, odd links refused unsent.');
}

/**
 * End to end through the sync: a chat whose file lookup hands out a Library link. Before this
 * change it waited with "chatgpt.com/api/library/…" for ever. Now: a 415 waits for its retry,
 * a short answer is a size mismatch, the full file is saved and its wait cleared.
 */
/** Issue #143: a long ChatGPT paste is saved as a note, quoted in the chat note; older .txt pastes are renamed. */
async function testChatgptPastes() {
	const lines = Array.from({ length: 12 }, (_, i) => `Section ${i + 1}: distinctive heading ${i + 1}`);
	const content = lines.join('\n') + '\n';
	const chatWith = (name: string) => ({
		conversation_id: id, title: 'Paste', create_time: 1793955600, update_time: 1793955600, gizmo_id: null,
		messages: [{
			id: 'message-user', author: { role: 'user' }, content: { content_type: 'text', parts: [''] },
			metadata: { attachments: [{ id: LIB_FILE, is_big_paste: true, library_file_id: 'libfile_a1ccd46a034c8191ad570fbdf773da5a', mime_type: 'text/plain', name, size: content.length, source: 'local' }] },
		}, message('message-answer', 'Read it.')],
		page_info: { has_previous_page: false },
	});
	const setUp = (h: ReturnType<typeof harness>, chat: object, asked: string[]) => {
		testHooks.requestUrl = async (r) => {
			asked.push(r.url);
			if (new URL(r.url).pathname === `/backend-api/files/download/${LIB_FILE}`) {
				return answerOf(200, { 'content-type': 'application/json' }, JSON.stringify({ status: 'success', download_url: LIB_LINK, file_size_bytes: content.length }));
			}
			if (r.url === LIB_LINK) return answerOf(200, { 'content-type': 'text/plain; charset=utf-8', 'content-disposition': 'inline; filename="Pasted text(4).txt"' }, content);
			throw new Error('Unexpected request ' + r.url);
		};
		GptApi.connect = async () => Object.assign(signedInApi(), {
			inventoryKey: 'account:paste-test',
			listPath: (offset: number, tpp: boolean, archived: boolean, pinned = false) => 'list:' + [offset, tpp, archived].join(':') + (pinned ? ':pinned' : ''),
			projectPagePath: (cursor?: string) => 'projects:' + (cursor ?? ''),
			chatPath: () => 'chat',
			get: async (path: string) => {
				if (path === 'list:0:false:true') return raw({ items: [{ id, title: 'Paste', create_time: date, update_time: date, gizmo_id: null }], offset: 0, total: 1 });
				if (path.startsWith('list:')) return raw({ items: [], offset: 0, total: 0 });
				if (path.startsWith('projects:')) return raw({ items: [] });
				if (path === 'chat') return raw(chat);
				throw new Error('Unexpected request ' + path);
			},
		});
		void h;
	};
	const connect = GptApi.connect;
	try {
		// A new paste: saved as .md, previewed in the note.
		const h = harness();
		const g = h.settings.chatgpt[0]!.web;
		g.downloadFiles = true;
		const asked: string[] = [];
		setUp(h, chatWith('Pasted text(4).txt'), asked);
		const first = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.equal(first.stopped, undefined);
		assert.equal(first.filesSaved, 1);
		const path = g.fileIndex[LIB_FILE]!;
		assert.match(path, /\/Pasted text\(4\)\.md$/, 'issue #143: the paste is saved as a note (.md), so search finds it');
		assert.equal(h.read(path), content, 'with exactly the text ChatGPT sent');
		/** The note, your message's own callout level taken off. */
		const note = () => h.read(g.index[id]!.md).replace(/^> ?/gm, '');
		const preview = [`> [!quote] [[${path}|Pasted text(4).txt]] (12 lines)`, ...lines.slice(0, 5).map((l) => `> ${l}`), '> …'].join('\n');
		assert(note().includes(preview), 'issue #143: the note quotes the paste: link, line count, first 5 lines');
		assert(!note().includes(lines[5]!), 'issue #143: only 5 lines in the note with the default setting');
		assert(!note().includes('*Attachment:'), 'the paste is not also listed as a plain attachment');

		// "All of it in the note": the next sync redraws the note with every line.
		g.pastedText = 'note';
		const all = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.equal(all.stopped, undefined);
		assert(note().includes([`> [!quote] [[${path}|Pasted text(4).txt]] (12 lines)`, ...lines.map((l) => `> ${l}`)].join('\n')), 'issue #143: with "note" all of the paste is in the note');
		assert.equal(asked.filter((u) => u === LIB_LINK).length, 1, 'the saved paste is not downloaded again');

		// A paste saved before as .txt: renamed to .md once, not downloaded again, quoted in the note.
		const old = harness();
		const og = old.settings.chatgpt[0]!.web;
		og.downloadFiles = true;
		const oldAsked: string[] = [];
		setUp(old, chatWith('Pasted text(4).txt'), oldAsked);
		const first2 = await runGptSync(old.plugin, old.settings.chatgpt[0]!);
		assert.equal(first2.filesSaved, 1);
		const md = og.fileIndex[LIB_FILE]!;
		const txt = md.replace(/\.md$/, '.txt');
		await old.plugin.app.fileManager.renameFile(old.entries.get(md) as TFile, txt); // as 0.62.0 left it
		og.fileIndex[LIB_FILE] = txt;
		old.newBuild();
		const renamed = await runGptSync(old.plugin, old.settings.chatgpt[0]!);
		assert.equal(renamed.stopped, undefined);
		assert.equal(renamed.pastesRenamed, 1, 'issue #143: the old .txt paste is renamed');
		assert.equal(og.fileIndex[LIB_FILE], md, 'the index follows the new name');
		assert.equal(old.read(md), content, 'same text');
		assert(!old.entries.has(txt), 'the .txt is gone');
		assert.equal(oldAsked.filter((u) => u === LIB_LINK).length, 1, 'not downloaded again');
		assert(old.read(og.index[id]!.md).replace(/^> ?/gm, '').includes(`> [!quote] [[${md}|Pasted text(4).txt]] (12 lines)`), 'the note quotes the renamed paste');
		const again = await runGptSync(old.plugin, old.settings.chatgpt[0]!);
		assert.equal(again.pastesRenamed, 0, 'renamed only once');

		// Obsidian rewrites links in notes when a file is renamed (seen in Brain 2026-12-08: 17 ChatGPT
		// notes got "(my edits …)" copies at the first 0.63 sync). A note as the plugin left it, whose only
		// change is that rewrite, is still unedited: no copy, the note is redrawn.
		const linked = harness();
		const lg = linked.settings.chatgpt[0]!.web;
		lg.downloadFiles = true;
		setUp(linked, chatWith('Pasted text(4).txt'), []);
		await runGptSync(linked.plugin, linked.settings.chatgpt[0]!);
		const fm = linked.plugin.app.fileManager as { renameFile: (f: TFile, to: string) => Promise<void> };
		const plainRename = fm.renameFile;
		const short = (path: string) => (path.split('/').pop() ?? path).replace(/\.md$/, '');
		fm.renameFile = async (f: TFile, to: string) => {
			const from = f.path;
			await plainRename(f, to);
			for (const [p, bytesOf] of [...linked.contents]) {
				if (!p.endsWith('.md') || p === to) continue;
				const text = new TextDecoder().decode(bytesOf);
				const next = text.split(`[[${from}|`).join(`[[${short(to)}|`);
				if (next !== text) linked.contents.set(p, new TextEncoder().encode(next).buffer as ArrayBuffer);
			}
		};
		const lmd = lg.fileIndex[LIB_FILE]!;
		const ltxt = lmd.replace(/\.md$/, '.txt');
		const lnote = lg.index[id]!.md;
		// As 0.62.0 left it: the paste as .txt, the note linking it as drawn, its fingerprint saved.
		await plainRename(linked.entries.get(lmd) as TFile, ltxt);
		lg.fileIndex[LIB_FILE] = ltxt;
		const drawn062 = linked.read(lnote).split(`[[${lmd}|`).join(`[[${ltxt}|`);
		linked.contents.set(lnote, new TextEncoder().encode(drawn062).buffer as ArrayBuffer);
		lg.index[id]!.noteHash = noteHash(drawn062);
		delete lg.index[id]!.viewHash;
		linked.newBuild();
		const relinked = await runGptSync(linked.plugin, linked.settings.chatgpt[0]!);
		assert.equal(relinked.pastesRenamed, 1);
		assert.equal(relinked.edits.copies.length, 0, 'issue #143: a link Obsidian rewrote is no edit of yours, no "(my edits)" copy');
		assert(linked.read(lnote).replace(/^> ?/gm, '').includes(`> [!quote] [[${lmd}|Pasted text(4).txt]] (12 lines)`), 'and the note is redrawn with the quote');
		// A note you really edited still gets its copy.
		const edited = harness();
		const eg = edited.settings.chatgpt[0]!.web;
		eg.downloadFiles = true;
		setUp(edited, chatWith('Pasted text(4).txt'), []);
		await runGptSync(edited.plugin, edited.settings.chatgpt[0]!);
		const emd = eg.fileIndex[LIB_FILE]!;
		await edited.plugin.app.fileManager.renameFile(edited.entries.get(emd) as TFile, emd.replace(/\.md$/, '.txt'));
		eg.fileIndex[LIB_FILE] = emd.replace(/\.md$/, '.txt');
		const enote = eg.index[id]!.md;
		const mine = edited.read(enote) + '\nMy own line.\n';
		edited.contents.set(enote, new TextEncoder().encode(mine).buffer as ArrayBuffer);
		delete eg.index[id]!.viewHash;
		edited.newBuild();
		const editedRun = await runGptSync(edited.plugin, edited.settings.chatgpt[0]!);
		assert.equal(editedRun.edits.copies.length, 1, 'a note you edited still gets its copy');

		// Download files off: the paste is only named.
		const off = renderGptTranscript(chatWith('Pasted text(4).txt') as never, { jsonFileName: 'x.json' });
		assert(off.includes('*Attachment: Pasted text(4).txt*'), 'without Download files the paste is only named');
		assert.equal(gptChatFiles(chatWith('Pasted text.txt') as never)[0]?.name, 'Pasted text.md', 'a paste file is named .md');
	} finally {
		testHooks.requestUrl = null;
		GptApi.connect = connect;
	}
	console.log('ChatGPT pastes passed (issue #143): saved as .md, quoted with a 5-line preview or all of it, older .txt pastes renamed once and not downloaded again, no "(my edits)" copy for a note whose only change is the link Obsidian rewrote.');
}

// F-file-rules (audit 2026-12-08): the check after the download (real size, first bytes) and the
// long-paste exemption. A picture without an ending and of unknown size/type must be fetched, then is
// known by its PNG bytes and left out; a file of unknown size is left out once its real size is
// over the limit; a long paste is saved even when its group and ending are left out.
async function testFileRulesAfterDownload() {
	const PHOTO = 'file_00000000cccc8210ad8d881a71cbbd2c';
	const BIG = 'file_00000000dddd8210ad8d881a71cbbd2c';
	const link = (f: string) => `https://chatgpt.com/backend-api/estuary/content?id=${f}&ts=1&p=fs&cid=1&sig=abc&v=0`;
	const png = new Uint8Array(64);
	png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	const big = new Uint8Array(4096).fill(0x41); // 4 KB of plain bytes, over a 0.001 MB (~1 KB) limit
	const pasted = Array.from({ length: 8 }, (_, i) => `Pasted line ${i + 1}`).join('\n') + '\n';
	const chat = {
		conversation_id: id, title: 'Rules', create_time: 1793955600, update_time: 1793955600, gizmo_id: null,
		messages: [{
			id: 'message-user', author: { role: 'user' }, content: { content_type: 'text', parts: ['Three files.'] },
			metadata: { attachments: [
				{ id: PHOTO, name: 'photo' },
				{ id: BIG, name: 'blob' },
				{ id: LIB_FILE, is_big_paste: true, library_file_id: 'libfile_a1ccd46a034c8191ad570fbdf773da5a', mime_type: 'text/plain', name: 'Pasted text(4).txt', size: pasted.length, source: 'local' },
			] },
		}, message('message-answer', 'Read them.')],
		page_info: { has_previous_page: false },
	};
	const asked: string[] = [];
	const binary = (b: Uint8Array): Answer => ({ ...answerOf(200, { 'content-disposition': 'attachment; filename="x"' }, ''), arrayBuffer: b.slice().buffer as ArrayBuffer });
	testHooks.requestUrl = async (r) => {
		asked.push(r.url);
		const path = new URL(r.url).pathname;
		for (const f of [PHOTO, BIG]) {
			if (path === `/backend-api/files/download/${f}`) return answerOf(200, { 'content-type': 'application/json' }, JSON.stringify({ status: 'success', download_url: link(f), file_size_bytes: null }));
		}
		if (path === `/backend-api/files/download/${LIB_FILE}`) return answerOf(200, { 'content-type': 'application/json' }, JSON.stringify({ status: 'success', download_url: LIB_LINK, file_size_bytes: pasted.length }));
		if (r.url === link(PHOTO)) return binary(png);
		if (r.url === link(BIG)) return binary(big);
		if (r.url === LIB_LINK) return answerOf(200, { 'content-type': 'text/plain; charset=utf-8', 'content-disposition': 'inline; filename="Pasted text(4).txt"' }, pasted);
		throw new Error('Unexpected request ' + r.url);
	};
	const connect = GptApi.connect;
	GptApi.connect = async () => Object.assign(signedInApi(), {
		inventoryKey: 'account:file-rules-test',
		listPath: (offset: number, tpp: boolean, archived: boolean, pinned = false) => 'list:' + [offset, tpp, archived].join(':') + (pinned ? ':pinned' : ''),
		projectPagePath: (cursor?: string) => 'projects:' + (cursor ?? ''),
		chatPath: () => 'chat',
		get: async (path: string) => {
			if (path === 'list:0:false:true') return raw({ items: [{ id, title: 'Rules', create_time: date, update_time: date, gizmo_id: null }], offset: 0, total: 1 });
			if (path.startsWith('list:')) return raw({ items: [], offset: 0, total: 0 });
			if (path.startsWith('projects:')) return raw({ items: [] });
			if (path === 'chat') return raw(chat);
			throw new Error('Unexpected request ' + path);
		},
	});
	const h = harness();
	const g = h.settings.chatgpt[0]!.web;
	g.downloadFiles = true;
	try {
		h.settings.fileRules = { skipGroups: ['pictures', 'text'], skipEndings: 'txt, md', maxMb: 0.001 };
		const r = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.equal(r.stopped, undefined, r.stopped);
		// 1. The picture without an ending: fetched (nothing told it apart before), known by its bytes, not saved.
		assert(asked.includes(link(PHOTO)), 'file rules: ChatGPT fetches a picture it cannot tell apart before the download');
		assert.match(g.fileIndex[PHOTO] ?? '', /^skipped: file rules /, 'file rules: ChatGPT knows a picture without an ending by its PNG bytes and leaves it out');
		assert(![...h.entries.keys()].some((p) => /\/photo$/.test(p)), 'file rules: ChatGPT does not save the left-out picture');
		// 2. Size unknown before the download, over the limit after it.
		assert(asked.includes(link(BIG)), 'file rules: ChatGPT fetches a file of unknown size');
		assert.match(g.fileIndex[BIG] ?? '', /^skipped: file rules /, 'file rules: ChatGPT leaves a file out once its real size is over the limit');
		assert(![...h.entries.keys()].some((p) => /\/blob$/.test(p)), 'file rules: ChatGPT does not save the too-large file');
		assert.equal(r.filesRuledOut, 2, 'file rules: ChatGPT counts both files left out after the download');
		assert.equal(r.pendingAssets, 0, 'file rules: ChatGPT does not count left-out files as still to come');
		// 3. The long paste: text you wrote, saved although "text" and ".txt, .md" are left out.
		const pastePath = g.fileIndex[LIB_FILE] ?? '';
		assert.match(pastePath, /\/Pasted text\(4\)\.md$/, 'file rules: ChatGPT still saves a long paste whose group and ending are left out');
		assert.equal(h.read(pastePath), pasted, 'file rules: ChatGPT saves the paste with its text');
		assert.equal(r.filesSaved, 1, 'file rules: ChatGPT saves only the paste');
		// 4. The note says a file the rules left out is not saved, never "will retry" (audit 2026-12-08).
		const noteLines = h.read(g.index[id]!.md).split('\n').filter((l) => /photo|blob/.test(l));
		assert.deepEqual(noteLines, ['> *Attachment: photo – not saved*', '> *Attachment: blob – not saved*'], 'file rules: ChatGPT note says "not saved" for a left-out file, not "will retry": ' + JSON.stringify(noteLines));
		// Not fetched again under the same rules; allowed again, both are saved.
		const before = asked.length;
		h.newBuild();
		await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert(!asked.slice(before).some((u) => u === link(PHOTO) || u === link(BIG)), 'file rules: ChatGPT does not fetch left-out files again under the same rules');
		delete h.settings.fileRules;
		const allowed = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.equal(allowed.filesSaved, 2, 'file rules: ChatGPT saves both once the rules allow them');
		assert(h.entries.has(g.fileIndex[PHOTO]!) && h.entries.has(g.fileIndex[BIG]!), 'file rules: ChatGPT files saved where the index says');
	} finally {
		delete h.settings.fileRules;
		testHooks.requestUrl = null;
		GptApi.connect = connect;
	}
	console.log('PASS  file rules: ChatGPT judges a file again after the download (picture by its bytes, real size) and never leaves out a long paste');
}

async function testLibraryFileSync() {
	const h = harness();
	const g = h.settings.chatgpt[0]!.web;
	g.downloadFiles = true;
	const content = '# Pasted\n\nLong pasted text.\n';
	const chat = {
		conversation_id: id, title: 'Library', create_time: 1793955600, update_time: 1793955600, gizmo_id: null,
		messages: [{
			id: 'message-user', author: { role: 'user' }, content: { content_type: 'text', parts: ['See the paste.'] },
			metadata: { attachments: [{ id: LIB_FILE, is_big_paste: true, library_file_id: 'libfile_a1ccd46a034c8191ad570fbdf773da5a', mime_type: 'text/plain', name: 'Pasted markdown.md', size: content.length, source: 'local' }] },
		}, message('message-answer', 'Read it.')],
		page_info: { has_previous_page: false },
	};
	let library: Answer = answerOf(415, { 'content-type': 'text/plain; charset=utf-8' }, 'Could not resolve file URL');
	const asked: string[] = [];
	testHooks.requestUrl = async (r) => {
		asked.push(r.url);
		const url = new URL(r.url);
		if (url.pathname === `/backend-api/files/download/${LIB_FILE}`) {
			return answerOf(200, { 'content-type': 'application/json' }, JSON.stringify({ status: 'success', download_url: LIB_LINK, metadata: null, file_name: 'Pasted markdown.md', creation_time: null, no_auth_user_upload: null, mime_type: null, file_size_bytes: content.length }));
		}
		if (r.url === LIB_LINK) return library;
		throw new Error('Unexpected request ' + r.url);
	};
	const connect = GptApi.connect;
	GptApi.connect = async () => Object.assign(signedInApi(), {
		inventoryKey: 'account:library-test',
		listPath: (offset: number, tpp: boolean, archived: boolean, pinned = false) => 'list:' + [offset, tpp, archived].join(':') + (pinned ? ':pinned' : ''),
		projectPagePath: (cursor?: string) => 'projects:' + (cursor ?? ''),
		chatPath: () => 'chat',
		get: async (path: string) => {
			if (path === 'list:0:false:true') return raw({ items: [{ id, title: 'Library', create_time: date, update_time: date, gizmo_id: null }], offset: 0, total: 1 });
			if (path.startsWith('list:')) return raw({ items: [], offset: 0, total: 0 });
			if (path.startsWith('projects:')) return raw({ items: [] });
			if (path === 'chat') return raw(chat);
			throw new Error('Unexpected request ' + path);
		},
	});
	const due = () => { for (const r of Object.values(g.assetRetries ?? {})) r.nextAttempt = 0; };
	try {
		const first = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.equal(first.stopped, undefined, 'a Library file chatgpt.com cannot serve does not stop the sync');
		assert.equal(first.newCount, 1);
		assert.equal(first.filesSaved, 0);
		assert.equal(first.pendingAssets, 1);
		assert.match(g.assetRetries?.[LIB_FILE]?.reason ?? '', /library file answered 415/, 'it waits with the reason');
		assert(asked.includes(LIB_LINK), 'the Library link was asked for (no longer refused unsent)');
		// Issue #141: the note says the file is missing, so the chat does not look complete.
		/** The note, your message's own callout level taken off. */
		const note = () => h.read(g.index[id]!.md).replace(/^> ?/gm, '');
		assert(note().includes(`*Attachment: Pasted markdown.md – ${NOT_SAVED_YET}*`), 'issue #141: the note marks the file not saved yet');
		const plain = renderGptTranscript(chat as never, { jsonFileName: 'x.json' });
		assert(plain.includes('*Attachment: Pasted markdown.md*') && !plain.includes(NOT_SAVED_YET), 'issue #141: with Download files off the attachment is only named');

		due();
		library = libraryFile(content.slice(0, 10));
		const short = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.equal(short.filesSaved, 0, 'a file shorter than chatgpt.com said is not saved');
		assert.equal(g.assetRetries?.[LIB_FILE]?.reason, 'size mismatch', 'the usual size check applies');

		due();
		library = libraryFile(content);
		const saved = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.equal(saved.stopped, undefined);
		assert.equal(saved.filesSaved, 1, 'the Library file is saved');
		const path = g.fileIndex[LIB_FILE]!;
		assert.match(path, /Pasted markdown\.md$/);
		assert.equal(h.read(path), content, 'with exactly the bytes chatgpt.com sent');
		assert.equal(g.assetRetries?.[LIB_FILE], undefined, 'its wait is cleared');
		assert.equal(saved.pendingAssets, 0, 'nothing is waiting any more');
		assert(note().includes(`> [!quote] [[${path}|Pasted markdown.md]]\n> # Pasted`) && !note().includes(NOT_SAVED_YET), 'issue #141/#143: once saved, the note quotes the paste with its link and the mark is gone');
	} finally {
		testHooks.requestUrl = null;
		GptApi.connect = connect;
	}
	console.log('Library file sync passed: 415 waits for its retry without stopping (note marks it "not saved yet"), short answer = size mismatch, full file saved, linked and its wait cleared.');
}

/**
 * Seen 2026-11-27 in the owner's waiting files: a file's own download (estuary/content) answered
 * 415 for one generated .js file, which stopped the whole sync; and the file lookup answers
 * 200 { status: "error", error_code: "file_not_found" } for deleted uploads, which waited as
 * "unexpected file response". Now: the 415 skips only that file; a gone file is "download unavailable".
 */
async function testRefusedDownloadAndGoneFile() {
	const ESTUARY_LINK = 'https://chatgpt.com/backend-api/estuary/content?id=file_00000000f4788210ad8d881a71cbbd2c&ts=1&p=fs&cid=1&sig=abc&v=0';
	const api = signedInApi();
	let answer = answerOf(415, { 'content-disposition': 'attachment; filename="x.js"' }, 'Unsupported Media Type');
	testHooks.requestUrl = async () => answer;
	try {
		await assert.rejects(api.fileBytes(ESTUARY_LINK), (e: unknown) => e instanceof BlockedLinkError && /file download answered 415/.test(e.where), 'a 415 on a download skips only that file');
		answer = answerOf(500, { 'content-type': 'application/json' }, '{"detail":"Internal Server Error"}');
		await assert.rejects(api.fileBytes(ESTUARY_LINK), (e: unknown) => e instanceof BlockedLinkError && /500/.test(e.where), 'a 500 on a download skips only that file');
		answer = answerOf(401, { 'content-type': 'text/plain' }, 'no');
		await assert.rejects(api.fileBytes(ESTUARY_LINK), (e: unknown) => e instanceof StopError && !(e instanceof BlockedLinkError), 'a 401 still stops the sync (login)');
		answer = answerOf(404, { 'content-type': 'application/json' }, '{"detail":"File not found"}');
		assert.equal(await api.fileBytes(ESTUARY_LINK), null, '404 = download unavailable');
		answer = answerOf(500, { 'content-type': 'application/json' }, '{"detail":"Internal Server Error"}');
		await assert.rejects(api.get(`/backend-api/conversations/${id}`), (e: unknown) => e instanceof StopError && !(e instanceof BlockedLinkError), 'a 500 on a chat still stops the sync');
	} finally {
		testHooks.requestUrl = null;
	}

	// Through the sync: a deleted upload and a refused download next to each other; the sync goes on.
	const h = harness();
	const g = h.settings.chatgpt[0]!.web;
	g.downloadFiles = true;
	const GONE = 'file_00000000aaaa8210ad8d881a71cbbd2c';
	const REFUSED = 'file_00000000bbbb8210ad8d881a71cbbd2c';
	const chat = {
		conversation_id: id, title: 'Files', create_time: 1793955600, update_time: 1793955600, gizmo_id: null,
		messages: [{
			id: 'message-user', author: { role: 'user' }, content: { content_type: 'text', parts: ['Two files.'] },
			metadata: { attachments: [{ id: GONE, name: 'old.pdf', size: 10, mime_type: 'application/pdf' }, { id: REFUSED, name: 'script.js', size: 10, mime_type: 'text/javascript' }] },
		}, message('message-answer', 'Read them.')],
		page_info: { has_previous_page: false },
	};
	testHooks.requestUrl = async (r) => {
		const url = new URL(r.url);
		if (url.pathname === `/backend-api/files/download/${GONE}`) return answerOf(200, { 'content-type': 'application/json' }, JSON.stringify({ status: 'error', error_code: 'file_not_found', error_type: 'GetDownloadLinkError', error_message: null }));
		if (url.pathname === `/backend-api/files/download/${REFUSED}`) return answerOf(200, { 'content-type': 'application/json' }, JSON.stringify({ status: 'success', download_url: ESTUARY_LINK, file_size_bytes: null }));
		if (r.url === ESTUARY_LINK) return answerOf(415, {}, 'Unsupported Media Type');
		throw new Error('Unexpected request ' + r.url);
	};
	const connect = GptApi.connect;
	GptApi.connect = async () => Object.assign(signedInApi(), {
		inventoryKey: 'account:waiting-files-test',
		listPath: (offset: number, tpp: boolean, archived: boolean, pinned = false) => 'list:' + [offset, tpp, archived].join(':') + (pinned ? ':pinned' : ''),
		projectPagePath: (cursor?: string) => 'projects:' + (cursor ?? ''),
		chatPath: () => 'chat',
		get: async (path: string) => {
			if (path === 'list:0:false:true') return raw({ items: [{ id, title: 'Files', create_time: date, update_time: date, gizmo_id: null }], offset: 0, total: 1 });
			if (path.startsWith('list:')) return raw({ items: [], offset: 0, total: 0 });
			if (path.startsWith('projects:')) return raw({ items: [] });
			if (path === 'chat') return raw(chat);
			throw new Error('Unexpected request ' + path);
		},
	});
	try {
		const r = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.equal(r.stopped, undefined, 'a refused download no longer stops the sync');
		assert.equal(r.newCount, 1, 'the chat is still saved');
		assert.equal(r.pendingAssets, 2);
		assert.equal(g.assetRetries?.[GONE]?.reason, 'download unavailable', 'a deleted upload says so');
		assert.match(g.assetRetries?.[REFUSED]?.reason ?? '', /file download answered 415, will retry/, 'the refused download waits for its retry');
	} finally {
		testHooks.requestUrl = null;
		GptApi.connect = connect;
	}
	console.log('Refused download and gone file passed: a 415/500 on a download skips only that file (401 and a chat 500 still stop), file_not_found = download unavailable, the sync goes on.');
}

/**
 * Issue #133: a chat chatgpt.com answers with 404 `conversation_deleted` (`can_retry: false`)
 * is skipped, named in the log and the error log, its saved note and raw file are kept, the same
 * revision is not asked for again, and the sync goes on. A plain 404 on a chat still stops.
 */
async function testDeletedChatSkipped() {
	const goneId = '6b1187a6-7ffc-83e8-b090-3f60e09157a6';
	const goodId = '11111111-2222-4333-8444-555555555555';
	const deleted = (cid: string) => answerOf(404, { 'content-type': 'application/json' }, JSON.stringify({ detail: { message: 'Conversation has been deleted. Start a new chat.', code: 'conversation_deleted', can_retry: false, conversation_id: cid } }));
	const chatOf = (cid: string, title: string, text: string) => ({
		conversation_id: cid, title, create_time: 1793955600, update_time: 1793955600, gizmo_id: null,
		messages: [{ id: 'a1', author: { role: 'assistant' }, create_time: 1793955610, content: { content_type: 'text', parts: [text] } }],
		page_info: { has_previous_page: false },
	});

	// The API: conversation_deleted is its own error; any other 404 on a chat still stops.
	const api = signedInApi();
	let answer = deleted(goneId);
	testHooks.requestUrl = async () => answer;
	try {
		await assert.rejects(api.get(api.chatPath(goneId)), (e: unknown) => e instanceof ChatDeletedError && e.chatId === goneId, 'conversation_deleted = the chat is gone');
		await assert.rejects(api.get(api.olderPath(goneId, 'message-1')), (e: unknown) => e instanceof ChatDeletedError, 'also for an older part');
		answer = answerOf(404, { 'content-type': 'application/json' }, '{"detail":"Not Found"}');
		await assert.rejects(api.get(api.chatPath(goneId)), (e: unknown) => e instanceof StopError && !(e instanceof ChatDeletedError), 'a plain 404 on a chat still stops');
		answer = answerOf(404, { 'content-type': 'application/json' }, JSON.stringify({ detail: { code: 'conversation_deleted', can_retry: true } }));
		await assert.rejects(api.get(api.chatPath(goneId)), (e: unknown) => e instanceof StopError && !(e instanceof ChatDeletedError), 'can_retry: true is not "gone for good"');
	} finally {
		testHooks.requestUrl = null;
	}

	// Through the sync.
	const h = harness();
	const web = h.settings.chatgpt[0]!.web;
	h.settings.maxChatsPerRun = 0;
	let goneDate = date;
	let goodDate = date;
	let goneDeleted = false;
	const chatAsks: string[] = [];
	testHooks.requestUrl = async (r) => {
		const cid = new URL(r.url).pathname.split('/')[3]!;
		chatAsks.push(cid);
		if (cid === goneId) return goneDeleted ? deleted(goneId) : answerOf(200, { 'content-type': 'application/json' }, JSON.stringify(chatOf(goneId, 'Gone', 'Kept words.')));
		if (cid === goodId) return answerOf(200, { 'content-type': 'application/json' }, JSON.stringify(chatOf(goodId, 'Good', `Good at ${goodDate}`)));
		throw new Error('Unexpected request ' + r.url);
	};
	const connect = GptApi.connect;
	const real = signedInApi();
	GptApi.connect = async () => Object.assign(signedInApi(), {
		inventoryKey: 'account:deleted-chat-test',
		listPath: (offset: number, tpp: boolean, archived: boolean, pinned = false) => 'list:' + [offset, tpp, archived].join(':') + (pinned ? ':pinned' : ''),
		projectPagePath: (cursor?: string) => 'projects:' + (cursor ?? ''),
		get: async (path: string) => {
			// Gone is listed first (newest), so the good chat comes after it.
			if (path === 'list:0:false:false') return raw({ items: [{ id: goneId, title: 'Gone', create_time: date, update_time: goneDate, gizmo_id: null }, { id: goodId, title: 'Good', create_time: date, update_time: goodDate, gizmo_id: null }], offset: 0, total: 2 });
			if (path.startsWith('list:')) return raw({ items: [], offset: 0, total: 0 });
			if (path.startsWith('projects:')) return raw({ items: [] });
			return real.get(path);
		},
	});
	try {
		const first = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.equal(first.stopped, undefined, first.stopped);
		assert.equal(first.newCount, 2);
		const keptMd = h.read(web.index[goneId]!.md);
		const keptJson = h.read(web.index[goneId]!.json);
		assert(keptMd.includes('Kept words.'));

		// Deleted on chatgpt.com while the list still shows a newer revision of it.
		goneDeleted = true;
		goneDate = '2026-12-03T20:00:00Z';
		goodDate = '2026-12-03T19:00:00Z';
		chatAsks.length = 0;
		const second = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.equal(second.stopped, undefined, 'a deleted chat does not stop the sync');
		assert.deepEqual(second.deletedChats, ['Gone'], 'named as deleted');
		assert.equal(second.changedCount, 1, 'the chat after it is still saved');
		assert(h.read(web.index[goodId]!.md).includes(`Good at ${goodDate}`));
		assert.deepEqual(chatAsks, [goneId, goodId], 'asked once, not retried in the run');
		assert.equal(h.read(web.index[goneId]!.md), keptMd, 'the saved note is kept as it was');
		assert.equal(h.read(web.index[goneId]!.json), keptJson, 'and its raw file');
		assert.equal(web.index[goneId]!.updated_at, date, 'the index still holds the saved revision');
		const log = h.read('Logs/sync.md');
		assert.match(log, /deleted on chatgpt\.com, skipped \(saved copy kept\): Gone/, log);

		// The next run does not ask for the same revision again.
		chatAsks.length = 0;
		const third = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.equal(third.stopped, undefined);
		assert.deepEqual(chatAsks, [], 'the deleted revision is not asked for again');
		assert.deepEqual(third.deletedChats, []);

		// A newer revision in the list (restored on chatgpt.com) is asked for again and saved.
		goneDeleted = false;
		goneDate = '2026-12-04T08:00:00Z';
		const fourth = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.equal(fourth.stopped, undefined);
		assert.deepEqual(chatAsks, [goneId], 'a new revision is tried again');
		assert.equal(fourth.changedCount, 1);
		assert.equal(web.deletedChats?.[goneId], undefined, 'forgotten once it loads again');
	} finally {
		testHooks.requestUrl = null;
		GptApi.connect = connect;
	}
	console.log('Deleted chat passed: conversation_deleted skips that chat (named, saved copy kept, same revision not asked again), the sync goes on; a plain 404 still stops.');
}

/**
 * Seen 2026-11-27: chatgpt.com serves some older photos only as a resized copy (3172335 bytes
 * stated, 823189 served), so they waited with "size mismatch" for ever. Now a photo whose answer
 * is a real image is saved at the served size; a "photo" that is not an image, and any other
 * file of the wrong size, are still skipped as "size mismatch".
 */
async function testResizedPhotoSaved() {
	const h = harness();
	const g = h.settings.chatgpt[0]!.web;
	g.downloadFiles = true;
	const PHOTO = 'file_00000000cccc8210ad8d881a71cbbd2c';
	const FAKE = 'file_00000000dddd8210ad8d881a71cbbd2c';
	const DOC = 'file_00000000eeee8210ad8d881a71cbbd2c';
	const link = (f: string) => `https://chatgpt.com/backend-api/estuary/content?id=${f}&ts=1&p=fs&cid=1&sig=abc&v=0`;
	const resized = 'GIF89a resized copy';
	const chat = {
		conversation_id: id, title: 'Photos', create_time: 1793955600, update_time: 1793955600, gizmo_id: null,
		messages: [{
			id: 'message-user', author: { role: 'user' }, content: { content_type: 'text', parts: ['Three files.'] },
			metadata: { attachments: [
				{ id: PHOTO, name: 'photo.gif', size: 3172335, mime_type: 'image/gif' },
				{ id: FAKE, name: 'fake.png', size: 3172335, mime_type: 'image/png' },
				{ id: DOC, name: 'notes.pdf', size: 3172335, mime_type: 'application/pdf' },
			] },
		}, message('message-answer', 'Seen.')],
		page_info: { has_previous_page: false },
	};
	testHooks.requestUrl = async (r) => {
		const url = new URL(r.url);
		for (const f of [PHOTO, FAKE, DOC]) {
			if (url.pathname === `/backend-api/files/download/${f}`) return answerOf(200, { 'content-type': 'application/json' }, JSON.stringify({ status: 'success', download_url: link(f), file_size_bytes: 3172335 }));
			if (r.url === link(f)) return answerOf(200, { 'content-type': 'application/octet-stream' }, f === PHOTO ? resized : 'not an image at all');
		}
		throw new Error('Unexpected request ' + r.url);
	};
	const connect = GptApi.connect;
	GptApi.connect = async () => Object.assign(signedInApi(), {
		inventoryKey: 'account:resized-photo-test',
		listPath: (offset: number, tpp: boolean, archived: boolean, pinned = false) => 'list:' + [offset, tpp, archived].join(':') + (pinned ? ':pinned' : ''),
		projectPagePath: (cursor?: string) => 'projects:' + (cursor ?? ''),
		chatPath: () => 'chat',
		get: async (path: string) => {
			if (path === 'list:0:false:true') return raw({ items: [{ id, title: 'Photos', create_time: date, update_time: date, gizmo_id: null }], offset: 0, total: 1 });
			if (path.startsWith('list:')) return raw({ items: [], offset: 0, total: 0 });
			if (path.startsWith('projects:')) return raw({ items: [] });
			if (path === 'chat') return raw(chat);
			throw new Error('Unexpected request ' + path);
		},
	});
	try {
		const r = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.equal(r.stopped, undefined);
		assert.equal(r.filesSaved, 1, 'only the real (resized) photo is saved');
		assert.match(g.fileIndex[PHOTO] ?? '', /photo\.gif$/, 'the resized photo is saved under its name');
		assert.equal(h.read(g.fileIndex[PHOTO]!), resized, 'with exactly the bytes chatgpt.com sent');
		assert.equal(g.assetRetries?.[PHOTO], undefined, 'it no longer waits');
		assert.equal(g.assetRetries?.[FAKE]?.reason, 'size mismatch', 'a "photo" that is not an image still waits');
		assert.equal(g.assetRetries?.[DOC]?.reason, 'size mismatch', 'any other file of the wrong size still waits');
	} finally {
		testHooks.requestUrl = null;
		GptApi.connect = connect;
	}
	console.log('Resized photo passed: a real image of another size is saved; a fake image and other files of the wrong size still wait.');
}

/** "Any connected browser" passes over a browser another account (any provider) picked; names follow the User-Agent, a chosen name stays. */
function testPluginBrowserWiring() {
	const expect = (label: string, ok: boolean, detail?: unknown) => assert(ok, `${label} ${String(detail ?? "")}`);
	const { settings } = normalizeSettings({
		claude: [{ id: 'c-work', label: 'Work', web: { loginMethod: 'browser', linkBrowser: 'edge-01' } }, { id: 'c-home', label: 'Home', web: { loginMethod: 'browser' } }],
		gemini: [{ id: 'g-home', label: 'Google', web: { loginMethod: 'browser' } }],
	});
	let linked = ['edge-01', 'chrome-01'];
	const local = new Map<string, unknown>();
	const plugin = Object.assign(new AIChatBridge(), {
		settings,
		app: { loadLocalStorage: (k: string) => local.get(k) ?? null, saveLocalStorage: (k: string, v: unknown) => void local.set(k, structuredClone(v)) },
	});
	Object.defineProperty(plugin, 'browserLink', { value: { server: { linkedBrowsers: () => linked } } });
	expect('plugin wiring: an account\'s own browser wins', plugin.linkBrowserFor({ provider: 'claude', id: 'c-work' }) === 'edge-01');
	expect('plugin wiring: "Any connected browser" passes over the browser another account picked', plugin.linkBrowserFor({ provider: 'claude', id: 'c-home' }) === 'chrome-01', plugin.linkBrowserFor({ provider: 'claude', id: 'c-home' }));
	expect('plugin wiring: a pick by a Claude account also counts for a Gemini account', plugin.linkBrowserFor({ provider: 'gemini', id: 'g-home' }) === 'chrome-01');
	linked = ['edge-01'];
	expect('plugin wiring: with only the picked browser connected, "Any" takes whichever is there', plugin.linkBrowserFor({ provider: 'claude', id: 'c-home' }) === undefined);

	const nameByKind = (b: string, k: string | undefined) => (plugin as unknown as { nameByKind(b: string, k: string | undefined): void }).nameByKind(b, k);
	plugin.setBrowserName('edge-01', 'Browser 1');
	nameByKind('edge-01', 'Edge');
	plugin.setBrowserName('chrome-01', 'Chrome');
	plugin.setBrowserName('chrome-02', 'Browser 3');
	nameByKind('chrome-02', 'Chrome');
	plugin.setBrowserName('work-01', 'Work profile');
	nameByKind('work-01', 'Chrome');
	nameByKind('new-01', undefined);
	const names = plugin.browserNames();
	expect('browser names (plugin): a made-up name becomes the browser\'s kind', names['edge-01'] === 'Edge', names['edge-01']);
	expect('browser names (plugin): a second browser of a kind gets a number', names['chrome-02'] === 'Chrome 2', names['chrome-02']);
	expect('browser names (plugin): a name you chose is never replaced', names['work-01'] === 'Work profile', names['work-01']);
	expect('browser names (plugin): no kind, no name made up', !('new-01' in names));
	plugin.setBrowserName('edge-01', '   ');
	expect('browser names (plugin): Rename to blanks keeps the old name', plugin.browserNames()['edge-01'] === 'Edge');

	// Audit 2026-11-30 (0.56.2): a name typed in the pairing window is used, unless it is made up
	// or another browser's; then the browser's kind names it when it connects.
	const namePaired = (b: string, typed: string) => {
		plugin.pendingBrowserName = typed;
		(plugin as unknown as { namePairedBrowser(b: string): void }).namePairedBrowser(b);
	};
	namePaired('typed-01', 'Laptop Firefox');
	namePaired('typed-02', 'Browser 7');
	namePaired('typed-03', 'edge');
	const typed = plugin.browserNames();
	expect('browser names (plugin): a name typed when pairing is used', typed['typed-01'] === 'Laptop Firefox', typed['typed-01']);
	expect('browser names (plugin): a made-up or taken name typed when pairing is not used', typed['typed-02'] !== 'Browser 7' && typed['typed-03'] !== 'edge' && plugin.pendingBrowserName === null, JSON.stringify(typed));
}


/** Login check (FEATURES section 5, "Login check, every Claude, ChatGPT and Gemini account"), driven through runGptSync: added by audit 2026-11-27. */
async function testLoginCheckSync() {
	const chatId = '22222222-3333-4444-5555-666666666666';
	const chat = {
		conversation_id: chatId, title: 'Mine', create_time: 1793955600, update_time: 1793955600, gizmo_id: null,
		messages: [
			{ id: 'u1', author: { role: 'user' }, create_time: 1793955600, content: { content_type: 'text', parts: ['Hello'] } },
			{ id: 'a1', author: { role: 'assistant' }, create_time: 1793955610, content: { content_type: 'text', parts: ['Hi'] }, recipient: 'all', channel: 'final' },
		],
		page_info: { has_previous_page: false },
	};
	let who = 'account:login-home';
	const h = harness();
	const connect = GptApi.connect;
	GptApi.connect = async () => ({
		inventoryKey: who,
		listPath: (offset: number, tpp: boolean, archived: boolean, pinned = false) => 'list:' + [offset, tpp, archived].join(':') + (pinned ? ':pinned' : ''),
		projectPagePath: (cursor?: string) => 'projects:' + (cursor ?? ''),
		chatPath: (id: string) => 'chat:' + id,
		olderPath: () => 'older',
		redact: (value: string) => value,
		get: async (path: string) => {
			if (path === 'list:0:false:false') return raw({ items: [{ id: chatId, title: 'Mine', create_time: date, update_time: date, gizmo_id: null }], offset: 0, total: 1 });
			if (path.startsWith('list:')) return raw({ items: [], offset: 0, total: 0 });
			if (path.startsWith('projects:')) return raw({ items: [] });
			if (path === 'chat:' + chatId) return raw(chat);
			throw new Error('Unexpected request ' + path);
		},
	} as unknown as GptApi);
	try {
		const web = h.settings.chatgpt[0]!.web;
		h.settings.maxChatsPerRun = 0;
		const first = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.equal(first.stopped, undefined, 'the first sync takes the login it finds');
		assert.equal(web.loginUser, 'account:login-home', 'the first login is remembered');
		assert.equal(first.newCount, 1);

		// Someone logs the login window in to another ChatGPT account: nothing of it is saved here.
		who = 'account:login-work';
		const filesBefore = h.entries.size;
		const other = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert((other.stopped ?? '').includes('this account belongs to'), `another login stops the sync: ${other.stopped}`);
		assert.equal(other.newCount, 0, 'nothing of the other login is saved');
		assert.equal(h.entries.size, filesBefore, 'no file written');
		assert.equal(web.loginUser, 'account:login-home', 'the remembered login stays');

		// "Accept this login" forgets it; the next sync takes the new one.
		forgetLogin(web);
		const accepted = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.equal(accepted.stopped, undefined, 'after Accept this login the sync runs');
		assert.equal(web.loginUser, 'account:login-work');
	} finally {
		GptApi.connect = connect;
	}
	console.log('Login check passed: ChatGPT remembers its first login, stops on another one without saving, and takes a new one after Accept this login.');
}

/** ChatGPT pinned (FEATURES section 7, "ChatGPT pinned"): a pinned chat's note gets `pinned: true`; an unpin removes it on the next sync. Added by audit 2026-11-27 (removing the property passed every suite). */
async function testPinnedProperty() {
	const chatId = '33333333-4444-5555-6666-777777777777';
	const chat = {
		conversation_id: chatId, title: 'Pinned one', create_time: 1793955600, update_time: 1793955600, gizmo_id: null,
		messages: [
			{ id: 'u1', author: { role: 'user' }, create_time: 1793955600, content: { content_type: 'text', parts: ['Keep this'] } },
			{ id: 'a1', author: { role: 'assistant' }, create_time: 1793955610, content: { content_type: 'text', parts: ['Kept'] }, recipient: 'all', channel: 'final' },
		],
		page_info: { has_previous_page: false },
	};
	let pinned = true;
	const row = { id: chatId, title: 'Pinned one', create_time: date, update_time: date, gizmo_id: null };
	const h = harness();
	const connect = GptApi.connect;
	GptApi.connect = async () => ({
		inventoryKey: 'account:pinned-test',
		listPath: (offset: number, tpp: boolean, archived: boolean, pin = false) => 'list:' + [offset, tpp, archived].join(':') + (pin ? ':pinned' : ''),
		projectPagePath: (cursor?: string) => 'projects:' + (cursor ?? ''),
		chatPath: (id: string) => 'chat:' + id,
		olderPath: () => 'older',
		redact: (value: string) => value,
		get: async (path: string) => {
			if (path === 'list:0:false:false') return raw({ items: [row], offset: 0, total: 1 });
			if (path === 'list:0:false:false:pinned') return raw({ items: pinned ? [row] : [], offset: 0, total: pinned ? 1 : 0 });
			if (path.startsWith('list:')) return raw({ items: [], offset: 0, total: 0 });
			if (path.startsWith('projects:')) return raw({ items: [] });
			if (path === 'chat:' + chatId) return raw(chat);
			throw new Error('Unexpected request ' + path);
		},
	} as unknown as GptApi);
	try {
		const web = h.settings.chatgpt[0]!.web;
		h.settings.maxChatsPerRun = 0;
		const first = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.equal(first.stopped, undefined);
		const note = () => h.read(web.index[chatId]!.md);
		assert.match(note(), /^updated: .*\npinned: true$/m, 'a pinned chat\'s note has pinned: true after updated');
		pinned = false;
		const second = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.equal(second.stopped, undefined);
		assert(!note().includes('pinned:'), 'unpinned in ChatGPT: the property is gone after the next sync');
		pinned = true;
		await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.match(note(), /^pinned: true$/m, 'pinned again: the property is back');
	} finally {
		GptApi.connect = connect;
	}
	console.log('Pinned passed: a pinned ChatGPT chat is marked pinned: true, and a pin or unpin shows at the next sync.');
}

/** Audit 2026-11-30: renamed in ChatGPT = renamed in the vault (0.57.0), through ChatGPT's own sync. */
async function testProviderRename() {
	const chatId = '44444444-5555-6666-7777-888888888888';
	const chat = {
		conversation_id: chatId, title: 'First title', create_time: 1793955600, update_time: 1793955600, gizmo_id: null,
		messages: [
			{ id: 'u1', author: { role: 'user' }, create_time: 1793955600, content: { content_type: 'text', parts: ['Name me'] } },
			{ id: 'a1', author: { role: 'assistant' }, create_time: 1793955610, content: { content_type: 'text', parts: ['Named'] }, recipient: 'all', channel: 'final' },
		],
		page_info: { has_previous_page: false },
	};
	const row = { id: chatId, title: 'First title', create_time: date, update_time: date, gizmo_id: null };
	const h = harness();
	const connect = GptApi.connect;
	let chatReads = 0;
	GptApi.connect = async () => ({
		inventoryKey: 'account:rename-test',
		listPath: (offset: number, tpp: boolean, archived: boolean, pin = false) => 'list:' + [offset, tpp, archived].join(':') + (pin ? ':pinned' : ''),
		projectPagePath: (cursor?: string) => 'projects:' + (cursor ?? ''),
		chatPath: (id: string) => 'chat:' + id,
		olderPath: () => 'older',
		redact: (value: string) => value,
		get: async (path: string) => {
			if (path === 'list:0:false:false') return raw({ items: [row], offset: 0, total: 1 });
			if (path.startsWith('list:')) return raw({ items: [], offset: 0, total: 0 });
			if (path.startsWith('projects:')) return raw({ items: [] });
			if (path === 'chat:' + chatId) { chatReads++; return raw(chat); }
			throw new Error('Unexpected request ' + path);
		},
	} as unknown as GptApi);
	try {
		const account = h.settings.chatgpt[0]!;
		const web = account.web;
		h.settings.maxChatsPerRun = 0;
		const first = await runGptSync(h.plugin, account);
		assert.equal(first.stopped, undefined);
		const md = web.index[chatId]!.md;
		const json = web.index[chatId]!.json;
		assert(md.endsWith(' First title.md') && h.entries.has(md) && h.entries.has(json), md);
		// Renamed in ChatGPT, nothing else changed: the note and raw file follow, the chat is not read again.
		row.title = 'Second title';
		chat.title = 'Second title';
		const reads = chatReads;
		const second = await runGptSync(h.plugin, account);
		assert.equal(second.stopped, undefined);
		const e = web.index[chatId]!;
		assert.equal(e.md, md.replace('First title', 'Second title'), 'the note takes the new title');
		assert.equal(e.json, json.replace('First title', 'Second title'), 'the raw file takes the new title');
		assert(h.entries.has(e.md) && h.entries.has(e.json) && !h.entries.has(md) && !h.entries.has(json), 'renamed, not copied');
		assert.equal(e.title, 'Second title');
		assert.equal(chatReads, reads, 'a rename alone reads nothing again');
		assert.deepEqual(second.renamed, [e.md.split('/').pop()!.replace(/\.md$/, '')]);
		assert(h.read('Logs/sync.md').includes('1 renamed after the chat'), 'the log says so');

		// Renamed again, synced on the other computer first: here the files arrive under the new
		// name (a delete plus a new file) while this history keeps the old one. Found by chat ID.
		const app = h.plugin.app as unknown as { vault: { getFiles: () => TFile[] }; metadataCache: unknown };
		const paths = () => [...h.entries.values()].filter((f) => f instanceof TFile).map((f) => f.path);
		Object.assign(app.vault, { getFiles: () => listFiles(paths()) });
		app.metadataCache = metadataOver(paths, (p) => (h.contents.has(p) ? h.read(p) : ''));
		const third = { md: e.md.replace('Second title', 'Third title'), json: e.json.replace('Second title', 'Third title') };
		for (const [from, to] of [[e.md, third.md], [e.json, third.json]] as const) {
			const text = h.read(from).split('Second title').join('Third title');
			h.entries.delete(from);
			h.contents.delete(from);
			await h.plugin.app.vault.create(to, text);
		}
		row.title = 'Third title';
		chat.title = 'Third title';
		const fourth = await runGptSync(h.plugin, account);
		assert.equal(fourth.stopped, undefined);
		assert.equal(web.index[chatId]!.md, third.md, 'found by chat ID under the name the other computer gave it');
		assert.equal(web.index[chatId]!.json, third.json, 'its raw file too');
		assert.equal(fourth.relinked, 1);
		assert(!fourth.restored.length && paths().filter((p) => p.endsWith('.md') && p !== 'Logs/sync.md').length === 1, 'nothing restored, no second note');
		// Titles are looked at after the look-up, as for the other providers: the new title is
		// remembered at this same sync, and the note already has that name, so nothing is renamed.
		assert.equal(web.index[chatId]!.title, 'Third title', 'the new title is remembered at the same sync');
		assert(!fourth.renamed?.length && !fourth.renameFailed?.length, 'nothing renamed or failed');
		const fifth = await runGptSync(h.plugin, account);
		assert.equal(web.index[chatId]!.title, 'Third title');
		assert(!fifth.renamed?.length && web.index[chatId]!.md === third.md && h.entries.has(third.md), 'nothing renamed again');
	} finally {
		GptApi.connect = connect;
	}
	console.log('Provider rename passed: a chat renamed in ChatGPT renames its note and raw file at the next sync.');
}

async function testAdoptSaved() {
	// Adopt (adopt.ts): the notes are in the vault, the history is not (a backup copied into a
	// vault, a new computer, a history file that did not travel with the vault).
	const chatId = '55555555-6666-7777-8888-999999999999';
	const chat = {
		conversation_id: chatId, title: 'Kept chat', create_time: 1793955600, update_time: 1793955600, gizmo_id: null,
		messages: [
			{ id: 'u1', author: { role: 'user' }, create_time: 1793955600, content: { content_type: 'text', parts: ['Keep me'] } },
			{ id: 'a1', author: { role: 'assistant' }, create_time: 1793955610, content: { content_type: 'text', parts: ['Kept'] }, recipient: 'all', channel: 'final' },
		],
		page_info: { has_previous_page: false },
	};
	const row = { id: chatId, title: 'Kept chat', create_time: date, update_time: date, gizmo_id: null };
	const h = harness();
	const connect = GptApi.connect;
	let chatReads = 0;
	GptApi.connect = async () => ({
		inventoryKey: 'account:adopt-test',
		listPath: (offset: number, tpp: boolean, archived: boolean, pin = false) => 'list:' + [offset, tpp, archived].join(':') + (pin ? ':pinned' : ''),
		projectPagePath: (cursor?: string) => 'projects:' + (cursor ?? ''),
		chatPath: (id: string) => 'chat:' + id,
		olderPath: () => 'older',
		redact: (value: string) => value,
		get: async (path: string) => {
			if (path === 'list:0:false:false') return raw({ items: [row], offset: 0, total: 1 });
			if (path.startsWith('list:')) return raw({ items: [], offset: 0, total: 0 });
			if (path.startsWith('projects:')) return raw({ items: [] });
			if (path === 'chat:' + chatId) { chatReads++; return raw(chat); }
			throw new Error('Unexpected request ' + path);
		},
	} as unknown as GptApi);
	try {
		const account = h.settings.chatgpt[0]!;
		const web = account.web;
		h.settings.maxChatsPerRun = 0;
		const app = h.plugin.app as unknown as { vault: { getFiles: () => TFile[] }; metadataCache: unknown };
		const paths = () => [...h.entries.values()].filter((f) => f instanceof TFile).map((f) => f.path);
		Object.assign(app.vault, { getFiles: () => listFiles(paths()) });
		app.metadataCache = metadataOver(paths, (p) => (h.contents.has(p) ? h.read(p) : ''));
		const first = await runGptSync(h.plugin, account);
		assert.equal(first.stopped, undefined);
		const { md, json } = web.index[chatId]!;
		const forget = () => {
			web.index = {};
			web.fileIndex = {};
			delete web.inventories;
			delete web.chatProgress;
			web.pendingCaptures = {};
		};
		const vaultNow = () => paths().filter((p) => p !== 'Logs/sync.md').sort().join(' | ');

		forget();
		const before = vaultNow();
		const noteBefore = h.read(md);
		const reads = chatReads;
		const adopted = await runGptSync(h.plugin, account);
		assert.equal(adopted.stopped, undefined);
		assert.equal(adopted.adopted, 1, 'the chat is taken over by its chat ID');
		assert.equal(web.index[chatId]?.md, md);
		assert.equal(web.index[chatId]?.json, json);
		assert.equal(web.index[chatId]?.updated_at, date, 'it counts as the version ChatGPT lists');
		assert.equal(chatReads, reads, 'an adopted chat is not downloaded again');
		assert.equal(adopted.newCount + adopted.changedCount, 0);
		assert.equal(adopted.restored.length, 0);
		assert.equal(vaultNow(), before, 'nothing is saved a second time');
		assert.equal(h.read(md), noteBefore, 'the note is not rewritten');
		assert(h.read('Logs/sync.md').includes('1 already in this vault (taken over, not saved again)'), 'the log says so');
		const quiet = await runGptSync(h.plugin, account);
		assert.equal(quiet.adopted ?? 0, 0, 'the next sync has nothing to adopt');
		assert.equal(chatReads, reads);
		// Added by audit 2026-12-11: ChatGPT's list names a chat's time finer than the note does;
		// within the same second it is the same version, so nothing is downloaded.
		forget();
		row.update_time = '2026-11-06T09:00:00.400Z';
		const fine = await runGptSync(h.plugin, account);
		assert.equal(fine.adopted, 1);
		assert.equal(fine.newCount + fine.changedCount, 0, 'a list time within the same second is the same version');
		assert.equal(chatReads, reads, 'and the chat is not downloaded again');
		row.update_time = date;
		assert.equal(chatReads, reads);

		// The chat went on in ChatGPT since the backup: its own note is updated, no second note.
		forget();
		chat.update_time = 1794042000;
		chat.messages.push({ id: 'u2', author: { role: 'user' }, create_time: 1794042000, content: { content_type: 'text', parts: ['Asked after the backup'] } });
		row.update_time = '2026-11-07T09:00:00Z';
		const changed = await runGptSync(h.plugin, account);
		assert.equal(changed.stopped, undefined);
		assert.equal(changed.adopted, 1);
		assert.equal(changed.changedCount, 1, 'a chat that changed since is an update, not a new chat');
		assert.equal(changed.newCount, 0);
		assert.equal(web.index[chatId]?.md, md, 'written into its own note');
		assert(h.read(md).includes('Asked after the backup'));
		assert.equal(paths().filter((p) => p.endsWith('.md') && p !== 'Logs/sync.md' && h.read(p).includes(chatId)).length, 1, 'still one note');
	} finally {
		GptApi.connect = connect;
	}
	console.log('Adopt passed: a ChatGPT chat whose note is in the vault without its history is taken over by chat ID, not downloaded or saved again; a changed one is updated in its own note.');
}

async function testAdoptNexusDotName() {
	// Seen live (Obsidian 1.15.1 stopped the sync): a Nexus note named after a title ending in "."
	// ("Painted..md"). The first raw file, and so the chat's file folders, take a safe name.
	const chatId = '88888888-6666-7777-8888-999999999999';
	const chat = {
		conversation_id: chatId, title: 'Painted.', create_time: 1793955600, update_time: 1794042000, gizmo_id: null,
		messages: [{ id: 'u1', author: { role: 'user' }, create_time: 1793955600, content: { content_type: 'text', parts: ['Paint a dino'] } }],
		page_info: { has_previous_page: false },
	};
	const row = { id: chatId, title: 'Painted.', create_time: date, update_time: '2026-11-07T09:00:00Z', gizmo_id: null };
	const md = 'Nexus/Conversations/chatgpt/2026/11/Painted..md';
	const h = harness();
	const connect = GptApi.connect;
	GptApi.connect = async () => ({
		inventoryKey: 'account:nexus-dot',
		listPath: (offset: number, tpp: boolean, archived: boolean, pin = false) => 'list:' + [offset, tpp, archived].join(':') + (pin ? ':pinned' : ''),
		projectPagePath: (cursor?: string) => 'projects:' + (cursor ?? ''),
		chatPath: (id: string) => 'chat:' + id,
		olderPath: () => 'older',
		redact: (value: string) => value,
		get: async (path: string) => {
			if (path === 'list:0:false:false') return raw({ items: [row], offset: 0, total: 1 });
			if (path.startsWith('list:')) return raw({ items: [], offset: 0, total: 0 });
			if (path.startsWith('projects:')) return raw({ items: [] });
			if (path === 'chat:' + chatId) return raw(chat);
			throw new Error('Unexpected request ' + path);
		},
	} as unknown as GptApi);
	try {
		const account = h.settings.chatgpt[0]!;
		h.settings.maxChatsPerRun = 0;
		const app = h.plugin.app as unknown as { vault: { getFiles: () => TFile[]; create: (p: string, t: string) => Promise<TFile> }; metadataCache: unknown };
		const paths = () => [...h.entries.values()].filter((f) => f instanceof TFile).map((f) => f.path);
		Object.assign(app.vault, { getFiles: () => listFiles(paths()) });
		app.metadataCache = metadataOver(paths, (p) => (h.contents.has(p) ? h.read(p) : ''));
		await app.vault.create(md, `---\nnexus: nexus-ai-chat-importer\nprovider: chatgpt\nconversation_id: ${chatId}\nupdate_time: 2026-11-06T09:00:00.000Z\n---\n\n# Painted.\n`);
		const r = await runGptSync(h.plugin, account);
		assert.equal(r.stopped, undefined);
		assert.equal(r.changedCount, 1);
		const json = account.web.index[chatId]!.json;
		assert(json.endsWith('/Painted.json'), `the first raw file has a safe name: ${json}`);
		assert.equal(account.web.index[chatId]!.md, md, 'the note keeps its own name');
		const bad = [...h.entries.keys()].filter((p) => p !== md && !p.includes('(my edits ') && p.split('/').some((part) => /[. ]$/.test(part.replace(/\.(md|json)$/, '')) && part !== md.split('/').pop()));
		assert.deepEqual(bad, [], 'no file or folder named after it ends with a dot');
	} finally {
		GptApi.connect = connect;
	}
	console.log('Adopt Nexus (dot name) passed: a Nexus note whose name ends with a dot gets a raw file with a safe name.');
}

async function testAdoptNexus() {
	// Issue #173: notes Nexus AI Chat Importer made (conversation_id:, no raw file) are taken over
	// where they lie, by chat ID; an unchanged chat is never fetched, a changed one updates its own note.
	const chatId = '77777777-6666-7777-8888-999999999999';
	const chat = {
		conversation_id: chatId, title: 'Old chat', create_time: 1793955600, update_time: 1793955600, gizmo_id: null,
		messages: [
			{ id: 'u1', author: { role: 'user' }, create_time: 1793955600, content: { content_type: 'text', parts: ['From the export'] } },
			{ id: 'a1', author: { role: 'assistant' }, create_time: 1793955610, content: { content_type: 'text', parts: ['Imported'] }, recipient: 'all', channel: 'final' },
		],
		page_info: { has_previous_page: false },
	};
	const row = { id: chatId, title: 'Old chat', create_time: date, update_time: date, gizmo_id: null };
	// Dated, as Nexus names notes with its date prefix on: the name title-follow would rename.
	const md = 'Nexus/Conversations/chatgpt/2026/11/2026-11-06 Old chat.md';
	const nexusNote = (id: string, mark = 'nexus: nexus-ai-chat-importer\n') =>
		`---\n${mark}plugin_version: "1.7.0"\nprovider: chatgpt\naliases: Old chat\nconversation_id: ${id}\ncreate_time: 2026-11-06T09:00:00.000Z\nupdate_time: 2026-11-06T09:00:00.000Z\nmodels:\n  - "gpt-6"\nrating: 5\n---\n\n# Old chat\n\nMy own words from the Nexus layout. See [[Nexus/Attachments/chatgpt/images/pic.png]]\n`;
	const h = harness();
	const connect = GptApi.connect;
	let chatReads = 0;
	GptApi.connect = async () => ({
		inventoryKey: 'account:nexus-test',
		listPath: (offset: number, tpp: boolean, archived: boolean, pin = false) => 'list:' + [offset, tpp, archived].join(':') + (pin ? ':pinned' : ''),
		projectPagePath: (cursor?: string) => 'projects:' + (cursor ?? ''),
		chatPath: (id: string) => 'chat:' + id,
		olderPath: () => 'older',
		redact: (value: string) => value,
		get: async (path: string) => {
			if (path === 'list:0:false:false') return raw({ items: [row], offset: 0, total: 1 });
			if (path.startsWith('list:')) return raw({ items: [], offset: 0, total: 0 });
			if (path.startsWith('projects:')) return raw({ items: [] });
			if (path === 'chat:' + chatId) { chatReads++; return raw(chat); }
			throw new Error('Unexpected request ' + path);
		},
	} as unknown as GptApi);
	try {
		const account = h.settings.chatgpt[0]!;
		const web = account.web;
		h.settings.maxChatsPerRun = 0;
		const app = h.plugin.app as unknown as { vault: { getFiles: () => TFile[]; create: (p: string, t: string) => Promise<TFile> }; metadataCache: unknown };
		const paths = () => [...h.entries.values()].filter((f) => f instanceof TFile).map((f) => f.path);
		Object.assign(app.vault, { getFiles: () => listFiles(paths()) });
		app.metadataCache = metadataOver(paths, (p) => (h.contents.has(p) ? h.read(p) : ''));
		const vaultNow = () => paths().filter((p) => p !== 'Logs/sync.md').sort().join(' | ');
		const drop = (p: string) => { h.entries.delete(p); h.contents.delete(p); };
		const forget = () => {
			web.index = {};
			web.fileIndex = {};
			delete web.inventories;
			delete web.chatProgress;
			web.pendingCaptures = {};
		};
		await app.vault.create(md, nexusNote(chatId));
		const noteBefore = h.read(md);
		const before = vaultNow();

		// Unchanged since the Nexus import: taken over, not fetched, nothing written in the vault.
		const adopted = await runGptSync(h.plugin, account);
		assert.equal(adopted.stopped, undefined);
		assert.equal(adopted.adopted, 1, 'the Nexus note is taken over by its conversation_id');
		assert.equal(web.index[chatId]?.md, md, 'at the path Nexus gave it');
		assert.equal(web.index[chatId]?.json, '', 'without a raw file');
		assert.equal(web.index[chatId]?.foreign, 'nexus');
		assert.equal(web.index[chatId]?.updated_at, date, 'it counts as the version ChatGPT lists');
		assert.equal(chatReads, 0, 'an unchanged chat is not downloaded');
		assert.equal(adopted.newCount + adopted.changedCount + adopted.restored.length, 0);
		assert.equal(vaultNow(), before, 'no file is added, moved or removed');
		assert.equal(h.read(md), noteBefore, 'the note is not rewritten');
		const quiet = await runGptSync(h.plugin, account);
		assert.equal(quiet.stopped, undefined);
		assert.equal(quiet.adopted ?? 0, 0);
		assert.equal(chatReads, 0, 'later syncs do not fetch it just to make a raw file');
		assert.equal(quiet.restored.length, 0);
		assert.equal(vaultNow(), before);
		assert.equal(h.read(md), noteBefore);

		// Nexus counts a chat as unchanged within the same minute: so does the take-over.
		forget();
		row.update_time = '2026-11-06T09:00:40.250Z';
		const minute = await runGptSync(h.plugin, account);
		assert.equal(minute.adopted, 1);
		assert.equal(chatReads, 0, 'a list time within a minute of the note is the same version');
		assert.equal(h.read(md), noteBefore);
		row.update_time = date;

		// The list shows a later time, but the chat's own time is still the note's (seen live: about 3
		// minutes apart for an unchanged chat): fetched once to check, then the note is left alone.
		forget();
		row.update_time = '2026-11-06T09:03:00Z';
		const listLater = await runGptSync(h.plugin, account);
		assert.equal(listLater.stopped, undefined);
		assert.equal(chatReads, 1, 'fetched once to compare the chat\'s own time');
		assert.equal(listLater.changedCount + listLater.newCount, 0, 'not counted as changed');
		assert.equal(h.read(md), noteBefore, 'the note is left as it is');
		assert.equal(vaultNow(), before, 'no raw file, no "(my edits …)" copy');
		assert.equal(web.index[chatId]?.json, '');
		assert.equal(web.index[chatId]?.updated_at, row.update_time, 'the list\'s time is remembered');
		assert(h.read('Logs/sync.md').includes('1 Nexus notes left as they are, the chat had not changed: [[Old chat]]'.replace('Old chat', md.split('/').pop()!.replace(/\.md$/, ''))), 'the log says so');
		const after = await runGptSync(h.plugin, account);
		assert.equal(after.stopped, undefined);
		assert.equal(chatReads, 1, 'and it is not asked for again');
		assert.equal(h.read(md), noteBefore);
		row.update_time = date;
		chatReads = 0;

		// The chat went on in ChatGPT: fetched once, its own note updated in place, the Nexus text kept as a copy.
		forget();
		chat.update_time = 1794042000;
		chat.messages.push({ id: 'u2', author: { role: 'user' }, create_time: 1794042000, content: { content_type: 'text', parts: ['Asked after the import'] } });
		row.update_time = '2026-11-07T09:00:00Z';
		const changed = await runGptSync(h.plugin, account);
		assert.equal(changed.stopped, undefined);
		assert.equal(changed.adopted, 1);
		assert.equal(chatReads, 1, 'a changed chat is fetched once');
		assert.equal(changed.changedCount, 1, 'an update, not a new chat');
		assert.equal(changed.newCount, 0);
		assert.equal(web.index[chatId]?.md, md, 'written into the Nexus note at its path');
		assert(h.read(md).includes('Asked after the import'));
		// Nexus' own properties are out of date now and go; its alias (the title) and a property you added stay.
		const props = h.read(md).split('\n---\n')[0]!;
		for (const key of ['nexus', 'plugin_version', 'provider', 'conversation_id', 'create_time', 'update_time', 'models']) {
			assert(!new RegExp(`^${key}:`, 'm').test(props), `the stale Nexus property ${key}: is gone`);
		}
		assert(/^aliases: Old chat$/m.test(props), 'the alias stays');
		assert(/^rating: 5$/m.test(props), 'a property you added stays');
		assert(new RegExp(`^uuid: ${chatId}$`, 'm').test(props), 'the note carries the plugin\'s own chat ID');
		const json = web.index[chatId]!.json;
		assert(json.endsWith('/2026-11-06 Old chat.json') && h.contents.has(json), 'it now has its first raw file, named after the note');
		const copies = paths().filter((p) => p.startsWith('Nexus/Conversations/chatgpt/2026/11/2026-11-06 Old chat (my edits '));
		assert.equal(copies.length, 1, 'the Nexus text is kept as a "(my edits …)" copy');
		assert.equal(h.read(copies[0]!), noteBefore, 'word for word');
		assert.equal(paths().filter((p) => p.endsWith('.md') && p !== 'Logs/sync.md' && !p.includes('(my edits ') && h.read(p).includes(chatId)).length, 1, 'still one note');
		assert.equal(web.index[chatId]?.foreign, 'nexus', 'it stays marked as a note that keeps its path');

		// Renamed at ChatGPT: the note keeps the path other tools link to.
		row.title = 'New title';
		const renamed = await runGptSync(h.plugin, account);
		assert.equal(renamed.stopped, undefined);
		assert.equal(web.index[chatId]?.md, md, 'not renamed after the chat');
		assert(h.contents.has(md));
		row.title = 'Old chat';

		// The Nexus note deleted while the chat is unchanged: restored at its path from ChatGPT, as any deleted note.
		const reads = chatReads;
		forget();
		for (const p of paths()) if (p !== md && p !== 'Logs/sync.md') drop(p);
		h.contents.set(md, bytes(noteBefore.replace('update_time: 2026-11-06T09:00:00.000Z', 'update_time: 2026-11-07T09:00:00.000Z')));
		const again = await runGptSync(h.plugin, account);
		assert.equal(again.adopted, 1);
		assert.equal(chatReads, reads, 'an up-to-date Nexus note is not fetched');
		drop(md);
		const restored = await runGptSync(h.plugin, account);
		assert.equal(restored.stopped, undefined);
		assert.equal(chatReads, reads + 1, 'a deleted note is fetched again');
		assert(h.contents.has(md) && h.read(md).includes('Asked after the import'), 'and written at its own path');

		// A note with conversation_id: but without Nexus' mark is not taken for the chat.
		forget();
		for (const p of paths()) if (p !== 'Logs/sync.md') drop(p);
		await app.vault.create(md, nexusNote(chatId, ''));
		const unmarked = await runGptSync(h.plugin, account);
		assert.equal(unmarked.adopted ?? 0, 0, 'no Nexus mark: not taken over');
		assert.equal(unmarked.newCount, 1, 'saved like new, as before');
		assert.notEqual(web.index[chatId]?.md, md);
		assert.equal(h.read(md), nexusNote(chatId, ''), 'and the unmarked note is left alone');

		// Both a plugin note and a Nexus note of the chat (a vault that held both): the plugin's own
		// note is taken over, even when the Nexus note has the shorter name, and the Nexus note is left alone.
		const own = { ...web.index[chatId]! };
		const shortNexus = 'N/Old chat.md';
		await app.vault.create(shortNexus, nexusNote(chatId));
		forget();
		const both = await runGptSync(h.plugin, account);
		assert.equal(both.adopted, 1);
		assert.equal(web.index[chatId]?.md, own.md, 'the plugin\'s own note wins over a Nexus note');
		assert.equal(web.index[chatId]?.json, own.json);
		assert.equal(web.index[chatId]?.foreign, undefined);
		assert.equal(h.read(shortNexus), nexusNote(chatId));

		// Archive filing and a chat-folder move leave a Nexus note where it lies (the paths other tools link to).
		const folder = 'Nexus/Conversations/chatgpt/2026/11';
		// Once changed, it has a raw file: the move would no longer be blocked by a missing one.
		await app.vault.create('Raw/2026-11-06 Old chat.json', '{}');
		const nexus = { updated_at: date, json: 'Raw/2026-11-06 Old chat.json', md, synced: date, foreign: 'nexus' as const };
		const report = emptyArchiveReport();
		await moveArchivedChats(h.plugin, web, [{ entry: nexus, name: 'Old chat', filing: { base: 'Nexus', root: 'Nexus/Archived', projectSubfolders: false, active: { md: folder, raw: folder } } }], () => {}, report, true);
		assert.equal(report.moved, 0, 'archive filing does not move a Nexus note');
		assert.deepEqual([report.skipped, report.failed], [[], []], 'nor names it as skipped every sync');
		assert.equal(nexus.md, md);
		assert(h.contents.has(md));
		const plan = planChatFolderMove(h.settings, { folder: 'Nexus', setFolder: () => {}, entries: () => [nexus] }, 'Elsewhere');
		assert.equal(plan.chats.length, 0, 'a chat-folder move leaves a Nexus note out');
		assert.equal(plan.moves.length, 0);
	} finally {
		GptApi.connect = connect;
	}
	console.log('Adopt Nexus passed: Nexus AI Chat Importer notes are taken over by conversation_id at their own path; unchanged chats are never fetched, a changed one updates its own note (Nexus text kept as a copy), never renamed; a deleted one is restored; an unmarked note is not taken.');
}

async function testQuietVaultWait() {
	// Quiet vault (FEATURES.md section 11; main.ts `guarded` -> `untilVaultQuiet`). Added by audit
	// 2026-12-11: the ledger said "the wiring in main.ts is not covered by a test". The real plugin
	// is loaded over the fake vault; files "arrive" through the vault events it registered.
	const originalWindow = globalThis.window;
	const realNow = Date.now;
	const connect = GptApi.connect;
	let now = realNow();
	let calls = 0;
	let serial = 0;
	let status = '';
	const timers = new Map<number, { due: number; callback: () => void }>();
	const h = harness();
	let persisted = structuredClone(h.settings);
	persisted.syncOnStartup = false;
	persisted.intervalMinutes = 0;
	/** Every handler the plugin registered per vault event (it watches renames for two reasons). */
	const handlers = new Map<string, ((file: { path: string }, oldPath: string) => void)[]>();
	const settle = async () => {
		for (let n = 0; n < 25; n++) await new Promise((resolve) => setTimeout(resolve, 0));
	};
	/** Moves the clock on, running every timer that falls due on the way. */
	const advance = async (ms: number) => {
		const end = now + ms;
		for (;;) {
			const next = [...timers.entries()].filter(([, timer]) => timer.due <= end).sort((a, b) => a[1].due - b[1].due)[0];
			if (!next) break;
			now = Math.max(now, next[1].due);
			timers.delete(next[0]);
			next[1].callback();
			await settle();
		}
		now = end;
		await settle();
	};
	let n = 0;
	const arrive = (count = ARRIVING_FILES) => {
		const kinds = ['create', 'modify', 'rename', 'delete'];
		for (let i = 0; i < count; i++) for (const fn of handlers.get(kinds[i % kinds.length]!) ?? []) fn({ path: `AI/arriving-${++n}.md` }, `AI/was-${n}.md`);
	};
	Date.now = () => now;
	Object.assign(globalThis, { window: {
		setTimeout: (callback: () => void, delay: number) => {
			if (delay === h.settings.delaySeconds * 1000) return setTimeout(callback, 0);
			timers.set(++serial, { due: now + delay, callback });
			return serial;
		},
		clearTimeout: (id: number) => { timers.delete(id); },
		setInterval: () => 999,
		clearInterval: () => {},
	}, document: { visibilityState: 'visible' } });
	GptApi.connect = async () => {
		calls++;
		return {
			inventoryKey: 'account:quiet-test',
			listPath: () => 'list',
			projectPagePath: () => 'projects',
			get: async (path: string) => raw(path === 'list' ? { items: [], offset: 0, total: 0 } : { items: [] }),
		} as unknown as GptApi;
	};
	const WAITING = 'AI ChatBridge: waiting until the vault has finished syncing';
	try {
		const p = Object.assign(new AIChatBridge(), {
			app: { ...h.plugin.app, workspace: { onLayoutReady: (fn: () => void) => fn(), on: () => ({}) },
				loadLocalStorage: () => null, saveLocalStorage: () => {},
				vault: { ...h.plugin.app.vault, on: (name: string, fn: (file: { path: string }, oldPath: string) => void) => { handlers.set(name, [...(handlers.get(name) ?? []), fn]); return {}; } } },
			loadData: async () => structuredClone(persisted),
			saveData: async (settings: typeof persisted) => { persisted = structuredClone(settings); },
			addStatusBarItem: () => ({ setText: (text: string) => { status = text; }, toggleClass: () => {}, setAttr: () => {}, removeAttribute: () => {} }),
			addRibbonIcon: () => ({ addClass: () => {}, toggleClass: () => {}, setAttr: () => {} }),
			registerDomEvent: () => {},
			addCommand: () => {},
			addSettingTab: () => {},
			registerInterval: () => 0,
			registerEvent: () => {},
			registerMarkdownPostProcessor: () => {},
			registerEditorExtension: () => {},
		});
		await p.onload();
		await settle();
		assert(['create', 'modify', 'delete', 'rename'].every((name) => handlers.has(name)), 'quiet vault: created, changed, deleted and renamed files are all watched');

		// Quiet vault: the automatic sync starts at once.
		await p.syncGpt('auto');
		assert.equal(calls, 1, 'quiet vault: an automatic sync runs at once');

		// One or two files changing is you working, not a delivery.
		arrive(ARRIVING_FILES - 1);
		await p.syncGpt('auto');
		assert.equal(calls, 2, 'quiet vault: fewer than three changed files do not hold the automatic sync');
		await advance(QUIET_MS + 1000);

		// Three files arrive: the automatic sync waits until 20 s pass without a change.
		arrive();
		const waiting = p.syncGpt('auto');
		await settle();
		assert.equal(calls, 2, 'quiet vault: files are arriving, the automatic sync has not started');
		assert.equal(status, WAITING, 'quiet vault: the status bar says what it waits for');
		await advance(QUIET_MS - 2000);
		assert.equal(calls, 2, 'quiet vault: still waiting before 20 s have passed');
		arrive(); // more files arrive: the wait moves on
		await advance(QUIET_MS - 2000);
		assert.equal(calls, 2, 'quiet vault: more arriving files move the wait on');
		await advance(4000);
		await waiting;
		assert.equal(calls, 3, 'quiet vault: 20 s without a change and the waiting sync runs');
		assert.notEqual(status, WAITING, 'quiet vault: the waiting text is gone afterwards');

		// A sync by hand never waits.
		await advance(QUIET_MS + 1000);
		arrive();
		// (The test stub has no page to draw a manual sync's progress notice on, so that run ends
		// with an error after it began: what counts here is that it began, without waiting.)
		let begun = 0;
		const computers = p.computers as unknown as { markRunning(at: number): Promise<void> };
		const markRunning = computers.markRunning.bind(computers);
		computers.markRunning = async (at) => { begun++; await markRunning(at); };
		const realError = console.error;
		console.error = () => {};
		const before = now;
		try {
			await p.syncGpt('manual');
		} finally {
			console.error = realError;
			computers.markRunning = markRunning;
		}
		assert(begun === 1 && now === before && status !== WAITING, 'quiet vault: a sync by hand runs at once while files arrive');

		// What a running sync writes itself is not a delivery.
		await advance(QUIET_MS + 1000);
		(p as unknown as { running: boolean }).running = true;
		arrive();
		(p as unknown as { running: boolean }).running = false;
		assert.equal(p.arrivals.waitMs(now), 0, 'quiet vault: files changed while a sync runs here are not counted');

		// Files that never stop arriving: the automatic sync goes after five minutes at the latest.
		arrive();
		const started = now;
		const late = p.syncGpt('auto');
		await settle();
		for (let i = 0; i < 80 && calls === 3; i++) {
			await advance(5000);
			arrive();
		}
		await late;
		assert.equal(calls, 4, 'quiet vault: after five minutes the automatic sync runs anyway');
		assert(now - started >= MAX_WAIT_MS && now - started < MAX_WAIT_MS + 15_000, `quiet vault: it waited five minutes, not ${Math.round((now - started) / 1000)} s`);

		// --- Several computers, one vault: the wiring in main.ts (added by audit 2026-12-11) -----
		const several = { shared: false };
		Object.defineProperty(p.computers, 'shared', { get: () => several.shared, configurable: true });
		(p.computers as unknown as { mergeOthers: () => Promise<number> }).mergeOthers = async () => 0;
		const day = new Date(2026, 11, 11);
		await p.mergeOtherComputers();
		await appendLog(p.app, 'Logs/wiring.md', '- alone', day);
		several.shared = true;
		await p.mergeOtherComputers();
		await appendLog(p.app, 'Logs/wiring.md', '- with a second computer', day);
		several.shared = false;
		await p.mergeOtherComputers();
		await appendLog(p.app, 'Logs/wiring.md', '- alone again', day);
		const ownLog = `Logs/wiring (${p.computers.here}).md`;
		assert(h.read('Logs/wiring.md').includes('- alone') && h.read('Logs/wiring.md').includes('- alone again') && !h.read('Logs/wiring.md').includes('second computer') && h.contents.has(ownLog) && h.read(ownLog).includes('- with a second computer'),
			'one writer: once another computer shares the vault, this computer logs to its own note; alone, to the log note as set');

		// The timed Active Context upkeep is left to the computer that synced last; by itself it runs.
		p.settings.handoff.enabled = true;
		const vaultLooks = p.app.vault as unknown as { getAbstractFileByPath: (path: string) => unknown };
		const realLook = vaultLooks.getAbstractFileByPath;
		let looks = 0;
		vaultLooks.getAbstractFileByPath = (path) => { looks++; return realLook(path); };
		const runAt = (at: number, device?: string) => ({ at, trigger: 'auto', outcome: 'ok', label: 'ChatGPT', newCount: 0, changedCount: 0, unchanged: 1, restored: 0, leftForLater: 0, ...(device ? { device } : {}) }) as never;
		const quietError = console.error;
		console.error = () => {};
		try {
			p.settings.lastRuns = { mine: runAt(now - 60_000), theirs: runAt(now - 1000, 'Laptop') };
			several.shared = true;
			await p.upkeepHandoff(false);
			assert.equal(looks, 0, 'one writer: another computer synced last, the timed upkeep does nothing here');
			p.settings.lastRuns = { mine: runAt(now - 1000), theirs: runAt(now - 60_000, 'Laptop') };
			await p.upkeepHandoff(false);
			assert(looks > 0, 'one writer: this computer synced last, the timed upkeep runs here');
			looks = 0;
			several.shared = false;
			p.settings.lastRuns = { mine: runAt(now - 60_000), theirs: runAt(now - 1000, 'Laptop') };
			await p.upkeepHandoff(false);
			assert(looks > 0, 'one writer: a computer alone on the vault always does the timed upkeep');
		} finally {
			console.error = quietError;
			vaultLooks.getAbstractFileByPath = realLook;
			p.settings.handoff.enabled = false;
			p.settings.lastRuns = {};
		}

		// What a run took over is kept in its last-run record (the "N taken over" in the last-sync line).
		await (p as unknown as { recordRun(target: unknown, label: string, trigger: string, outcome: string, r: unknown): Promise<void> })
			.recordRun({ kind: 'chatgpt', account: p.settings.chatgpt[0] }, 'ChatGPT', 'manual', 'ok', { newCount: 0, changedCount: 0, unchanged: 2, restored: [], adopted: 3 });
		assert(Object.values(p.settings.lastRuns).some((r) => r.adopted === 3 && r.unchanged === 2), 'result: the chats a run took over are kept in its last-run record');
		p.settings.lastRuns = {};

		// The plugin is turned off while it waits: no sync starts afterwards.
		await advance(QUIET_MS + 1000);
		arrive();
		const never = p.syncGpt('auto');
		await settle();
		assert.equal(status, WAITING);
		p.onunload();
		await advance(QUIET_MS + 10_000);
		await never;
		assert.equal(calls, 4, 'quiet vault: unloaded while waiting, the sync never starts');
	} finally {
		setLogComputer(undefined);
		Date.now = realNow;
		GptApi.connect = connect;
		Object.assign(globalThis, { window: originalWindow });
	}
	console.log('Quiet vault passed: the automatic sync waits while files arrive (20 s of quiet, five minutes at most), a sync by hand does not.');
}

async function main() {
	testShownContent();
	testPluginBrowserWiring();
	await testFileForbiddenSkipsFile();
	await testNetworkErrorRetried();
	await testLibraryFileLink();
	await testSandboxJsonAnswer();
	assert.equal(retryDeadline('120', 1000), 121000);
	assert.equal(retryDeadline('invalid', 1000), 601000);
	assert.equal(retryDeadline('Thu, 01 Jan 1970 00:02:00 GMT', 1000), 120000);
	assert.throws(() => checkGptChat({ ...top, page_info: undefined }, id));
	assert.throws(() => checkGptOlderPage({ messages: [], page_info: {} }));
	await testAutomaticResume();
	await testQuietVaultWait();
	await testOtherProviderRetry();
	await testArchiveSettingTiming();
	Object.assign(globalThis, { window: { setTimeout: (fn: () => void) => setTimeout(fn, 0) } });
	await testVoiceReimport();
	await testOddChatAndReasoning();
	await testLoginCheckSync();
	await testPinnedProperty();
	await testProviderRename();
	await testAdoptSaved();
	await testAdoptNexus();
	await testAdoptNexusDotName();
	await testLibraryFileSync();
	await testChatgptPastes();
	await testFileRulesAfterDownload();
	await testRefusedDownloadAndGoneFile();
	await testDeletedChatSkipped();
	await testResizedPhotoSaved();
	await testJsonFolder();
	await testQuickCheck();
	await testQuickCheckSameResult();
	await testQuickCheckSavedInBatches();
	await testRedrawNoRawFile();
	await testArchiveRelativeLink();
	await testLocalArchiveToggle();
	await testArchivedPlacement();
	let calls = 0;
	let sandboxCalls = 0;
	let listingLimit = true;
	let olderPageLimit = false;
	let fixtureVisible = true;
	let phase: 'limit' | 'missing' | 'ok' = 'limit';
	const h = harness();
	const paths: string[] = [];
	let olderPayload = older;
	let topPayload: typeof top = top;
	let listDate = date;
	const connect = GptApi.connect;
	GptApi.connect = async () => {
		calls++;
		return {
			inventoryKey: 'account:integration-test',
			listPath: (offset: number, tpp: boolean, archived: boolean, pinned = false) => 'list:' + [offset, tpp, archived].join(':') + (pinned ? ':pinned' : ''),
			projectPagePath: (cursor?: string) => 'projects:' + (cursor ?? ''),
			chatPath: () => 'chat',
			olderPath: () => 'older',
			redact: (value: string) => value,
			get: async (path: string) => {
				paths.push(path);
				if (listingLimit && path === 'list:1:false:true') throw new GptRateLimitError(Date.now() + 60_000);
				if (fixtureVisible && path === 'list:0:false:true') return raw({ items: [{ id, title: 'Fixture', create_time: date, update_time: listDate, gizmo_id: null }], offset: 0, total: listingLimit ? 2 : 1 });
				if (path.startsWith('list:')) return raw({ items: [], offset: 0, total: 0 });
				if (path === 'projects:') return raw({ items: [], cursor: 'next' });
				if (path === 'projects:next') return raw({ items: [] });
				if (path === 'chat') return raw(topPayload);
				if (path === 'older') {
					if (olderPageLimit) throw new GptRateLimitError(Date.now() + 60_000);
					return raw(olderPayload);
				}
				throw new Error('Unexpected request ' + path);
			},
			sandboxBytes: async (chat: string, msg: string, path: string) => {
				assert.deepEqual([chat, msg, path], [id, 'message-new', '/mnt/data/demo (1).pdf']);
				sandboxCalls++;
				if (phase === 'limit') throw new GptRateLimitError(Date.now() + 60_000);
				return phase === 'ok' ? bytes('%PDF-1.7 fixture') : null;
			},
		} as unknown as GptApi;
	};
	try {
		const limitedListing = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.match(limitedListing.stopped ?? '', /429/);
		assert.match(limitedListing.stopped ?? '', /listing archived normal chats \(offset 1\)\. Saved 0 chats/);
		assert(!limitedListing.stopped?.includes('Fixture'));
		assert.equal(limitedListing.listingRequests, 6);
		assert(paths.includes('list:0:false:false:pinned') && paths.includes('list:0:true:false:pinned'), 'pinned chats are listed');
		assert.equal(limitedListing.leftForLater, 1);
		h.restart();
		const inventory = h.settings.chatgpt[0]!.web.inventories!.accounts['account:integration-test']!;
		assert.equal(inventory.queue[id]?.id, id);
		assert(inventory.checkpoints['active-normal']);
		assert.equal(inventory.checkpoints['archived-normal'], undefined);
		assert.equal(inventory.checkpoints['archived-tpp'], undefined);
		const beforeListingCooldown = calls;
		assert.match((await runGptSync(h.plugin, h.settings.chatgpt[0]!)).stopped ?? '', /cooling down/);
		assert.equal(calls, beforeListingCooldown);
		h.settings.chatgpt[0]!.web.cooldownUntil = Date.now() - 1;
		listingLimit = false;

		olderPageLimit = true;
		const limitedPage = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.match(limitedPage.stopped ?? '', /fetching older conversation page 1 for "Fixture" \(queued chat 1 of 1, ID /);
		assert(h.read('Logs/sync.md').includes(limitedPage.stopped!));
		h.settings.chatgpt[0]!.web.cooldownUntil = Date.now() - 1;
		olderPageLimit = false;

		h.interrupt();
		const interrupted = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.match(interrupted.stopped ?? '', /simulated interruption/);
		h.restart();
		const journal = h.settings.chatgpt[0]!.web.pendingCaptures![id]!;
		assert(h.entries.has(journal.json));
		const initial = h.read(journal.json);
		const displayed: string[] = [];
		const limited = await runGptSync(h.plugin, h.settings.chatgpt[0]!, (_msg, _done, _total, stage) => {
			const count = h.settings.chatgpt[0]!.web.chatProgress;
			if (stage && count) displayed.push(`${count.saved}/${count.total}: ${stage}`);
		});
		assert(displayed.includes('0/1: downloading chat 1'));
		assert(displayed.includes('1/1: checking files for chat 1'));
		assert.match(limited.stopped ?? '', /429/);
		assert.match(limited.stopped ?? '', /downloading generated file "demo \(1\)\.pdf" for "Fixture" \(queued chat 1 of 1, ID /);
		assert.match(limited.stopped ?? '', /Saved 1 chat this run/);
		assert(h.read('Logs/sync.md').includes(limited.stopped!));
		assert.equal(h.settings.chatgpt[0]!.web.index[id]?.json, journal.json);
		assert.equal(h.read(journal.json), initial);
		assert(h.entries.has(journal.older![0]!));
		assert(paths.includes('projects:next'));
		h.restart();
		assert.equal(h.settings.chatgpt[0]!.web.chatProgress?.saved, 1);
		const beforeCooldown = calls;
		assert.match((await runGptSync(h.plugin, h.settings.chatgpt[0]!)).stopped ?? '', /cooling down/);
		assert.equal(calls, beforeCooldown);

		h.settings.chatgpt[0]!.web.cooldownUntil = Date.now() - 1;
		phase = 'missing';
		const missing = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.equal(missing.pendingAssets, 1);
		const key = sandboxKey(id, 'message-new', '/mnt/data/demo (1).pdf');
		assert.equal(h.settings.chatgpt[0]!.web.assetRetries?.[key]?.attempts, 1);
		const beforeRetry = sandboxCalls;
		await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.equal(sandboxCalls, beforeRetry);
		h.settings.chatgpt[0]!.web.assetRetries![key]!.nextAttempt = Date.now() - 1;
		phase = 'ok';
		const recovered = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.equal(recovered.filesSaved, 1);
		assert.equal(recovered.refreshedViews, 1);
		const index = h.settings.chatgpt[0]!.web.index[id]!;
		assert.equal(index.view, index.md, 'the file link goes into the one note');
		assert(h.read(index.md).includes('demo (1).pdf|PDF]]'));
		assert(h.read(index.md).includes('https://example.org/reference'));
		assert(![...h.entries.keys()].some((p) => p.includes('(transcript ')), 'no "(transcript …)" copy');
		assert.equal((await runGptSync(h.plugin, h.settings.chatgpt[0]!)).refreshedViews, 0);
		assert.equal(h.settings.chatgpt[0]!.web.assetRetries?.[key], undefined);

		fixtureVisible = false;
		const beforeReconciliation = paths.filter((path) => path === 'chat').length;
		const reconciled = await runGptSync(h.plugin, h.settings.chatgpt[0]!, undefined, true);
		assert.equal(reconciled.fullLists, 6);
		assert.equal(paths.filter((path) => path === 'chat').length, beforeReconciliation);
		assert.equal(h.read(journal.json), initial);

		// A deleted older part is fetched again under the same names: no "(recovered)" pair.
		h.entries.delete(journal.older![0]!);
		h.contents.delete(journal.older![0]!);
		olderPayload = { ...older, messages: [message('different-old', 'Changed remote text')] };
		const repaired = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.equal(repaired.restored.length, 1);
		assert.equal(h.settings.chatgpt[0]!.web.index[id]?.json, journal.json);
		assert.equal(h.read(journal.json), initial);
		assert(h.read(h.settings.chatgpt[0]!.web.index[id]!.older![0]!).includes('Changed remote text'));
		assert(![...h.entries.keys()].some((p) => p.includes('(recovered)')));
		assert(!h.settings.chatgpt[0]!.web.index[id]!.versions?.length, 'the same version again keeps no earlier one');

		// The chat continues: one note, rewritten; the version before (main file and older part) is kept.
		fixtureVisible = true;
		const web = h.settings.chatgpt[0]!.web;
		const beforeMd = web.index[id]!.md;
		const beforeOlder = h.read(web.index[id]!.older![0]!);
		const notes = () => [...h.entries.keys()].filter((p) => p.endsWith('.md') && p.startsWith('Chats/')).sort();
		const notesBefore = notes();
		listDate = '2026-11-08T10:30:00Z';
		// Its answer before now carries an update time too: the raw file before holds something the new
		// one does not, so it is kept (a chat that only grows keeps no earlier version).
		topPayload = { ...top, update_time: 1794133800, messages: [{ ...top.messages[0]!, update_time: 1794133700 }, message('message-newer', 'A later answer')] };
		// Stopped in the middle of keeping the earlier version, then run again: still exactly one version.
		h.interrupt();
		assert.match((await runGptSync(h.plugin, h.settings.chatgpt[0]!)).stopped ?? '', /simulated interruption/);
		h.restart();
		assert.equal(h.read(web.index[id]!.json), initial, 'nothing written over before the earlier version is safe');
		const continued = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		const now = web.index[id]!;
		assert.equal(continued.changedCount, 1, continued.stopped);
		assert.equal(now.md, beforeMd);
		assert.equal(now.json, journal.json);
		assert.deepEqual(notes(), notesBefore, 'no second note');
		assert(h.read(now.md).includes('A later answer'));
		assert(h.read(now.json).includes('A later answer'));
		assert.equal(now.versions?.length, 1);
		const [keptMain, keptOlder] = now.versions![0]!.files;
		assert.match(keptMain!, /Fixture \(version \d{4}-\d\d-\d\d \d{4}\)\.json$/);
		assert.match(keptOlder!, /Fixture \(version \d{4}-\d\d-\d\d \d{4}\) \(older 1\)\.json$/);
		assert.equal(h.read(keptMain!), initial);
		assert.equal(h.read(keptOlder!), beforeOlder);
		assert(h.read(now.md).includes('earlier_versions: 1'));
		assert(h.read(now.md).includes(`  - "[[${keptMain}]]"`));
		assert(![...h.entries.keys()].some((p) => p.includes('(updated ')));
		assert.equal(web.pendingCaptures?.[id], undefined);
		const settledFiles = h.entries.size;
		const quiet = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.equal(quiet.changedCount + quiet.newCount + quiet.refreshedViews, 0);
		assert.equal(h.entries.size, settledFiles, 'syncing again adds no files');

		// The chat grows again and now comes in one answer, its older page's message included: it holds
		// everything the files before held, so no earlier version is kept and the older part it no
		// longer has goes to the trash (user decision 2026-12-08).
		const olderPart = now.older![0]!;
		listDate = '2026-11-09T10:30:00Z';
		topPayload = { ...top, update_time: 1794220200, messages: [...olderPayload.messages, ...topPayload.messages, message('message-newest', 'The newest answer')], page_info: { has_previous_page: false } };
		const grown = await runGptSync(h.plugin, h.settings.chatgpt[0]!);
		assert.equal(grown.changedCount, 1, grown.stopped);
		assert.equal(web.index[id]!.versions?.length, 1, 'a chat that only grew keeps no new earlier version');
		assert(!h.entries.has(olderPart), 'the older part the chat no longer has went to the trash');
		assert(h.read(web.index[id]!.json).includes('Changed remote text') && h.read(web.index[id]!.md).includes('The newest answer'));
		console.log('ChatGPT sync integration passed: listing and download 429 recovery, archive scope, project cursors, interrupted capture, file retry, citations, note refreshed in place, repair under the same names, and a continued chat as one note with its earlier version kept.');
	} finally {
		GptApi.connect = connect;
	}
}

void main().catch((error: unknown) => {
	console.error(error);
	process.exitCode = 1;
});
