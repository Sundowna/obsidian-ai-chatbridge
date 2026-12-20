// Offline test of one claude.ai sync on an in-memory vault: a chat that continues stays one note,
// and the version before is kept as raw JSON. No network: ClaudeApi.get answers from fixtures.
// Run: npm run test:claude

import { unboxPrompts } from '../src/prompt-box';
import { TFile, TFolder, testHooks } from 'obsidian';
import { isOutputPath, outputFiles, outputKey, OUTPUTS_DIR } from '../src/files';
import { ClaudeApi, chatViewNotOffered, RateLimitError, StopError } from '../src/api';
import { loginStopText } from '../src/login-error';
import { clearCooldown, coolingUntil, countdown, retryDeadline, startCooldown, stillCooling, type Cooling } from '../src/rate-limit';
import { endCooldown, heldByCooldown, pausedBy } from '../src/cooldown-run';
import { addAccount } from '../src/accounts';
import { normalizeSettings } from '../src/migrate';
import { localStamp } from '../src/naming';
import { mergeIndex } from '../src/computers/merge';
import { runSync, sameClaudeLogin } from '../src/sync';
import { followRename } from '../src/follow';
import { netRetry, NetworkFailure, sendWithRetry, triedText } from '../src/net-retry';
import { OddChats, readOrSkip } from '../src/odd-chats';
import { FULL_LIST_EVERY, ListRead, needsFullList, type ListCatalog } from '../src/quick-list';
import { ShapeError } from '../src/schema';
import { lookupParts, readWrite } from './fake-vault';
import { noteHash } from '../src/versions';
import { restoreSavedChats, separateSavedChats } from '../src/archive-local';
import { isRuledMark } from '../src/file-rules';

let failures = 0;
function expect(label: string, ok: boolean, detail = '') {
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
	if (!ok) failures++;
}

const ORG = '11111111-1111-4111-8111-111111111111';
const CHAT = '22222222-2222-4222-8222-222222222222';
const PROJECT = { name: '2nd Brain', uuid: '33333333-3333-4333-8333-333333333333' };

/** Path -> content; every write moves that path's modified time on, like a real disk. */
const times = new Map<string, number>();
let clock = 0;
class StampedMap extends Map<string, string> {
	override set(key: string, value: string): this {
		times?.set(key, ++clock);
		return super.set(key, value);
	}
}
const files = new StampedMap();
const folders = new Set<string>();
/** Paths read through the adapter: shows which raw files a sync opened. */
const reads: string[] = [];
const PLUGIN_DIR = '.obsidian/plugins/ai-chatbridge';
let buildTime = 1;
const vault = {
	getAbstractFileByPath: (p: string) => (files.has(p) ? new TFile(p, { size: files.get(p)!.length }) : folders.has(p) ? new TFolder(p) : null),
	createFolder: async (p: string) => void folders.add(p),
	create: async (p: string, d: string) => {
		if (files.has(p)) throw new Error('exists ' + p);
		files.set(p, d);
	},
	process: async (f: { path: string }, fn: (d: string) => string) => void files.set(f.path, fn(files.get(f.path) ?? '')),
	adapter: {
		read: async (p: string) => { reads.push(p); return files.get(p) ?? ''; },
		stat: async (p: string): Promise<{ type: string; size: number; mtime: number } | null> => {
			if (p === `${PLUGIN_DIR}/main.js`) return { type: 'file', size: 1000, mtime: buildTime };
			return files.has(p) ? { type: 'file', size: files.get(p)!.length, mtime: times.get(p)! } : null;
		},
		exists: async (p: string) => folders.has(p) || files.has(p),
		list: async (p: string) => {
			const child = (path: string) => path.startsWith(p + '/') && !path.slice(p.length + 1).includes('/');
			return { folders: [...folders].filter(child), files: [...files.keys()].filter(child) };
		},
		rmdir: async (p: string, recursive: boolean) => {
			if (recursive || [...folders, ...files.keys()].some((path) => path.startsWith(p + '/'))) throw new Error('folder is not empty');
			folders.delete(p);
		},
	},
	...readWrite(files),
	getFiles: lookupParts(files).getFiles,
};

const settings = normalizeSettings({ maxChatsPerRun: 0, logPath: 'log.md' }).settings;
const account = settings.claude[0]!;
Object.assign(account.web, { orgId: ORG, secretId: 'key', chatFolder: 'AI/Claude/Chat', downloadFiles: false, cloudSessions: false });
const plugin = {
	manifest: { dir: PLUGIN_DIR, version: 'test' },
	app: { vault, metadataCache: lookupParts(files).metadataCache, fileManager: {
		processFrontMatter: async () => undefined,
		renameFile: async (f: TFile, to: string) => {
			if (renameFails) throw new Error('file is locked');
			if (files.has(to)) throw new Error('exists ' + to);
			files.set(to, files.get(f.path)!);
			files.delete(f.path);
			f.path = to;
		},
	}, secretStorage: { getSecret: () => 'sk-test' } },
	settings,
	saveSettings: async () => undefined,
} as never;

let updated = '2026-11-06T10:00:00Z';
/** The chat's title on claude.ai. */
let chatName = 'Plan the vault';
/** Makes the next renames in the vault fail (a locked file). */
let renameFails = false;
let project: typeof PROJECT | null = PROJECT;
let turns = ['First question', 'First answer'];
const FILE = '55555555-5555-4555-8555-555555555555';
let attach = false;
let oddShape = false;
let star: boolean | undefined;
let pastes: Record<string, unknown>[] = [];
const chat = () => ({
	uuid: CHAT, name: chatName, created_at: '2026-11-06T09:00:00Z', updated_at: updated, model: 'claude-opus-5-5', ...(star === undefined ? {} : { is_starred: star }),
	chat_messages: oddShape ? 'not a list' as never : turns.map((text, i) => ({ uuid: `m${i}`, sender: i % 2 ? 'assistant' : 'human', text, content: [{ type: 'text', text }], created_at: '2026-11-06T09:00:00Z',
		...((attach || pastes.length) && i === 0 ? { attachments: [...(attach ? [{ file_uuid: FILE, file_name: 'notes.txt', size_bytes: 5 }] : []), ...pastes] } : {}) })),
});
let fileFetches = 0;
ClaudeApi.prototype.getFile = async () => { fileFetches++; return new TextEncoder().encode('notes').buffer; };
const realReadConversation = ClaudeApi.prototype.readConversation;
ClaudeApi.prototype.readConversation = async () => ({});
const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).buffer;
// An archived chat: only in claude.ai's archived list (with the first chat again, to check it is kept once).
const ARCHIVED = '44444444-4444-4444-8444-444444444444';
const archivedChat = {
	uuid: ARCHIVED, name: 'Old garden plan', created_at: '2026-10-01T09:00:00Z', updated_at: '2026-10-01T10:00:00Z',
	chat_messages: [{ uuid: 'a0', sender: 'human', text: 'Archived question', content: [{ type: 'text', text: 'Archived question' }], created_at: '2026-10-01T09:00:00Z' }],
};
const listed: string[] = [];
let currentMembership: 'active' | 'archived' | 'both' = 'both';
let bodyRequests = 0;
let limited = false;
let requests = 0;
/** A long chat list for the quick-list tests, in the order claude.ai hands it out; null = the small fixtures below. */
let big: { uuid: string; name: string; created_at: string; updated_at: string; project: null }[] | null = null;
/** Which claude.ai user each account's login is (by account ID); missing = its own user. */
const userOf: Record<string, string> = {};
/** The chat as claude.ai sends it with every tool step (render_all_tools=true, issue #119); null = chat(). */
let chatBody: (() => unknown) | null = null;
const chatPaths: string[] = [];
ClaudeApi.prototype.get = async function (path: string) {
	requests++;
	if (limited) throw new RateLimitError('claude.ai', Date.now() + 1000);
	if (path === '/api/account') {
		const id = (this as unknown as { source?: { accountId: string } }).source?.accountId ?? '?';
		const uuid = userOf[id] ?? `user-${id}`;
		const json = { uuid, email_address: `${uuid}@example.invalid` };
		return { json, bytes: bytes(json) };
	}
	if (big) {
		let json: unknown;
		if (path.includes('chat_conversations_v2')) {
			listed.push(path);
			const offset = Number(/offset=(\d+)/.exec(path)![1]);
			json = path.includes('archived=true') ? { data: [], has_more: false } : { data: big.slice(offset, offset + 30), has_more: offset + 30 < big.length };
		} else {
			bodyRequests++;
			const row = big.find((r) => path.includes(r.uuid))!;
			json = { ...row, chat_messages: [{ uuid: 'q0', sender: 'human', text: `Question in ${row.name}`, content: [{ type: 'text', text: `Question in ${row.name}` }], created_at: row.created_at }] };
		}
		return { json, bytes: bytes(json) };
	}
	const current = { uuid: CHAT, name: chatName, created_at: '2026-11-06T09:00:00Z', updated_at: updated, project, ...(star === undefined ? {} : { is_starred: star }) };
	if (path.includes('chat_conversations_v2')) listed.push(path);
	else bodyRequests++;
	const json = path.includes('chat_conversations_v2')
		? path.includes('archived=true')
			? { data: [{ uuid: ARCHIVED, name: archivedChat.name, created_at: archivedChat.created_at, updated_at: archivedChat.updated_at, project: null }, ...(currentMembership === 'active' ? [] : [current])], has_more: false }
			: { data: currentMembership === 'archived' ? [] : [current], has_more: false }
		: path.includes(ARCHIVED) ? archivedChat : (chatBody && path.includes('render_all_tools=true') ? chatBody() : chat());
	if (!path.includes('chat_conversations_v2')) chatPaths.push(path);
	return { json, bytes: bytes(json) };
};
Object.assign(globalThis, { window: { setTimeout: (fn: () => void) => setTimeout(fn, 0) } });

(async () => {
	const md = 'AI/Claude/Chat/2nd Brain/2026-11-06 Plan the vault.md';
	const json = '80 Archive/raw/AI/Claude/Chat/2nd Brain/2026-11-06 Plan the vault.json';
	const notes = () => [...files.keys()].filter((p) => p.endsWith('.md') && p !== 'log.md');

	const r1 = await runSync(plugin, account);
	expect('sync 1: new chat saved', !r1.stopped && r1.newCount === 1 && files.has(md) && files.has(json), r1.stopped ?? [...files.keys()].join(' | '));
	const first = files.get(json)!;
	expect('sync 1: the note names the model in its properties', files.get(md)!.split('---')[1]!.includes('\nmodel: "claude-opus-5-5"\n'), files.get(md)!.split('---')[1]);

	const r2 = await runSync(plugin, account);
	expect('sync 2: unchanged', r2.unchanged === 1 && r2.newCount + r2.changedCount === 0);

	{
		const revision = updated;
		const note = files.get(md)!;
		const entry = account.web.index[CHAT]!;
		const previous = JSON.stringify(entry);
		updated = '2026-11-07T10:00:00Z';
		chatBody = () => {
			files.set(md, note + 'Concurrent edit');
			return chat();
		};
		const slow = await runSync(plugin, account);
		expect('F-352: concurrent edit leaves raw, note, related files and index intact', !slow.changedCount && files.get(md) === note + 'Concurrent edit' && files.get(json) === first && JSON.stringify(account.web.index[CHAT]) === previous && notes().length === 1);
		files.set(md, note);
		chatBody = () => ({ ...chat(), updated_at: revision, chat_messages: chat().chat_messages.slice(0, 1) });
		const stale = await runSync(plugin, account);
		expect('F-352: equal revision with a different branch cannot replace the archive', !stale.changedCount && files.get(json) === first && files.get(md) === note && account.web.index[CHAT] === entry);
		chatBody = null;
		const advanced = JSON.stringify({ ...chat(), updated_at: '2026-11-09T10:00:00Z' });
		files.set(json, advanced);
		const ahead = await runSync(plugin, account);
		expect('F-352: raw ahead of history survives a slow response', !ahead.changedCount && files.get(json) === advanced && files.get(md) === note && JSON.stringify(account.web.index[CHAT]) === previous);
		files.set(json, first);
		updated = revision;
	}

	// The chat continues (and was moved to no project on claude.ai): the note stays where it is.
	// Its first answer was edited too, so the raw file before holds something the new one does
	// not: it is kept as an earlier version (a chat that only grows keeps none, sync 4).
	turns = ['First question', 'First answer, retried', 'Second question', 'Second answer'];
	updated = '2026-11-07T15:30:00Z';
	project = null;
	const r3 = await runSync(plugin, account);
	const entry = account.web.index[CHAT]!;
	const kept = `80 Archive/raw/AI/Claude/Chat/2nd Brain/2026-11-06 Plan the vault (version ${localStamp('2026-11-06T10:00:00Z')}).json`;
	expect('sync 3: one note, same name, rewritten with the whole chat', r3.changedCount === 1 && entry.md === md && notes().length === 1 && files.get(md)!.includes('Second answer') && files.get(md)!.includes('First question'), notes().join(' | '));
	expect('sync 3: no "(updated …)" file', ![...files.keys()].some((p) => p.includes('(updated')));
	expect('sync 3: the earlier version is in the raw folder, byte for byte', files.get(kept) === first && entry.versions?.[0]?.files[0] === kept, [...files.keys()].join(' | '));
	expect('sync 3: the raw file holds the current chat', entry.json === json && files.get(json)!.includes('Second answer'));
	expect('sync 3: note says when it was updated and how many earlier versions exist', files.get(md)!.includes('updated: 2026-11-07T15:30:00Z') && files.get(md)!.includes('earlier_versions: 1') && files.get(md)!.includes(`  - "[[${kept}]]"`));
	expect('sync 3: log names the note', (files.get('log.md') ?? '').includes('[[2026-11-06 Plan the vault]]'));

	{
		// F-renamed: the chat is renamed on claude.ai: note, raw file and earlier version take the new name.
		const dir = 'AI/Claude/Chat/2nd Brain';
		const rawDir = '80 Archive/raw/AI/Claude/Chat/2nd Brain';
		const stamp = localStamp('2026-11-06T10:00:00Z');
		const named = (t: string) => ({ md: `${dir}/2026-11-06 ${t}.md`, json: `${rawDir}/2026-11-06 ${t}.json`, kept: `${rawDir}/2026-11-06 ${t} (version ${stamp}).json` });
		chatName = 'Vault roadmap';
		updated = '2026-11-07T16:00:00Z';
		const a = await runSync(plugin, account);
		const e = account.web.index[CHAT]!;
		const to = named('Vault roadmap');
		expect('provider rename: note, raw file and earlier version take the new title', !a.stopped && e.md === to.md && e.json === to.json && e.versions?.[0]?.files[0] === to.kept && files.has(to.md) && files.has(to.json) && files.has(to.kept) && !files.has(md) && !files.has(json) && !files.has(kept) && notes().length === 1, a.stopped ?? [...files.keys()].join(' | '));
		expect('provider rename: the note links the renamed raw files', files.get(to.md)!.includes(`  - "[[${to.kept}]]"`) && !files.get(to.md)!.includes('Plan the vault'), files.get(to.md));
		expect('provider rename: remembered, logged', e.title === 'Vault roadmap' && (a.renamed ?? []).join() === '2026-11-06 Vault roadmap' && (files.get('log.md') ?? '').includes('1 renamed after the chat: [[2026-11-06 Vault roadmap]]'));
		// Renamed without the chat changing otherwise (same updated_at): followed too, nothing refetched.
		chatName = 'Vault roadmap v2';
		const before = bodyRequests;
		const b = await runSync(plugin, account);
		const to2 = named('Vault roadmap v2');
		expect('provider rename without a change: followed, the chat is not fetched again', !b.stopped && b.changedCount === 0 && bodyRequests === before && e.md === to2.md && files.has(to2.md) && files.has(to2.json) && !files.has(to.md), b.stopped ?? [...files.keys()].join(' | '));
		const hashOk = e.noteHash === noteHash(files.get(to2.md)!);
		expect('provider rename: the relinked note does not count as edited by you', hashOk);
		// A rename that fails (a locked file) never stops the sync; it is tried again next time.
		chatName = 'Broken name';
		renameFails = true;
		const c = await runSync(plugin, account);
		expect('provider rename fails: the sync goes on, names it in the log, keeps the old title', !c.stopped && e.md === to2.md && files.has(to2.md) && e.title === 'Vault roadmap v2' && (c.renameFailed ?? []).length === 1 && (files.get('log.md') ?? '').includes('not renamed after the chat, tried again next sync'), c.stopped ?? JSON.stringify(c.renameFailed));
		renameFails = false;
		const d = await runSync(plugin, account);
		expect('provider rename fails: the next sync renames it', !d.stopped && e.md === named('Broken name').md && files.has(named('Broken name').json), d.stopped ?? e.md);
		// Back to the first title: everything is where the tests below expect it.
		chatName = 'Plan the vault';
		const back = await runSync(plugin, account);
		expect('provider rename back: the first names again', !back.stopped && e.md === md && e.json === json && files.has(kept) && notes().length === 1, back.stopped ?? [...files.keys()].join(' | '));
	}

	// You renamed the note in Obsidian; the chat continues: the renamed note is the one updated.
	const renamed = 'AI/Claude/Chat/2nd Brain/Vault plan (mine).md';
	files.set(renamed, files.get(md)!);
	files.delete(md);
	account.web.index[CHAT]!.md = renamed;
	turns = [...turns, 'Third question'];
	updated = '2026-11-08T08:00:00Z';
	// Renamed on claude.ai too: a note you named yourself keeps your name.
	chatName = 'Garden of notes';
	// Earlier versions so far (the rename tests above changed only the title: none kept for them).
	const versionsBefore = account.web.index[CHAT]!.versions?.length ?? 0;
	const r4 = await runSync(plugin, account);
	expect('sync 4: your renamed note is updated, no new one', r4.changedCount === 1 && account.web.index[CHAT]!.md === renamed && notes().length === 1 && files.get(renamed)!.includes('Third question'));
	expect('sync 4: the chat only grew, so no earlier version is kept (the new raw file holds all of it)', account.web.index[CHAT]!.versions?.length === versionsBefore, `${account.web.index[CHAT]!.versions?.length} vs ${versionsBefore}`);
	expect('sync 4: a note you renamed keeps your name when the chat is renamed', !(r4.renamed ?? []).length && account.web.index[CHAT]!.title === 'Garden of notes');
	chatName = 'Plan the vault';

	// Deleted note: written again under the same name, with its version info.
	files.delete(renamed);
	const r5 = await runSync(plugin, account);
	expect('sync 5: deleted note restored with its version info', r5.restored.length === 1 && files.get(renamed)!.includes(`earlier_versions: ${versionsBefore}`));

	// Renamed on another device: Obsidian Sync shows a delete plus a new file, so no rename event
	// reaches this computer's index. The sync finds it by chat ID, relinks it and saves nothing twice.
	const elsewhere = 'AI/Claude/Chat/2nd Brain/Renamed on the laptop.md';
	files.set(elsewhere, files.get(renamed)!);
	files.delete(renamed);
	const r5b = await runSync(plugin, account);
	expect('relink: a note renamed elsewhere is found by chat ID, not restored, no duplicate', r5b.relinked === 1 && !r5b.restored.length && account.web.index[CHAT]!.md === elsewhere && !files.has(renamed) && notes().length === 1, JSON.stringify({ relinked: r5b.relinked, restored: r5b.restored, notes: notes() }));
	expect('relink: the claude.ai log line counts it', (files.get('log.md') ?? '').includes('1 found in a new place'));

	{
		// Audit 2026-11-30: renamed at the provider and synced on the laptop first. The laptop renamed
		// the note, raw file and earlier versions (0.57.0); Obsidian Sync brings that here as deletes
		// plus new files, and the laptop's history has not reached this computer. This computer
		// still remembers the old paths and the old title.
		const e = account.web.index[CHAT]!;
		files.set(md, files.get(elsewhere)!);
		files.delete(elsewhere);
		e.md = md;
		const oldStem = '2026-11-06 Plan the vault';
		const newStem = '2026-11-06 Laptop title';
		const swap = (p: string) => p.replace(`/${oldStem}`, `/${newStem}`);
		const oldPaths = [...files.keys()].filter((p) => p.includes(`/${oldStem}`));
		for (const p of oldPaths) {
			files.set(swap(p), files.get(p)!.split(oldStem).join(newStem));
			files.delete(p);
		}
		// You also typed a line into it on the laptop: it stays a note you edited.
		files.set(swap(md), files.get(swap(md))! + '\nMy own line\n');
		const hashBefore = e.noteHash;
		chatName = 'Laptop title';
		const x = await runSync(plugin, account);
		const versionsThere = (e.versions ?? []).flatMap((v) => v.files).every((p) => files.has(p));
		expect('renamed on the other computer: found by chat ID, nothing restored or written twice', !x.stopped && x.relinked >= 1 && !x.restored.length && e.md === swap(md) && e.json === swap(json) && notes().length === 1 && ![...files.keys()].some((p) => p.includes(`/${oldStem}`)), x.stopped ?? JSON.stringify({ relinked: x.relinked, restored: x.restored, files: [...files.keys()] }));
		expect('renamed on the other computer: the new title is remembered, nothing renamed again', e.title === 'Laptop title' && !(x.renamed ?? []).length && !(x.renameFailed ?? []).length, JSON.stringify({ title: e.title, renamed: x.renamed, failed: x.renameFailed }));
		expect('renamed on the other computer: earlier versions point at the renamed files', versionsThere, JSON.stringify(e.versions));
		expect('renamed on the other computer: a note you edited there still counts as edited', e.noteHash === hashBefore && e.noteHash !== noteHash(files.get(e.md)!));
		files.set(e.md, files.get(e.md)!.replace('\nMy own line\n', ''));
		// Back to the first title on claude.ai: this computer renames everything back.
		chatName = 'Plan the vault';
		const back = await runSync(plugin, account);
		expect('renamed on the other computer, then back: the first names again', !back.stopped && e.md === md && e.json === json && notes().length === 1 && (e.versions ?? []).flatMap((v) => v.files).every((p) => files.has(p) && p.includes(oldStem)), back.stopped ?? JSON.stringify({ md: e.md, versions: e.versions }));
	}

	{
		// Adopt (adopt.ts): the notes are in the vault, the history is not: a backup copied into a
		// vault, a new computer, or a history file the sync tool did not bring. The chat is taken
		// over by its chat ID; nothing is fetched and nothing is saved a second time.
		const snap = new Map(files);
		const snapTimes = new Map(times);
		const snapClock = clock;
		const keepWeb = structuredClone(account.web);
		const keepState = { updated, turns, attach, fileFetches, bodyRequests, requests, listed: listed.length, reads: reads.length, chatPaths: chatPaths.length };
		const forget = () => {
			delete account.web.index[CHAT];
			account.web.listCatalog = undefined;
		};
		const all = () => [...files.keys()].filter((p) => p !== 'log.md').sort().join(' | ');

		forget();
		const filesBefore = all();
		const textBefore = files.get(md)!;
		let bodies = bodyRequests;
		const a = await runSync(plugin, account);
		const e = account.web.index[CHAT]!;
		expect('adopt: a chat the history does not know is found by chat ID and taken over', !a.stopped && a.adopted === 1 && e?.md === md && e.json === json && e.updated_at === updated, a.stopped ?? JSON.stringify({ adopted: a.adopted, e }));
		expect('adopt: nothing is fetched, saved again or rewritten', bodyRequests === bodies && a.newCount === 0 && a.changedCount === 0 && !a.restored.length && all() === filesBefore && files.get(md) === textBefore, JSON.stringify({ bodies: bodyRequests - bodies, new: a.newCount, changed: a.changedCount, restored: a.restored, files: all() }));
		expect('adopt: a note that reads as this version draws it gets its fingerprint (no "(my edits …)" copy later)', e.noteHash === noteHash(textBefore), String(e.noteHash));
		// Added by audit 2026-12-11: what else the take-over remembers, so nothing is fetched or redrawn for it later.
		expect('adopt: its earlier version comes back from the note\'s earlier_raw link', (e.versions ?? []).length > 0 && (e.versions ?? []).every((v) => v.files.length > 0 && v.files.every((p) => files.has(p))) && (e.versions ?? []).length === (keepWeb.index[CHAT]!.versions ?? []).length, JSON.stringify({ now: e.versions, was: keepWeb.index[CHAT]!.versions }));
		expect('adopt: an untouched note of the listed version needs no files check and none of the one-time redraws', e.outputsChecked === updated && e.pastes === 1 && e.shown === 2 && e.tools === 1, JSON.stringify({ outputsChecked: e.outputsChecked, pastes: e.pastes, shown: e.shown, tools: e.tools }));
		expect('adopt: counted as unchanged and named in the log', a.unchanged >= 1 && (files.get('log.md') ?? '').includes('1 already in this vault (taken over, not saved again)'), (files.get('log.md') ?? '').split('\n').pop());
		const again = await runSync(plugin, account);
		expect('adopt: the next sync has nothing to adopt', !again.stopped && !again.adopted && again.newCount + again.changedCount === 0);

		// The chat went on at claude.ai since the backup: its one note is updated, no second note.
		forget();
		turns = [...turns, 'Asked after the backup', 'Answered after the backup'];
		updated = '2026-12-01T09:00:00Z';
		bodies = bodyRequests;
		const b = await runSync(plugin, account);
		expect('adopt: a chat that changed since is updated in its own note, no second note', !b.stopped && b.adopted === 1 && b.changedCount === 1 && b.newCount === 0 && bodyRequests === bodies + 1 && account.web.index[CHAT]!.md === md && notes().length === notes().filter((p) => !p.includes('(')).length && files.get(md)!.includes('Answered after the backup') && ![...files.keys()].some((p) => p.includes(`(${CHAT.slice(0, 8)})`)), b.stopped ?? JSON.stringify({ adopted: b.adopted, changed: b.changedCount, new: b.newCount, files: all() }));

		// A note you had edited before the history was lost gets no fingerprint: it stays "edited by you".
		forget();
		const mine = files.get(md)!;
		files.set(md, mine.replace('First question', 'First question, with my own remark'));
		const ed = await runSync(plugin, account);
		expect('adopt: a note you edited is adopted without a fingerprint', !ed.stopped && ed.adopted === 1 && account.web.index[CHAT]!.noteHash === undefined, ed.stopped ?? String(account.web.index[CHAT]?.noteHash));
		files.set(md, mine);

		// Audit 2026-12-11: a note another account's history holds is that account's, never adopted here.
		forget();
		const twinAccount = addAccount(settings, 'claude', 'Twin') as typeof account;
		twinAccount.web.index[CHAT] = { updated_at: 'x', json, md, synced: '2026-01-01T00:00:00Z' };
		const heldRun = await runSync(plugin, account);
		// (Second look, audit 2026-12-11: for claude.ai chats the same-login stop comes first, so the sync never
		// reaches the adopt step here; `test:gemini` "adopt: a note another account's history holds" checks that step.)
		expect('adopt: chats another account\'s history already holds stop the sync as that account\'s login, nothing is adopted', (heldRun.stopped ?? '').startsWith('These are the chats of "Twin"') && !heldRun.adopted && account.web.index[CHAT] === undefined, heldRun.stopped ?? JSON.stringify({ adopted: heldRun.adopted, e: account.web.index[CHAT] }));
		settings.claude.splice(settings.claude.indexOf(twinAccount), 1);

		// A sync tool's conflict copy and your "(my edits …)" copy carry the chat ID too: never taken for the note."
		forget();
		const copy = md.replace(/\.md$/, ' (conflict from Laptop 2026-01-31 12-00-00).md');
		const edits = md.replace(/\.md$/, ' (my edits 2026-01-31 1200).md');
		files.set(copy, files.get(md)!);
		files.set(edits, files.get(md)!);
		const c = await runSync(plugin, account);
		expect('adopt: with a conflict copy and a "(my edits …)" copy beside it, the note itself is adopted', !c.stopped && c.adopted === 1 && account.web.index[CHAT]!.md === md, c.stopped ?? account.web.index[CHAT]?.md);

		// Its saved files are found again under their names, so none is downloaded a second time.
		forget();
		files.delete(copy);
		files.delete(edits);
		account.web.downloadFiles = true;
		attach = true;
		updated = '2026-12-02T09:00:00Z';
		const withFile = await runSync(plugin, account);
		const saved = account.web.fileIndex[FILE];
		expect('adopt (files): set-up, the chat has one saved file', !withFile.stopped && typeof saved === 'string' && files.has(saved!), withFile.stopped ?? JSON.stringify(account.web.fileIndex));
		forget();
		account.web.fileIndex = {};
		const fetchedBefore = fileFetches;
		bodies = bodyRequests;
		const d = await runSync(plugin, account);
		expect('adopt (files): the saved file is found by its name, nothing is downloaded or read again', !d.stopped && d.adopted === 1 && account.web.fileIndex[FILE] === saved && fileFetches === fetchedBefore && bodyRequests === bodies && d.filesSaved === 0, d.stopped ?? JSON.stringify({ adopted: d.adopted, index: account.web.fileIndex, fetches: fileFetches - fetchedBefore, bodies: bodyRequests - bodies }));
		account.web.downloadFiles = false;

		// F-351 A note may arrive before the raw data.
		forget();
		const rawText = files.get(json)!;
		files.delete(json);
		const f = await runSync(plugin, account);
		expect('F-351: no duplicate while raw is missing', !f.stopped && !f.adopted && !f.newCount && f.leftForLater === 1 && !account.web.index[CHAT] && !files.has(json));
		files.set(json, rawText);
		expect('F-351: the original is adopted on arrival', (await runSync(plugin, account)).adopted === 1);
		forget();
		const original = files.get(md)!;
		files.delete(md);
		const waiting = all();
		const partial = await runSync(plugin, account);
		expect('F-351: raw first waits without a second filename', !partial.stopped && partial.leftForLater === 1 && all() === waiting && files.get(json) === rawText);
		files.delete(json);
		forget();
		const history = { [CHAT]: keepWeb.index[CHAT]! };
		const learned = mergeIndex(account.web.index, history, p => files.has(p));
		const early = await runSync(plugin, account);
		expect('F-350: history alone cannot trigger a restore or new capture', !learned && !early.stopped && !early.restored.length && early.leftForLater === 1 && !files.has(md) && !files.has(json));
		files.set(md, original);
		files.set(json, rawText);
		expect('F-350: complete arrival releases the chat', mergeIndex(account.web.index, history, p => files.has(p)) === 1);
		forget();
		const distinctNote = original.replaceAll(CHAT, FILE);
		const distinctRaw = rawText.replaceAll(CHAT, FILE);
		files.set(md, distinctNote);
		files.set(json, distinctRaw);
		const previousProject = project;
		project = PROJECT;
		const other = await runSync(plugin, account);
		project = previousProject;
		expect('F-351: a distinct ID sharing a title has its own files', !other.stopped && other.newCount === 1 && account.web.index[CHAT]?.md === md.replace('.md', ` (${CHAT.slice(0, 8)}).md`) && files.get(md) === distinctNote && files.get(json) === distinctRaw, other.stopped ?? JSON.stringify({ added: other.newCount, later: other.leftForLater, note: account.web.index[CHAT]?.md, adopted: other.adopted }));

		// Everything back as it was for the tests below.
		files.clear();
		times.clear();
		for (const [k, v] of snap) Map.prototype.set.call(files, k, v);
		for (const [k, v] of snapTimes) times.set(k, v);
		clock = snapClock;
		for (const k of Object.keys(account.web)) delete (account.web as unknown as Record<string, unknown>)[k];
		Object.assign(account.web, keepWeb);
		({ updated, turns, attach, fileFetches, bodyRequests, requests } = keepState);
		listed.length = keepState.listed;
		reads.length = keepState.reads;
		chatPaths.length = keepState.chatPaths;
	}

	// Include archived chats: off by default, so the archived list is never asked for.
	expect('archived off: only the normal list is read', listed.length > 0 && listed.every((p) => p.includes('archived=false')), listed.join(' | '));
	listed.length = 0;
	account.web.includeArchived = true;
	const r6 = await runSync(plugin, account);
	const archivedMd = 'AI/Claude/Chat/Recent/2026-10-01 Old garden plan.md';
	expect('archived on: both lists read', listed.some((p) => p.includes('archived=false')) && listed.some((p) => p.includes('archived=true')), listed.join(' | '));
	expect('archived on: archived chat saved in its normal folder, chat in both lists kept once', r6.listed === 2 && r6.newCount === 1 && r6.unchanged === 1 && files.get(archivedMd)?.includes('Archived question') === true, `${JSON.stringify({ listed: r6.listed, newCount: r6.newCount, unchanged: r6.unchanged, stopped: r6.stopped })} ${notes().join(' | ')}`);

	{
		// A manually moved and edited note is parked under the mirror of its actual active path.
		const manual = 'Projects/Custom/Vault plan (mine).md';
		const projectNote = 'Projects/Custom/DECISIONS.md';
		const saved = account.web.index[CHAT]!;
		await vault.create(manual, files.get(saved.md)! + '\nMy edit\n');
		await vault.create(projectNote, 'Keep this decision');
		files.delete(saved.md);
		saved.md = manual;
		account.web.separateArchived = true;
		project = PROJECT;
		currentMembership = 'archived';
		const beforeBodies = bodyRequests;
		const stopped = await runSync(plugin, account, (text) => {
			if (text === 'moving archived chats 2 of 2') throw new StopError('Stopped by you.');
		});
		expect('separation: Stop finishes between chats', stopped.archive?.moved === 1 && stopped.stopped === 'Stopped by you.' && saved.md === manual);
		const reconciled = await runSync(plugin, account);
		const manualArchive = 'AI/Claude/Chat/Archived/_External/Projects/Custom/Vault plan (mine).md';
		expect('separation: existing chat moves with its name and edits', reconciled.archive?.moved === 1 && saved.md === manualArchive && files.get(manualArchive)?.includes('My edit') === true, JSON.stringify(reconciled.archive));
		expect('separation: the unrelated project note stays', files.get(projectNote) === 'Keep this decision');
		account.web.separateArchived = false;
		const target = { kind: 'claude', account } as const;
		const listRequestsBefore = listed.length;
		const restored = await restoreSavedChats(plugin, target, () => {});
		expect('separation: turning it off restores original folders and clears the empty archive', restored.report.moved === 2 && saved.md === manual && files.has(archivedMd) && !folders.has('AI/Claude/Chat/Archived'));
		account.web.separateArchived = true;
		const local = await separateSavedChats(plugin, target, () => {});
		expect('separation: re-enabling uses last known status without a provider request', local.report.moved === 2 && !local.unresolved && listed.length === listRequestsBefore && saved.md === manualArchive);
		currentMembership = 'active';
		const returned = await runSync(plugin, account);
		expect('separation: unchanged unarchive restores the manual folder', returned.archive?.moved === 1 && files.has(manual) && !files.has(manualArchive));
		expect('separation: archive changes cause no body requests', bodyRequests === beforeBodies);

		{
			// Adopt + archive (added by audit 2026-12-11; the ledger said "not covered by a test"): an
			// archived chat's note lies in the archive folder and the history is lost. It is taken over
			// where it lies and marked as filed there, so archive filing does not move it a second time;
			// unarchived later, it goes back to an active folder.
			const snap = new Map(files);
			const snapFolders = new Set(folders);
			const snapTimes = new Map(times);
			const snapClock = clock;
			const keepWeb = structuredClone(account.web);
			const keepEntry = structuredClone(saved);
			const keepState = { fileFetches, bodyRequests, requests, listed: listed.length, reads: reads.length, chatPaths: chatPaths.length };
			currentMembership = 'archived';
			const parked = await runSync(plugin, account);
			const root = saved.archive?.root;
			const forget = () => {
				delete account.web.index[CHAT];
				account.web.listCatalog = undefined;
			};
			forget();
			const lying = [...files.keys()].sort().join(' | ');
			const ad = await runSync(plugin, account);
			const e = account.web.index[CHAT];
			expect('adopt (archive): set-up, the archived chat lies in the archive folder', parked.archive?.moved === 1 && !!root && files.has(manualArchive), JSON.stringify({ archive: parked.archive, root }));
			expect('adopt (archive): an archived chat lying in the archive folder is taken over there and marked as filed', !ad.stopped && ad.adopted === 1 && e?.md === manualArchive && e.archive?.root === root && !!e.archive?.active, ad.stopped ?? JSON.stringify({ adopted: ad.adopted, md: e?.md, archive: e?.archive }));
			expect('adopt (archive): it is not moved a second time, no file appears or goes', (ad.archive?.moved ?? 0) === 0 && !ad.archive?.failed.length && [...files.keys()].filter((p) => p !== 'log.md').sort().join(' | ') === lying.split(' | ').filter((p) => p !== 'log.md').join(' | '), JSON.stringify({ archive: ad.archive, now: [...files.keys()].sort(), before: lying }));
			const quiet = await runSync(plugin, account);
			expect('adopt (archive): the next sync leaves it where it is', !quiet.adopted && (quiet.archive?.moved ?? 0) === 0 && account.web.index[CHAT]?.md === manualArchive, JSON.stringify(quiet.archive));
			currentMembership = 'active';
			const back = await runSync(plugin, account);
			const home = account.web.index[CHAT]?.md ?? '';
			expect('adopt (archive): unarchived later, the adopted chat goes back to an active folder', back.archive?.moved === 1 && !files.has(manualArchive) && files.has(home) && !home.startsWith(`${root}/`) && files.get(home)?.includes('My edit') === true, JSON.stringify({ archive: back.archive, home }));

			// Everything back as it was for the tests below (the entry object itself too: `saved` is used on).
			files.clear();
			times.clear();
			for (const [k, v] of snap) Map.prototype.set.call(files, k, v);
			for (const [k, v] of snapTimes) times.set(k, v);
			clock = snapClock;
			folders.clear();
			for (const f of snapFolders) folders.add(f);
			for (const k of Object.keys(account.web)) delete (account.web as unknown as Record<string, unknown>)[k];
			Object.assign(account.web, keepWeb);
			for (const k of Object.keys(saved)) delete (saved as unknown as Record<string, unknown>)[k];
			Object.assign(saved, keepEntry);
			account.web.index[CHAT] = saved;
			({ fileFetches, bodyRequests, requests } = keepState);
			listed.length = keepState.listed;
			reads.length = keepState.reads;
			chatPaths.length = keepState.chatPaths;
		}

		// A second account shares the same configured root, with flat archives and a custom raw folder.
		const second = addAccount(settings, 'claude', 'Second') as typeof account;
		settings.rawRootOn = false;
		Object.assign(second.web, {
			orgId: '55555555-5555-4555-8555-555555555555', secretId: 'synthetic', cloudSessions: false, downloadFiles: false,
			includeArchived: true, separateArchived: true, projectSubfolders: false, onlyProjects: true,
			projects: [PROJECT.uuid, ':no-project'], customProjectFolders: true,
			projectFolders: { [PROJECT.uuid]: 'Projects/Second' }, chatRawFolder: 'Raw/Second',
			projectRawFolders: { [PROJECT.uuid]: 'Raw/Second/Custom' },
		});
		currentMembership = 'archived';
		// The same login as Main stops before anything is written: by its user (the login check),
		// and, where the site does not say, by Main's chats in its list.
		const filesBefore = files.size;
		userOf[second.id] = `user-${account.id}`;
		const ownOrg = second.web.orgId;
		second.web.orgId = ORG;
		const same = await runSync(plugin, second);
		expect('same login: the same claude.ai user in the same organization as another account stops the sync, nothing written', (same.stopped ?? '').startsWith('This login (user-') && (same.stopped ?? '').includes('is already used by the account "Main"') && same.newCount === 0 && files.size === filesBefore && !Object.keys(second.web.index).length, same.stopped ?? '');
		// One claude.ai user in several organizations (a personal one and Team ones) is several accounts (#131).
		second.web.orgId = ownOrg;
		const otherOrg = await runSync(plugin, second);
		expect('same login, other organization (#131): the login check lets it through and remembers the user', !(otherOrg.stopped ?? '').includes('is already used by the account') && second.web.loginUser === `user-${account.id}`, otherOrg.stopped ?? '');
		delete second.web.loginUser;
		delete second.web.loginEmail;
		delete userOf[second.id];
		const byChats = await runSync(plugin, second);
		expect('same login: chats another account already saved stop the sync, nothing written', (byChats.stopped ?? '').startsWith('These are the chats of "Main"') && byChats.newCount === 0 && files.size === filesBefore && !Object.keys(second.web.index).length, byChats.stopped ?? '');
		// The fake claude.ai serves Main's chats to every account, so for the folder checks below
		// Main's sync history is set aside: the second account then stands for another person.
		// The rule itself: whoever saved a chat first keeps syncing; the later copy stops.
		const row = (synced: string) => ({ updated_at: 'x', json: 'j', md: 'm', synced });
		const early = { label: 'Early', web: { index: { [CHAT]: row('2026-11-01T00:00:00Z') } } } as unknown as typeof account;
		const late = { label: 'Late', web: { index: { [CHAT]: row('2026-11-27T00:00:00Z') } } } as unknown as typeof account;
		const fresh = { label: 'Fresh', web: { index: {} } } as unknown as typeof account;
		const listedRows = [{ uuid: CHAT, name: 'c', created_at: 'x', updated_at: 'x' }];
		expect('same login rule: the account that saved first keeps syncing, the later copy and a new account stop',
			sameClaudeLogin([early, late], early, listedRows) === null && sameClaudeLogin([early, late], late, listedRows)?.label === 'Early' && sameClaudeLogin([early, fresh], fresh, listedRows)?.shared === 1);
		const mainIndex = account.web.index;
		account.web.index = {};
		// Another person's chats are not in this vault either: with Main's notes left in place the
		// second account would take them over by chat ID (adopt.ts) instead of saving its own.
		const mainNotes = [...files].filter(([p, text]) => p.endsWith('.md') && [CHAT, ARCHIVED].some((id) => text.includes(`uuid: ${id}`)));
		for (const [p] of mainNotes) Map.prototype.delete.call(files, p);
		const secondSync = await runSync(plugin, second);
		const secondRoot = `${second.web.chatFolder}/Archived/_Accounts/claude-${second.id}`;
		const secondProject = second.web.index[CHAT]!;
		const secondLoose = second.web.index[ARCHIVED]!;
		expect('separation: a shared root has isolated flat account paths', secondSync.newCount === 2 && [secondProject, secondLoose].every((e) => e.md.slice(0, e.md.lastIndexOf('/')) === secondRoot), secondSync.stopped ?? notes().join(' | '));
		expect('separation: the explicit project raw override takes precedence', secondProject.json.startsWith('Raw/Second/Custom/') && !secondProject.json.includes('/Archived/'));
		expect('separation: the account raw folder has its own archive mirror', secondLoose.json.startsWith(`Raw/Second/Archived/_Accounts/claude-${second.id}/`));
		currentMembership = 'active';
		const secondReturn = await runSync(plugin, second);
		expect('separation: a new archived chat returns to its configured active project', secondReturn.archive?.moved === 1 && secondProject.md.startsWith('Projects/Second/') && secondProject.json.startsWith('Raw/Second/Custom/'));
		account.web.index = mainIndex;
		for (const [p, text] of mainNotes) Map.prototype.set.call(files, p, text);
		// The stand-in for another person goes again: it holds the same chats as Main.
		settings.claude.splice(settings.claude.indexOf(second), 1);
	}
	settings.rawRootOn = true;
	project = null;

	// Quick check: an unchanged chat's .json is not read again once a full check found its files there.
	const raw = account.web.index[CHAT]!.json;
	const rawReads = async () => {
		reads.length = 0;
		const r = await runSync(plugin, account);
		return { r, read: reads.filter((p) => p === raw).length };
	};
	account.web.downloadFiles = true;
	attach = true;
	updated = '2026-11-09T08:00:00Z';
	const q1 = await runSync(plugin, account);
	const saved = account.web.fileIndex[FILE];
	expect('quick: the continued chat and its file are saved', q1.changedCount === 1 && !!saved && files.has(saved) && fileFetches === 1, JSON.stringify({ changed: q1.changedCount, saved, fileFetches, stopped: q1.stopped }));
	const q2 = await rawReads();
	expect('quick: the first check of the saved chat reads its .json', q2.read === 1 && !!account.web.index[CHAT]!.quick, String(q2.read));
	const q3 = await rawReads();
	expect('quick: then its .json is not read, nothing fetched', q3.read === 0 && fileFetches === 1 && q3.r.backfilledChats === 0, String(q3.read));
	files.delete(saved!);
	const q4 = await rawReads();
	expect('quick: a deleted file brings the full check back and is fetched again', q4.read === 1 && fileFetches === 2 && files.has(account.web.fileIndex[FILE]!), JSON.stringify({ read: q4.read, fileFetches }));
	expect('quick: then quiet again', (await rawReads()).read === 0);
	buildTime++;
	expect('quick: a new plugin build reads it once more', (await rawReads()).read === 1);
	expect('quick: and then not', (await rawReads()).read === 0);
	files.set(raw, files.get(raw)!.replace('First question', 'First question, changed on disk'));
	expect('quick: a raw file changed on disk is read again', (await rawReads()).read === 1);
	// Audit 2026-11-24: the shortcut must give the same result as the full check in the two cases
	// the folder check (chatFileDeleted) cannot see.
	// (1) The note moved to another folder, then a saved file deleted from the old one: the full
	//     check fetches it again (it is missing), so the quick check must not skip the chat.
	expect('quick: quiet before the move', (await rawReads()).read === 0);
	const oldMd = account.web.index[CHAT]!.md;
	const movedMd = `AI/Claude/Moved/${oldMd.split('/').pop()}`;
	folders.add('AI/Claude/Moved');
	files.set(movedMd, files.get(oldMd)!);
	files.delete(oldMd);
	followRename(settings, oldMd, movedMd);
	const fetchesBeforeMove = fileFetches;
	const moved = await rawReads();
	expect('quick: a moved note alone changes nothing (as the full check)', moved.read === 0 && fileFetches === fetchesBeforeMove && account.web.index[CHAT]!.md === movedMd, JSON.stringify({ read: moved.read, fileFetches }));
	files.delete(account.web.fileIndex[FILE]!);
	const afterMoveDelete = await rawReads();
	expect('quick: after the move, a deleted saved file is still fetched again', afterMoveDelete.read === 1 && fileFetches === fetchesBeforeMove + 1 && files.has(account.web.fileIndex[FILE]!), JSON.stringify({ read: afterMoveDelete.read, fileFetches, path: account.web.fileIndex[FILE] }));
	expect('quick: and then quiet again', (await rawReads()).read === 0);
	// (2) The chat view could not be read: the full check asks for it again next run, so the
	//     shortcut must not skip the chat until it was read once.
	let viewAnswer: unknown = null;
	let views = 0;
	ClaudeApi.prototype.readConversation = async () => { views++; return viewAnswer; };
	updated = '2026-11-10T08:00:00Z';
	const unread = await rawReads();
	expect('quick: a continued chat whose chat view could not be read is saved', unread.r.changedCount === 1 && unread.r.viewNotRead.length === 1, JSON.stringify({ changed: unread.r.changedCount, viewNotRead: unread.r.viewNotRead }));
	const viewsBefore = views;
	await rawReads();
	await rawReads();
	expect('quick: the chat view is asked for again on every run until it is read', views === viewsBefore + 2, `${views - viewsBefore} of 2`);
	viewAnswer = {};
	await rawReads();
	const viewsRead = views;
	expect('quick: once read, the chat is quiet again', (await rawReads()).read === 0 && views === viewsRead);

	{
		// F-file-rules: groups, endings and a largest size leave downloads out (issue #119, Pascal's idea).
		const fetchesBefore = fileFetches;
		settings.fileRules = { skipGroups: ['text'] };
		files.delete(account.web.fileIndex[FILE]!);
		const left = await rawReads();
		expect('file rules: a text file is left out, not fetched, and the log says so', fileFetches === fetchesBefore && left.r.filesRuledOut === 1 && isRuledMark(account.web.fileIndex[FILE]) && (files.get('log.md') ?? '').includes('1 file left out by your file rules'), JSON.stringify({ fetched: fileFetches - fetchesBefore, ruled: left.r.filesRuledOut, mark: account.web.fileIndex[FILE] }));
		const quiet = await rawReads();
		expect('file rules: then quiet, nothing asked for again', quiet.read === 0 && fileFetches === fetchesBefore && !quiet.r.filesRuledOut, JSON.stringify({ read: quiet.read, fetched: fileFetches - fetchesBefore }));
		settings.fileRules = { skipEndings: 'pdf, .TXT' };
		const byEnding = await rawReads();
		expect('file rules: changed rules look at it again; a listed ending leaves it out', byEnding.read === 1 && fileFetches === fetchesBefore && byEnding.r.filesRuledOut === 1, JSON.stringify({ read: byEnding.read, ruled: byEnding.r.filesRuledOut }));
		settings.fileRules = { maxMb: 0.000001 };
		const bySize = await rawReads();
		expect('file rules: a file over the largest size is left out unfetched (size from claude.ai)', fileFetches === fetchesBefore && bySize.r.filesRuledOut === 1, JSON.stringify({ fetched: fileFetches - fetchesBefore, ruled: bySize.r.filesRuledOut }));
		delete settings.fileRules;
		const allowed = await rawReads();
		const path = account.web.fileIndex[FILE]!;
		const note = files.get(account.web.index[CHAT]!.md) ?? '';
		expect('file rules: allowed again, the next sync saves it and the note links it', fileFetches === fetchesBefore + 1 && files.has(path) && !isRuledMark(path) && note.includes(`[[${path}`), JSON.stringify({ fetched: fileFetches - fetchesBefore, path, note: note.split('\n').filter((l) => l.includes('notes')) }));
		expect('file rules: and then quiet again', (await rawReads()).read === 0);
	}

	{
		// F-redraw-all: "Redraw all notes" draws every saved note again from its raw file, no request.
		const e = account.web.index[CHAT]!;
		const current = files.get(e.md)!;
		// A note drawn by an older plugin (it wrote "## Human"), as the plugin left it (fingerprint matches).
		const older = current.replace(/## You/g, '## Human');
		files.set(e.md, older);
		e.noteHash = noteHash(older);
		const bodiesBefore = bodyRequests;
		const quiet = await runSync(plugin, account);
		expect('redraw: without the ask, an unchanged chat keeps its older note', files.get(e.md) === older && !quiet.redrawnAll);
		settings.redrawAll = '2026-12-08T10:00:00.000Z';
		const r = await runSync(plugin, account);
		expect('redraw: asked, the note is drawn again from its raw file, nothing fetched', files.get(e.md) === current && r.redrawnAll?.length === 1 && bodyRequests === bodiesBefore && e.redrawn === settings.redrawAll, JSON.stringify({ redrawn: r.redrawnAll, bodies: bodyRequests - bodiesBefore }));
		expect('redraw: the log says so', (files.get('log.md') ?? '').includes('1 note redrawn from its raw file'));
		const again = await runSync(plugin, account);
		expect('redraw: done once per ask', !again.redrawnAll && files.get(e.md) === current);
		// Audit 2026-12-08: your unread mark keeps its value through a redraw.
		const unreadOff = current.replace(/## You/g, '## Human').replace(/^unread: true$/m, 'unread: false');
		files.set(e.md, unreadOff);
		e.noteHash = noteHash(unreadOff); // as an older plugin left it; unread is yours to change
		settings.redrawAll = '2026-12-08T10:30:00.000Z';
		const kept = await runSync(plugin, account);
		const afterUnread = files.get(e.md) ?? '';
		expect('redraw: your unread mark keeps its value', unreadOff.includes('unread: false') && afterUnread.includes('unread: false') && afterUnread.includes('## You') && kept.redrawnAll?.length === 1 && !kept.edits.copies.length, afterUnread.split('\n').slice(0, 12).join(' | '));
		files.set(e.md, current);
		e.noteHash = noteHash(current);
		// A note you edited follows "When an edited note gets an update" (default: your version kept as a copy).
		const mine = current.replace('First question', 'First question (my note)').replace(/## You/g, '## Human');
		files.set(e.md, mine);
		settings.redrawAll = '2026-12-08T11:00:00.000Z';
		const edited = await runSync(plugin, account);
		const copy = [...files.keys()].find((p) => p.includes('(my edits') && files.get(p) === mine);
		expect('redraw: an edited note is redrawn, your version kept as a copy', files.get(e.md) === current && !!copy && edited.edits.copies.length === 1, JSON.stringify({ copy, copies: edited.edits.copies }));
		if (copy) files.delete(copy);
		delete settings.redrawAll;
	}

	{
		// F-file-rules (audit 2026-12-08): a file only the chat view names (a file Claude made) that the
		// rules left out is looked at again once the rules change, like a file in the chat itself.
		const VIEW_FILE = '66666666-6666-4666-8666-666666666666';
		viewAnswer = { update: { contentBlocks: [{ displayContent: { multiFile: { files: [{ attachmentId: VIEW_FILE, title: 'bracket.stl', fileSize: 5 }] } } }] } };
		settings.fileRules = { skipGroups: ['cad'] };
		updated = '2026-11-10T09:00:00Z';
		const fetchesBefore = fileFetches;
		const left = await runSync(plugin, account);
		expect('file rules: a file only the chat view names is left out too', isRuledMark(account.web.fileIndex[VIEW_FILE]) && fileFetches === fetchesBefore && left.filesRuledOut === 1, JSON.stringify({ mark: account.web.fileIndex[VIEW_FILE], ruled: left.filesRuledOut }));
		delete settings.fileRules;
		await runSync(plugin, account);
		const path = account.web.fileIndex[VIEW_FILE];
		expect('file rules: allowed again, a file only the chat view names is saved at the next sync', !!path && !isRuledMark(path) && files.has(path) && fileFetches === fetchesBefore + 1, JSON.stringify({ path, fetched: fileFetches - fetchesBefore }));
		expect('file rules: and the note links it at once (the chat did not change)', (files.get(account.web.index[CHAT]!.md) ?? '').includes('bracket.stl]]'), (files.get(account.web.index[CHAT]!.md) ?? '').split('\n').filter((l) => l.includes('bracket')).join(' | '));
		// Audit 2026-12-08: a file claude.ai gives no size for is judged again by its real size once fetched.
		const NO_SIZE = '77777777-7777-4777-8777-777777777777';
		viewAnswer = { update: { contentBlocks: [{ displayContent: { multiFile: { files: [{ attachmentId: NO_SIZE, title: 'big.pdf' }] } } }] } };
		settings.fileRules = { maxMb: 0.000001 };
		updated = '2026-11-10T09:30:00Z';
		const fetchesBig = fileFetches;
		const big = await runSync(plugin, account);
		expect('file rules: a file of unknown size is fetched, then left out by its real size', fileFetches === fetchesBig + 1 && isRuledMark(account.web.fileIndex[NO_SIZE]) && big.filesRuledOut === 1, JSON.stringify({ fetched: fileFetches - fetchesBig, mark: account.web.fileIndex[NO_SIZE], ruled: big.filesRuledOut }));
		delete settings.fileRules;
		delete account.web.fileIndex[NO_SIZE];
		viewAnswer = {};
		if (path) files.delete(path);
		delete account.web.fileIndex[VIEW_FILE];
		delete account.web.index[CHAT]!.ruled;
	}

	// Issue #46: on some account plans claude.ai answers ReadConversation with 403
	// "blocked_by_org_tier". The chat is still saved (without chat-view files), the sync goes on,
	// and the call is not repeated for the other chats of that run. Any other 403 still stops.
	const NOT_OFFERED = JSON.stringify({ code: 'permission_denied', message: 'This isn’t available for your account.', details: [{ type: 'google.rpc.ErrorInfo', debug: { reason: 'feature_not_available', metadata: { sub_reason: 'blocked_by_org_tier' } } }] });
	expect('#46: a "not offered for this plan" 403 is told apart from a plain 403', chatViewNotOffered(NOT_OFFERED) && !chatViewNotOffered('{"code":"permission_denied","message":"Forbidden"}'));
	let rpcCalls = 0;
	let rpcAnswer = { status: 403, contentType: 'application/json', bytes: new ArrayBuffer(0), text: NOT_OFFERED };
	ClaudeApi.prototype.rpc = async () => { rpcCalls++; return rpcAnswer; };
	ClaudeApi.prototype.readConversation = realReadConversation;
	const direct = new ClaudeApi(ORG, () => 'k');
	const v1 = await direct.readConversation(CHAT);
	const v2 = await direct.readConversation(ARCHIVED);
	expect('#46: not offered: no chat view, asked only once', v1 === null && v2 === null && direct.chatViewUnavailable && rpcCalls === 1, String(rpcCalls));
	rpcAnswer = { ...rpcAnswer, text: '{"code":"permission_denied","message":"Forbidden"}' };
	const plain = await new ClaudeApi(ORG, () => 'k').readConversation(CHAT).then(() => 'no stop', (e: unknown) => (e instanceof Error ? e.message : String(e)));
	expect('#46: any other 403 still stops the sync, with the shared login message', plain.includes(loginStopText('claude.ai', 403)), plain);
	rpcAnswer = { ...rpcAnswer, text: NOT_OFFERED };

	// Issue #46, part 2: on such an account the Claude-made files are found by their paths in the
	// chat's tool calls (chat JSON with render_all_tools=true) and fetched like the chat view does
	// (…/conversations/<chat>/wiggle/download-file?path=…). Real request code, fake network.
	const OUT = '/mnt/user-data/outputs/report.md';
	const OUT2 = '/mnt/user-data/outputs/sub/data.csv';
	let outPaths = [OUT];
	let outputStatus = 200;
	let outputCalls = 0;
	const urls: string[] = [];
	const toolsChat = () => {
		const c = chat();
		return { ...c, chat_messages: [...c.chat_messages, { uuid: 'tools', sender: 'assistant', text: '', created_at: '2026-11-06T09:00:00Z', content: [
			{ type: 'tool_use', name: 'present_files', input: { filepaths: outPaths } },
			{ type: 'tool_use', name: 'bash_tool', input: { command: 'cp a /mnt/user-data/outputs/in-a-command.md' } },
			{ type: 'text', text: '/mnt/user-data/outputs/only-mentioned.md' },
		] }] };
	};
	const answer = (status: number, body: string, type: string) => ({ status, headers: { 'content-type': type }, text: body, arrayBuffer: new TextEncoder().encode(body).buffer });
	testHooks.requestUrl = async (r) => {
		const u = new URL(r.url);
		urls.push(u.pathname + u.search);
		if (u.pathname === `/api/organizations/${ORG}/conversations/${CHAT}/wiggle/download-file`) {
			outputCalls++;
			return outputStatus === 200 ? answer(200, 'report', 'application/octet-stream') : answer(outputStatus, '{"type":"error"}', 'application/json');
		}
		if (u.pathname === `/api/organizations/${ORG}/chat_conversations/${CHAT}` && u.searchParams.get('render_all_tools') === 'true') return answer(200, JSON.stringify(toolsChat()), 'application/json');
		throw new Error('unexpected request ' + r.url);
	};
	expect('#46 paths: only exact output paths in tool calls count', JSON.stringify(outputFiles(toolsChat(), CHAT).map((f) => f.output?.path)) === JSON.stringify([OUT]));
	expect('#46 paths: odd paths are refused', isOutputPath(OUT2) && ![OUTPUTS_DIR, `${OUTPUTS_DIR}a/../b`, `${OUTPUTS_DIR}x/`, '/mnt/user-data/uploads/a.md', `${OUTPUTS_DIR}a\nb`, `${OUTPUTS_DIR}./a`].some(isOutputPath));
	expect('#46 paths: the download address carries the path encoded', new ClaudeApi(ORG, () => 'k').outputFilePath(CHAT, OUT).endsWith(`/conversations/${CHAT}/wiggle/download-file?path=%2Fmnt%2Fuser-data%2Foutputs%2Freport.md`));

	chatBody = toolsChat;
	const chatPathsBefore = chatPaths.length;
	updated = '2026-11-11T08:00:00Z';
	turns = [...turns, 'Fourth question'];
	const blocked = await runSync(plugin, account);
	const outSaved = account.web.fileIndex[outputKey(CHAT, OUT)] ?? '';
	expect('#46 paths: the Claude-made file is saved in Artifacts and linked from the note', outSaved.includes('/Artifacts/') && outSaved.endsWith('/report.md') && files.has(outSaved) && files.get(account.web.index[CHAT]!.md)!.includes('report.md'), outSaved);
	expect('#46 paths: paths only mentioned in text or commands are not fetched', outputCalls === 1 && !urls.some((u) => u.includes('only-mentioned') || u.includes('in-a-command')), urls.join(' | '));
	expect('#119: the chat itself is asked for with every tool step; no second request for the paths', chatPaths.length > chatPathsBefore && chatPaths.slice(chatPathsBefore).every((p) => p.includes('render_all_tools=true')) && !urls.some((u) => u.includes('/chat_conversations/')), [...chatPaths.slice(chatPathsBefore), ...urls].join(' | '));
	expect('#46 paths: the log says the files were looked up by path', (files.get('log.md') ?? '').includes('looked up by path instead (1 chats)'));

	updated = '2026-11-11T09:00:00Z';
	turns = [...turns, 'Fifth question'];
	await runSync(plugin, account);
	expect('#46 paths: a saved file is not fetched again', outputCalls === 1, String(outputCalls));

	outPaths = [OUT, OUT2];
	outputStatus = 403;
	updated = '2026-11-11T10:00:00Z';
	turns = [...turns, 'Sixth question'];
	const refused = await runSync(plugin, account);
	expect('#46 paths: a refused file does not stop the sync and is tried again later', !refused.stopped && refused.changedCount === 1 && refused.filesSkipped.some((f) => f.includes('data.csv') && f.includes('will retry')) && account.web.fileIndex[outputKey(CHAT, OUT2)] === undefined, JSON.stringify({ stopped: refused.stopped, skipped: refused.filesSkipped }));
	outputStatus = 404;
	updated = '2026-11-11T11:00:00Z';
	turns = [...turns, 'Seventh question'];
	await runSync(plugin, account);
	const goneCalls = outputCalls;
	updated = '2026-11-11T12:00:00Z';
	turns = [...turns, 'Eighth question'];
	await runSync(plugin, account);
	expect('#46 paths: a file gone from claude.ai (404) is remembered and not asked for again', (account.web.fileIndex[outputKey(CHAT, OUT2)] ?? '').startsWith('skipped: ') && outputCalls === goneCalls, `${account.web.fileIndex[outputKey(CHAT, OUT2)]} ${outputCalls - goneCalls}`);

	// Issue #119: what claude.ai's tool steps show in the chat reaches the note. The chat comes with
	// every tool step (render_all_tools=true); pictures, widgets and sources are shown, unknown
	// result kinds are named in the log, and long tool text is cut in the raw file.
	const PIC = '66666666-6666-4666-8666-666666666666';
	const OWN = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
	const SENT = '77777777-7777-4777-8777-777777777777';
	const REFUSED = '88888888-8888-4888-8888-888888888888';
	const realSoft = ClaudeApi.prototype.getSentFile;
	let refusedAsked = 0;
	ClaudeApi.prototype.getSentFile = async (id: string) => {
		if (id === REFUSED) refusedAsked++;
		return id === SENT ? { status: 200, bytes: new TextEncoder().encode('zip').buffer } : { status: 403, bytes: null };
	};
	const LONG119 = 'x'.repeat(60_000);
	const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0, 0, 0, 0]).buffer;
	const realGetFile = ClaudeApi.prototype.getFile;
	ClaudeApi.prototype.getFile = async (id: string) => { fileFetches++; return id === PIC ? WEBP : new TextEncoder().encode('notes').buffer; };
	const shownChat = () => {
		const c = chat();
		return { ...c, chat_messages: [...c.chat_messages,
			{ uuid: 'u119', sender: 'human', text: 'Show me apples', created_at: '2026-11-06T09:00:00Z', files: [{ file_uuid: OWN, file_name: 'mine.png', file_kind: 'image' }], content: [{ type: 'image', file_uuid: OWN }, { type: 'text', text: 'Show me apples' }] },
			{ uuid: 'a119', sender: 'assistant', text: '', created_at: '2026-11-06T09:00:00Z', content: [
				{ type: 'tool_use', id: 't1', name: 'image_search', input: { query: 'apple' } },
				{ type: 'tool_result', tool_use_id: 't1', name: 'image_search', content: [{ type: 'text', text: 'found' }, { type: 'image_gallery', images: [{ url: 'https://img.example/a.jpg', title: 'Red [apple]', page_url: 'https://page.example/a' }, { url: 'javascript:alert(1)', title: 'bad' }] }] },
				{ type: 'tool_use', id: 't2', name: 'web_search', input: { query: 'apple facts' } },
				{ type: 'tool_result', tool_use_id: 't2', name: 'web_search', content: [{ type: 'knowledge', title: 'Apple facts', url: 'https://facts.example/apple', metadata: { site_name: 'Facts' } }, { type: 'knowledge', title: 'Apple facts again', url: 'https://facts.example/apple' }] },
				{ type: 'text', text: 'Here is a chart.' },
				{ type: 'tool_use', id: 'w1', name: 'mcp__visualize__show_widget', input: { title: 'Apple chart', widget_code: '<svg width="100%" viewBox="0 0 680 120" role="img"><g class="c-gray"><rect width="5" height="5"/><text class="th">Apples</text></g></svg>' } },
				{ type: 'tool_use', id: 'w2', name: 'show_widget', input: { title: 'Apple quiz', widget_code: '<div>Pick one</div><script>1</script>' } },
				{ type: 'tool_use', id: 'w3', name: 'visualize:show_widget', input: { title: 'Plain chat drawing', widget_code: '<svg viewBox="0 0 10 10"></svg>' } },
				{ type: 'tool_use', id: 't5', name: 'WebSearch', input: { query: 'pears' } },
				{ type: 'tool_result', tool_use_id: 't5', name: 'WebSearch', content: [{ type: 'text', text: 'Pear [guide]\nhttps://pears.example/guide\n\nPear news\nhttps://pears.example/news\n' }] },
				{ type: 'tool_use', id: 't6', name: 'WebFetch', input: { url: 'https://pears.example/fetched', prompt: 'x' } },
				{ type: 'tool_result', tool_use_id: 't6', name: 'WebFetch', content: [{ type: 'text', text: 'page' }] },
				{ type: 'tool_use', id: 't7', name: 'WebFetch', input: { url: 'https://pears.example/failed', prompt: 'x' } },
				{ type: 'tool_result', tool_use_id: 't7', name: 'WebFetch', is_error: true, content: [{ type: 'text', text: '404' }] },
				{ type: 'tool_use', id: 't8', name: 'SendUserFile', input: { files: ['/mnt/out/Gone report.pdf'] } },
				{ type: 'tool_use', id: 't9', name: 'SendUserFile', input: { files: ['/home/claude/Sent.zip', '/home/claude/Refused.zip'] } },
				{ type: 'tool_result', tool_use_id: 't9', name: 'SendUserFile', content: [{ type: 'text', text: `2 files delivered to user.\n  /home/claude/Sent.zip → file_uuid: ${SENT}\n  /home/claude/Refused.zip → file_uuid: ${REFUSED}\nEach file shows as a card` }] },
				{ type: 'tool_use', id: 'd1', name: 'mcp__widgets__chart_display_v0', input: { title: 'Fruit | sales', style: 'bar', x_axis: { data: ['May', 'June'] }, y_axis: { title: 'kg' }, series: [{ name: 'Apples', values: [1, 2] }, { name: 'Pears', values: [3] }] } },
				{ type: 'tool_use', id: 'd2', name: 'places_map_display_v0', input: { locations: [{ name: 'Old [mill]', latitude: -22.5, longitude: 17.1, place_id: 'x', notes: 'Closed Mondays' }, { name: 'Nowhere', latitude: 'x', longitude: 1 }] } },
				{ type: 'tool_use', id: 'd3', name: 'mcp__widgets__link_preview_display_v0', input: { links: [{ url: 'https://link.example/a', title: 'A link', domain: 'link.example', snippet: 'About <b>it</b>' }, { url: 'javascript:1', title: 'Bad' }], summary: 's' } },
				{ type: 'tool_use', id: 'd4', name: 'mcp__widgets__starter_tasks_display_v0', input: { tasks: [{ title: 'Try this', description: 'A first step', prompt: 'p' }], summary: 's' } },
				{ type: 'tool_use', id: 'doc1', name: 'mcp__claude-artifacts__create_from_type', input: { slug: 'x', title: 'My [doc]' } },
				{ type: 'tool_result', tool_use_id: 'doc1', name: 'mcp__claude-artifacts__create_from_type', content: [{ type: 'text', text: 'url: https://claude.ai/artifact/DOC119 from https://claude.ai/artifact/TYPE119' }] },
				{ type: 'tool_use', id: 'doc2', name: 'mcp__Claude_Docs__batch', input: { container: { kind: 'project', create: { artifact: 'https://claude.ai/artifact/DOC119', name: 'My [doc]' } } } },
				{ type: 'tool_use', id: 't3', name: 'computer', input: { action: 'screenshot' } },
				{ type: 'tool_result', tool_use_id: 't3', name: 'computer', content: [{ type: 'image', file_uuid: PIC, preview_url: '/p', thumbnail_url: '/t' }] },
				{ type: 'tool_use', id: 't4', name: 'Bash', input: { command: 'cat big.log' } },
				{ type: 'tool_result', tool_use_id: 't4', name: 'Bash', content: [{ type: 'text', text: LONG119 }, { type: 'map_card', place: 'Orchard' }] },
				{ type: 'text', text: 'Done.' },
			] },
			// claude.ai's own artifacts tool (a research report, a document, code): the content sits in the step.
			{ uuid: 'a120', sender: 'assistant', text: '', created_at: '2026-11-06T09:05:00Z', content: [
				{ type: 'text', text: 'Here is the report.' },
				{ type: 'tool_use', id: 'ar1', name: 'artifacts', input: { command: 'create', id: 'report-1', type: 'text/markdown', title: 'Apple report: [2026]', content: '# Apples\n\nRed and green.\n', md_citations: [] } },
				{ type: 'tool_result', tool_use_id: 'ar1', name: 'artifacts', content: [{ type: 'text', text: 'OK' }] },
				{ type: 'tool_use', id: 'ar2', name: 'artifacts', input: { command: 'update', id: 'report-1', old_str: 'Red and green.', new_str: 'Red, green and yellow.' } },
				{ type: 'tool_use', id: 'ar3', name: 'artifacts', input: { command: 'create', id: 'code-1', type: 'application/vnd.ant.code', language: 'python', title: 'count.py', content: 'print(1)\n' } },
				{ type: 'tool_use', id: 'ar4', name: 'artifacts', input: { command: 'create', id: 'pic-1', type: 'image/svg+xml', title: 'Apple drawing', content: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"></svg>' } },
				{ type: 'tool_use', id: 'ar5', name: 'artifacts', input: { command: 'update', id: 'ghost', old_str: 'a', new_str: 'b' } },
				{ type: 'text', text: 'All done.' },
			] }] };
	};
	chatBody = shownChat;
	updated = '2026-11-11T12:30:00Z';
	const shown = await runSync(plugin, account);
	const e119 = account.web.index[CHAT]!;
	const note119 = files.get(e119.md) ?? '';
	const savedAs = (key: string) => account.web.fileIndex[key] ?? '';
	expect('#119: the pictures of an image search are shown, each linked to its page; odd addresses left out', note119.includes('[![Red apple|240](<https://img.example/a.jpg>)](<https://page.example/a>)') && !note119.includes('javascript:'), note119);
	expect('#119: the web sources of the steps sit in a folded list, each address once', note119.includes('> [!info]- Sources (1)\n> - [Apple facts](<https://facts.example/apple>) · Facts'), note119);
	const svg119 = files.get(savedAs('widget:w1')) ?? '';
	expect('#119: an SVG widget is saved as a picture and shown', savedAs('widget:w1').endsWith('/Artifacts/2026-11-06 Plan the vault/Apple chart.svg') && svg119.startsWith('<svg') && note119.includes(`![[${savedAs('widget:w1')}]]`), savedAs('widget:w1'));
	expect('#119: the saved SVG shows on its own: SVG namespace and claude.ai\'s widget classes inside, the drawing unchanged', svg119.startsWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 680 120" role="img" width="680" height="120"><style>') && svg119.includes('<style>') && svg119.includes('.c-gray>rect') && svg119.includes('prefers-color-scheme:dark') && svg119.includes('<g class="c-gray"><rect width="5" height="5"/><text class="th">Apples</text></g></svg>'), svg119.slice(0, 200));
	expect('#119: an HTML widget is saved as a page of its own, its code unchanged', (files.get(savedAs('widget:w2')) ?? '').startsWith('<!doctype html>') && (files.get(savedAs('widget:w2')) ?? '').includes('<title>Apple quiz</title>') && (files.get(savedAs('widget:w2')) ?? '').includes('<div>Pick one</div><script>1</script>'));
	expect('#119: an HTML widget is saved and linked, never run in the note', savedAs('widget:w2').endsWith('/Apple quiz.html') && note119.includes(`📎 [[${savedAs('widget:w2')}|Apple quiz]] *(interactive widget: open it in a browser)*`) && !note119.includes('<script>'), note119);
	expect('#119: a picture a tool returned is fetched like an upload, named after its real format, and shown', savedAs(PIC).endsWith('/Picture 1.webp') && note119.includes(`![[${savedAs(PIC)}]]`), savedAs(PIC));
	expect('#119: your own picture is shown once with your files, no "see raw JSON" line', !note119.includes('see raw JSON') && note119.split('mine.png').length === 2 && note119.includes(`![[${savedAs(OWN)}]]`), note119);
	expect('#119: the other steps are still counted, each run before what it shows', note119.includes('*(1 tool step)*\n\n[![Red apple') && note119.includes('*(1 tool step)*\n\nDone.'), note119);
	const raw119 = files.get(e119.json) ?? '';
	expect('#119: the raw file keeps every tool step; tool text over 50,000 characters is cut', raw119.includes('"image_gallery"') && raw119.includes('"map_card"') && raw119.includes('cut by AI ChatBridge: 10000 more characters') && !raw119.includes(LONG119), String(raw119.length));
	expect('#119: a result kind the note does not know is named in the log', !shown.stopped && (files.get('log.md') ?? '').includes('tool results of a kind the note does not show yet (kept in the raw file): map_card'), shown.stopped ?? '');
	expect('#119: a plain chat\'s widget (visualize:show_widget) is saved and shown', savedAs('widget:w3').endsWith('/Plain chat drawing.svg') && note119.includes(`![[${savedAs('widget:w3')}]]`), savedAs('widget:w3'));
	expect('#119: WebSearch and WebFetch sources are listed, a failed fetch is not', note119.includes('> [!info]- Sources (3)\n> - [Pear guide](<https://pears.example/guide>)\n> - [Pear news](<https://pears.example/news>)\n> - [pears.example/fetched](<https://pears.example/fetched>)') && !note119.includes('pears.example/failed'), note119);
	expect('#119: a file Claude sent is named where it was sent', note119.includes('📎 Gone report.pdf *(not saved)*'), note119);
	expect('#119: a file Claude sent is fetched by its ID and linked where it was sent', savedAs(SENT).endsWith('/Sent.zip') && note119.includes(`📎 [[${savedAs(SENT)}|Sent.zip]]`), savedAs(SENT));
	expect('#119: a refused sent file never stops the sync, is named, and is not asked again', !shown.stopped && note119.includes('📎 Refused.zip *(not saved)*') && refusedAsked === 1, String(refusedAsked));
	expect('#119: a chart is shown as a table with its numbers', note119.includes('**Fruit / sales** (bar chart, kg)\n\n|  | Apples | Pears |\n| --- | --- | --- |\n| May | 1 | 3 |\n| June | 2 |  |'), note119);
	expect('#119: a map is shown as its places, linked; odd ones left out', note119.includes('📍 [Old mill](<https://www.openstreetmap.org/?mlat=-22.5&mlon=17.1#map=16/-22.5/17.1>) – Closed Mondays') && !note119.includes('Nowhere'), note119);
	expect('#119: link previews and starter tasks are listed', note119.includes('- [A link](<https://link.example/a>) – About \\<b>it\\</b>') && note119.includes('- **Try this** – A first step') && !note119.includes('javascript'), note119);
	expect('#119: a document Claude made is linked once', note119.split('📄 [My doc](<https://claude.ai/artifact/DOC119>)').length === 2 && !note119.includes('TYPE119'), note119);
	// An artifact written into the chat (found in the owner's vault 2026-12-12: a research report was only "1 tool step").
	const report = savedAs('artifact:report-1:2');
	expect('artifact: a report Claude wrote is saved beside the note as a file, in its latest version', report.endsWith('/Artifacts/2026-11-06 Plan the vault/Apple report- -2026-.md') && files.get(report) === '# Apples\n\nRed, green and yellow.\n', `${report} ${files.get(report)}`);
	expect('artifact: the note links the report where Claude made and changed it', note119.split(`📎 [[${report}|Apple report: 2026]]`).length === 3 && note119.includes(`Here is the report.\n\n*(1 tool step)*\n\n📎 [[${report}|Apple report: 2026]]\n\n*(1 tool step)*\n\n📎 [[${report}|Apple report: 2026]]`), note119.slice(note119.indexOf('Here is the report.')));
	expect('artifact: code is saved under its own name, the ending not doubled', savedAs('artifact:code-1:1').endsWith('/count.py') && files.get(savedAs('artifact:code-1:1')) === 'print(1)\n' && note119.includes(`📎 [[${savedAs('artifact:code-1:1')}|count.py]]`), savedAs('artifact:code-1:1'));
	expect('artifact: an SVG is saved as it is and shown as a picture', savedAs('artifact:pic-1:1').endsWith('/Apple drawing.svg') && (files.get(savedAs('artifact:pic-1:1')) ?? '').startsWith('<svg xmlns=') && note119.includes(`![[${savedAs('artifact:pic-1:1')}]]`), savedAs('artifact:pic-1:1'));
	expect('artifact: a change to an artifact the chat does not hold is named, nothing is made up', note119.includes('*[artifact – not saved]*') && !Object.keys(account.web.fileIndex).some((k) => k.startsWith('artifact:ghost')), note119.slice(-400));
	expect('artifact: its steps are still counted, each before what it shows', note119.includes('*(1 tool step)*\n\n*[artifact – not saved]*\n\nAll done.'), note119.slice(-400));
	// A note drawn before plain chats' widgets were known is redrawn once from its saved file.
	files.set(e119.md, note119.replace(/!\[\[[^\]]*Plain chat drawing\.svg\]\]/, ''));
	e119.noteHash = undefined as never;
	delete e119.shown;
	const asked119 = chatPaths.length;
	await runSync(plugin, account);
	expect('#119: an older note gets its widget from the saved file, no chat request', (files.get(e119.md) ?? '').includes('Plain chat drawing.svg]]') && chatPaths.length === asked119 && e119.shown === 2, String(chatPaths.length - asked119));
	expect('#119: a chat read with its tool steps is marked as such', e119.tools === 1);
	// A note drawn before artifacts were known (marker 1) gets its report once, from the saved file.
	files.set(e119.md, (files.get(e119.md) ?? '').split(`📎 [[${report}|Apple report: 2026]]`).join('*(1 tool step)*'));
	files.delete(report);
	delete account.web.fileIndex['artifact:report-1:2'];
	e119.noteHash = undefined as never;
	e119.shown = 1;
	const askedArt = chatPaths.length;
	await runSync(plugin, account);
	expect('artifact: an older note gets its report from the saved file, no chat request', files.get(savedAs('artifact:report-1:2')) === '# Apples\n\nRed, green and yellow.\n' && (files.get(e119.md) ?? '').includes(`📎 [[${savedAs('artifact:report-1:2')}|Apple report: 2026]]`) && chatPaths.length === askedArt && (e119.shown as number) === 2, `${savedAs('artifact:report-1:2')} ${chatPaths.length - askedArt} ${e119.shown}`);
	const askedArt2 = chatPaths.length;
	const writesArt = files.get(e119.md);
	await runSync(plugin, account);
	expect('artifact: done once, the note is not touched again', chatPaths.length === askedArt2 && files.get(e119.md) === writesArt);

	// A chat saved before #119 holds claude.ai's placeholder: it is read once more, its raw file and
	// note filled in (no new version, your unread mark kept); a saved chat without tool steps is
	// only marked, with no request.
	const placeholder = { ...chat(), chat_messages: [...chat().chat_messages, { uuid: 'a119', sender: 'assistant', text: '', created_at: '2026-11-06T09:00:00Z', content: [{ type: 'text', text: '```\nThis block is not supported on your current device yet.\n```' }] }] };
	files.set(e119.json, JSON.stringify(placeholder));
	files.set(e119.md, (files.get(e119.md) ?? '').replace(/!\[\[[^\]]*\]\]/g, '').replace('unread: true', 'unread: false'));
	delete e119.tools;
	const versions119 = e119.versions?.length ?? 0;
	const before119 = chatPaths.length;
	const redraw119 = await runSync(plugin, account);
	const note119b = files.get(e119.md) ?? '';
	expect('#119 redraw: an older chat is read once more and its note shows what the steps showed', !redraw119.stopped && redraw119.changedCount === 0 && (redraw119.toolsRedrawn ?? []).length === 1 && chatPaths.length === before119 + 1 && note119b.includes('[![Red apple|240]') && note119b.includes(`![[${savedAs('widget:w1')}]]`) && e119.tools === 1, redraw119.stopped ?? JSON.stringify({ redrawn: redraw119.toolsRedrawn, asked: chatPaths.length - before119 }));
	expect('#119 redraw: the raw file holds the steps now, no new version, your unread mark kept', (files.get(e119.json) ?? '').includes('"image_gallery"') && (e119.versions?.length ?? 0) === versions119 && note119b.includes('unread: false'), JSON.stringify(e119.versions));
	expect('#119 redraw: the log says so', (files.get('log.md') ?? '').includes('1 older notes redrawn with the pictures and sources their tool steps showed'), (files.get('log.md') ?? '').slice(-600));
	await runSync(plugin, account);
	expect('#119 redraw: done once, never asked again', chatPaths.length === before119 + 1, String(chatPaths.length - before119));
	files.set(e119.json, JSON.stringify(chat()));
	delete e119.tools;
	await runSync(plugin, account);
	expect('#119 redraw: a saved chat without tool steps is only marked, no request', e119.tools === 1 && chatPaths.length === before119 + 1, String(chatPaths.length - before119));
	ClaudeApi.prototype.getFile = realGetFile;
	ClaudeApi.prototype.getSentFile = realSoft;
	chatBody = null;

	// Issue #64: claude.ai keeps a long paste as a "Pasted" card: an attachment with no name and
	// no file ID, its text in extracted_content. Short ones go into the note, long ones into a
	// file in Attachments/ (no download needed), or folded into the note with downloads off.
	const SHORT = 'Short pasted line one\n\n## A heading inside the paste\nline three';
	const LONG = Array.from({ length: 80 }, (_, i) => `Long paste line ${i + 1}`).join('\n');
	const LONG_KEY = 'pasted:66666666-6666-4666-8666-666666666666';
	const PASTES = [
		{ id: '77777777-7777-4777-8777-777777777777', file_name: '', file_size: SHORT.length, file_type: 'txt', extracted_content: SHORT },
		{ id: LONG_KEY.slice(7), file_name: '', file_size: LONG.length, file_type: 'txt', extracted_content: LONG },
		{ id: '88888888-8888-4888-8888-888888888888', file_name: 'notes.md', file_size: 15, file_type: 'text/markdown', extracted_content: 'Named file text' },
		{ id: '99999999-9999-4999-8999-999999999999', file_name: '', file_size: 0, file_type: 'txt', extracted_content: '  ' },
		{ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', file_name: '', file_size: 29, file_type: 'txt', extracted_content: 'five 1\nfive 2\nfive 3\nfive 4\nfive 5' },
		{ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', file_name: 'six.txt', file_size: 23, file_type: 'txt', extracted_content: 'six 1\nsix 2\nsix 3\nsix 4\nsix 5\nsix 6' },
	];
	pastes = PASTES;
	const fetchesBeforePaste = fileFetches;
	const callsBeforePaste = outputCalls;
	updated = '2026-11-11T13:00:00Z';
	turns = [...turns, 'Ninth question'];
	const pasted = await runSync(plugin, account);
	// Read as written without its prompt box (prompt-box.ts): these tests are about the pasted text.
	const pNote = unboxPrompts(files.get(account.web.index[CHAT]!.md) ?? '');
	const pFile = account.web.fileIndex[LONG_KEY] ?? '';
	expect('#64: a short paste is in the note, every line quoted', !pasted.stopped && pNote.includes('> [!quote] Pasted text\n> Short pasted line one\n>\n> ## A heading inside the paste\n> line three'), pasted.stopped ?? pNote.slice(pNote.indexOf('Pasted') - 20, pNote.indexOf('Pasted') + 200));
	expect('#64: a heading in a paste never becomes a transcript heading', !/^## A heading/m.test(pNote));
	expect('#64: a short text file is in the note under its own name', pNote.includes('> [!quote] notes.md\n> Named file text'));
	expect('#64: a long paste is saved in Attachments/ with its exact text', pFile.includes('/Attachments/') && pFile.endsWith('/Pasted text.md') && files.get(pFile) === LONG, pFile);
	expect('#64: the note links the long paste with its first 5 lines', pNote.includes(`> [!quote] [[${pFile}|Pasted text]] (80 lines)\n> Long paste line 1\n> Long paste line 2\n> Long paste line 3\n> Long paste line 4\n> Long paste line 5\n> …`) && !pNote.includes('Long paste line 6'));
	expect('#64: a paste of 5 lines is still in the note', pNote.includes('> [!quote] Pasted text\n> five 1\n> five 2\n> five 3\n> five 4\n> five 5'));
	const sixFile = account.web.fileIndex['pasted:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'] ?? '';
	expect('#64: 6 lines go to a file under their own name, linked', sixFile.endsWith('/Attachments/2026-11-06 Plan the vault/six.txt') && files.get(sixFile) === 'six 1\nsix 2\nsix 3\nsix 4\nsix 5\nsix 6' && pNote.includes(`> [!quote] [[${sixFile}|six.txt]] (6 lines)\n> six 1\n`) && pNote.includes('> six 5\n> …') && !pNote.includes('> six 6'), sixFile);
	expect('#64: an empty paste adds nothing', (pNote.match(/\[!quote\]/g) ?? []).length === 5);
	expect('#64: pastes need no download', fileFetches === fetchesBeforePaste && outputCalls === callsBeforePaste, `${fileFetches - fetchesBeforePaste} files, ${outputCalls - callsBeforePaste} outputs`);
	const again = await runSync(plugin, account);
	expect('#64: an unchanged chat saves its paste only once', again.filesSaved === 0 && again.unchanged >= 1 && [...files.keys()].filter((k) => k.includes('/Pasted text')).length === 1);
	files.delete(pFile);
	const back = await runSync(plugin, account);
	expect('#64: a deleted paste file is written again', back.backfilledChats === 1 && files.get(account.web.fileIndex[LONG_KEY]!) === LONG, JSON.stringify({ backfilled: back.backfilledChats, path: account.web.fileIndex[LONG_KEY] }));
	files.delete(account.web.fileIndex[LONG_KEY]!);
	account.web.downloadFiles = false;
	updated = '2026-11-11T14:00:00Z';
	turns = [...turns, 'Tenth question'];
	await runSync(plugin, account);
	const folded = unboxPrompts(files.get(account.web.index[CHAT]!.md) ?? '');
	expect('#64: downloads off: the long paste is folded into the note, all of it', folded.includes('> [!quote]- Pasted text (80 lines)\n> Long paste line 1\n') && folded.includes('> Long paste line 80') && !files.has(account.web.fileIndex[LONG_KEY]!));
	account.web.downloadFiles = true;

	// Issue #64, part 2: notes drawn by an older plugin lack the pasted text. Their saved .json
	// has it, so each such note is redrawn once from that file, with no request to claude.ai.
	updated = '2026-11-11T15:00:00Z';
	turns = [...turns, 'Eleventh question'];
	await runSync(plugin, account); // saves the paste files again
	const e64 = () => account.web.index[CHAT]!;
	const drawnNow = files.get(e64().md)!;
	const asOld = (md: string) => md.split('\n').filter((l) => !l.startsWith('>') && !l.startsWith('📎')).join('\n').replace(/\n{3,}/g, '\n\n').replace('unread: true', 'unread: false');
	const oldPlugin = () => {
		delete e64().pastes;
		files.set(e64().md, asOld(drawnNow));
		e64().noteHash = noteHash(files.get(e64().md)!);
	};
	oldPlugin();
	const bodiesBefore = bodyRequests;
	const redraw = await runSync(plugin, account);
	const redrawn = unboxPrompts(files.get(e64().md)!);
	expect('#64 redraw: an older note gets its pasted text', redraw.redrawn.length === 1 && redrawn.includes('> [!quote] Pasted text\n> Short pasted line one') && redrawn.includes(`[[${sixFile}|six.txt]] (6 lines)`), JSON.stringify(redraw.redrawn));
	expect('#64 redraw: nothing is asked of claude.ai', bodyRequests === bodiesBefore);
	expect('#64 redraw: "unread" keeps your value', redrawn.includes('unread: false'));
	expect('#64 redraw: the log names the note', (files.get('log.md') ?? '').includes('1 older notes redrawn with their pasted text: [[Vault plan (mine)]]'));
	expect('#64 redraw: only once', e64().pastes === 1 && (await runSync(plugin, account)).redrawn.length === 0 && unboxPrompts(files.get(e64().md)!) === redrawn);
	// Live test of 0.65.0 in TAlpha, 2026-12-11: a note that already reads as it would be drawn (its mark was lost,
	// as after an adoption) is checked and marked, but nothing is written, so the result and the log do not name it.
	delete e64().pastes;
	const logBeforeSame = files.get('log.md') ?? '';
	const noteBeforeSame = files.get(e64().md);
	const sameRun = await runSync(plugin, account);
	expect('#64 redraw: a note that already reads so is not called redrawn', sameRun.redrawn.length === 0 && e64().pastes === 1 && files.get(e64().md) === noteBeforeSame && !(files.get('log.md') ?? '').slice(logBeforeSame.length).includes('older notes redrawn'), JSON.stringify(sameRun.redrawn));
	oldPlugin();
	files.set(e64().md, files.get(e64().md)! + '\nMy own line\n');
	const edited = await runSync(plugin, account);
	const copy = [...files.keys()].find((k) => k.includes('(my edits') && files.get(k)!.includes('My own line'));
	expect('#64 redraw: a note you edited is copied first (default setting)', !!copy && files.get(copy)!.includes('My own line') && files.get(e64().md)!.includes('> [!quote] Pasted text') && edited.edits.copies.length === 1, JSON.stringify({ copy, copies: edited.edits.copies, own: !!copy && files.get(copy)!.includes('My own line'), quote: files.get(e64().md)!.includes('> [!quote] Pasted text') }));
	if (copy) files.delete(copy);

	// Setting "Long pasted text" = all of it in the note: no file, the whole text open in the note.
	// Changing the setting clears the marks (as the settings dropdown does), so notes are redrawn once.
	account.web.pastedText = 'note';
	for (const entry of Object.values(account.web.index)) delete entry.pastes;
	const savedBefore = Object.keys(account.web.fileIndex).filter((k) => k.startsWith('pasted:')).length;
	const toNote = await runSync(plugin, account);
	const whole = unboxPrompts(files.get(e64().md)!);
	expect('#64 setting "note": the whole long paste is open in the note, no link', toNote.redrawn.length === 1 && whole.includes('> [!quote] Pasted text (80 lines)\n> Long paste line 1\n') && whole.includes('> Long paste line 80') && whole.includes('> [!quote] six.txt (6 lines)') && !whole.includes(`[[${pFile}|`), JSON.stringify({ r: toNote.redrawn, long: whole.includes('> [!quote] Pasted text (80 lines)\n> Long paste line 1\n'), all: whole.includes('> Long paste line 80'), six: whole.includes('> [!quote] six.txt (6 lines)'), link: whole.includes(`[[${pFile}|`) }));
	expect('#64 setting "note": no paste files saved', toNote.filesSaved === 0 && Object.keys(account.web.fileIndex).filter((k) => k.startsWith('pasted:')).length === savedBefore);
	updated = '2026-11-11T15:30:00Z';
	turns = [...turns, 'Question in note mode'];
	await runSync(plugin, account);
	expect('#64 setting "note": a chat that continues keeps it in the note', files.get(e64().md)!.includes('> Long paste line 80') && files.get(e64().md)!.includes('Question in note mode'));
	delete account.web.pastedText;
	for (const entry of Object.values(account.web.index)) delete entry.pastes;
	const toFile = await runSync(plugin, account);
	expect('#64 setting back to "file": the note shows the link and preview again', toFile.redrawn.length === 1 && files.get(e64().md)!.includes(`[[${account.web.fileIndex[LONG_KEY]}|Pasted text]] (80 lines)`) && !files.get(e64().md)!.includes('> Long paste line 80'));
	pastes = [];
	updated = '2026-11-11T16:00:00Z';
	turns = [...turns, 'Twelfth question'];
	await runSync(plugin, account);
	delete e64().pastes;
	const plainNote = files.get(e64().md)!;
	const noPaste = await runSync(plugin, account);
	expect('#64 redraw: a chat without pasted text is only marked, its note untouched', noPaste.redrawn.length === 0 && e64().pastes === 1 && files.get(e64().md) === plainNote, JSON.stringify({ r: noPaste.redrawn, m: e64().pastes, same: files.get(e64().md) === plainNote, stopped: noPaste.stopped }));
	testHooks.requestUrl = null;
	expect('#46: the sync is not stopped and the chat is saved', !blocked.stopped && blocked.changedCount === 1 && files.get(account.web.index[CHAT]!.md)!.includes('Fourth question'), JSON.stringify({ stopped: blocked.stopped, changed: blocked.changedCount }));
	expect('#46: reported once as not offered, not as "will retry" per chat', blocked.viewUnavailable === true && blocked.viewNotRead.length === 0 && (files.get('log.md') ?? '').includes('claude.ai does not offer them for this account'), JSON.stringify(blocked.viewNotRead));

	Reflect.deleteProperty(vault.adapter, 'stat');
	expect('quick: a vault that cannot tell file times always reads it', (await rawReads()).read === 1 && (await rawReads()).read === 1);

	// One chat in an odd shape is skipped, named in the log and tried again; it never stops the sync alone.
	{
		const noteBefore = files.get(account.web.index[CHAT]!.md)!;
		testHooks.requestUrl = async () => ({ status: 404, headers: { 'content-type': 'application/json' }, text: '{}', arrayBuffer: new ArrayBuffer(0) });
		updated = '2026-11-20T08:00:00Z';
		oddShape = true;
		const skipped = await runSync(plugin, account);
		expect('odd chat: skipped and named, the sync is not stopped, its note is untouched', !skipped.stopped && skipped.oddChats.join() === 'Plan the vault' && skipped.changedCount === 0 && files.get(account.web.index[CHAT]!.md) === noteBefore, skipped.stopped ?? JSON.stringify(skipped.oddChats));
		expect('odd chat: the log says it could not be read and will be retried', files.get('log.md')!.includes('could not read (will retry): Plan the vault'));
		oddShape = false;
		const again = await runSync(plugin, account);
		expect('odd chat: tried again on the next run and saved', !again.stopped && again.changedCount === 1 && !again.oddChats.length, again.stopped ?? '');
		testHooks.requestUrl = null;
		const odd = new OddChats();
		const shape = new ShapeError('x');
		expect('odd chat: two are skipped, the third stops; other errors are never skipped', odd.skip(shape, 'a') && odd.skip(shape, 'b') && !odd.skip(shape, 'c') && !new OddChats().skip(new Error('y'), 'd') && odd.names.join() === 'a,b');
		const got = await readOrSkip(new OddChats(), 'n', () => { throw shape; });
		const thrown = await readOrSkip(odd, 'n', () => { throw shape; }).then(() => 'no', () => 'thrown');
		expect('odd chat: the shared reader gives nothing for a skipped chat and throws once the limit is reached', got === null && thrown === 'thrown' && (await readOrSkip(odd, 'ok', () => 5)) === 5);
	}

	// Starred on claude.ai: a property of the note, kept up to date from the chat list.
	{
		testHooks.requestUrl = async () => ({ status: 404, headers: { 'content-type': 'application/json' }, text: '{}', arrayBuffer: new ArrayBuffer(0) });
		const path = account.web.index[CHAT]!.md;
		const props = () => files.get(path)!.split('---')[1]!;
		updated = '2026-11-21T08:00:00Z';
		star = true;
		const starred = await runSync(plugin, account);
		expect('starred: a starred chat says so in its properties, before the model', !starred.stopped && props().includes('\nstarred: true\nmodel: "claude-opus-5-5"\n'), starred.stopped ?? props());
		const bodyBefore = files.get(path)!.split('---').slice(2).join('---');
		star = false;
		bodyRequests = 0;
		const unstarred = await runSync(plugin, account);
		expect('starred: an unstar seen in the chat list takes the property out, without fetching the chat', !unstarred.stopped && unstarred.flagChanges === 1 && bodyRequests === 0 && !props().includes('starred') && files.get(path)!.split('---').slice(2).join('---') === bodyBefore, `${unstarred.stopped ?? ''} ${unstarred.flagChanges} ${bodyRequests}`);
		star = true;
		const again = await runSync(plugin, account);
		expect('starred: a new star is written the same way', again.flagChanges === 1 && props().includes('\nstarred: true\n'));
		updated = '2026-11-22T08:00:00Z';
		star = false;
		const changed = await runSync(plugin, account);
		expect('starred: a chat that changed and lost its star does not keep the old property', !changed.stopped && changed.changedCount === 1 && !props().includes('starred'), props());
		star = undefined;
		const silent = await runSync(plugin, account);
		expect('starred: a chat list that does not say is never compared', silent.flagChanges === 0);
		testHooks.requestUrl = null;
	}

	// Quick list: once a full read has shown that claude.ai lists newest change first, a sync
	// reads only the pages that hold something new; the rest of the list is remembered.
	{
		const quick = addAccount(settings, 'claude', 'Quick') as typeof account;
		Object.assign(quick.web, { orgId: ORG, secretId: 'key', chatFolder: 'AI/Claude/Quick', downloadFiles: false, cloudSessions: false });
		const id = (n: number) => `aaaaaaaa-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
		const day = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 86_400_000).toISOString();
		// 70 chats, newest change first: three pages of 30, 30 and 10.
		big = Array.from({ length: 70 }, (_, i) => ({ uuid: id(70 - i), name: `Quick ${70 - i}`, created_at: day(70 - i), updated_at: day(70 - i), project: null }));
		const pages = async (progress?: (text: string) => void) => {
			listed.length = 0;
			const r = await runSync(plugin, quick, progress);
			return { r, pages: listed.length };
		};
		const first = await pages();
		const catalog = () => quick.web.listCatalog as ListCatalog;
		expect('quick list: the first sync reads the whole list and remembers it', !first.r.stopped && first.pages === 3 && first.r.newCount === 70 && first.r.quickList === false && catalog().ordered && catalog().rows.length === 70, `${first.pages} pages, ${first.r.newCount} new, ${first.r.stopped ?? ''}`);
		const second = await pages();
		expect('quick list: nothing new, so one page is read and every chat still counts', !second.r.stopped && second.pages === 1 && second.r.quickList === true && second.r.listed === 70 && second.r.unchanged === 70, `${second.pages} pages, ${second.r.listed} listed`);

		// An old chat (on the third page) continues: claude.ai moves it to the top.
		const old = big.splice(64, 1)[0]!;
		big.unshift({ ...old, updated_at: day(80) });
		const third = await pages();
		expect('quick list: an old chat that continues is found on the first page; reading stops at the next page', !third.r.stopped && third.pages === 2 && third.r.changedCount === 1 && third.r.unchanged === 69 && third.r.listed === 70 && quick.web.index[old.uuid]!.updated_at === day(80), `${third.pages} pages, ${third.r.changedCount} changed`);
		big.unshift({ uuid: id(71), name: 'Quick 71', created_at: day(81), updated_at: day(81), project: null });
		const fourth = await pages();
		expect('quick list: a new chat is saved, the list is one longer', fourth.pages === 2 && fourth.r.newCount === 1 && fourth.r.listed === 71 && catalog().rows.length === 71 && catalog().rows[0]!.item.uuid === id(71), `${fourth.pages} pages, ${fourth.r.listed} listed`);

		// A deleted note of an old chat comes back: the whole list is read for that.
		const goneNote = quick.web.index[id(1)]!.md;
		files.delete(goneNote);
		const fifth = await pages();
		expect('quick list: a deleted note means a full read, and the note is restored', fifth.pages === 3 && fifth.r.quickList === false && fifth.r.restored.length === 1 && files.has(goneNote), `${fifth.pages} pages, ${fifth.r.restored.length} restored`);

		// Once a week the whole list is read: a chat deleted on claude.ai leaves the remembered list.
		big = big.filter((r) => r.uuid !== id(2));
		const sixth = await pages();
		expect('quick list: within the week a chat deleted on claude.ai is still remembered', sixth.pages === 1 && sixth.r.listed === 71);
		catalog().fullAt = Date.now() - FULL_LIST_EVERY - 1000;
		const weekly = await pages();
		expect('quick list: after a week the whole list is read again', weekly.pages === 3 && weekly.r.listed === 70 && catalog().rows.length === 70 && Date.now() - catalog().fullAt < 60_000, `${weekly.pages} pages, ${weekly.r.listed} listed`);

		// A run that fails: the next one reads everything.
		const failed = await pages((text) => { if (text.includes('checking older chats')) throw new StopError('boom'); });
		expect('quick list: a failed run is remembered', failed.r.stopped === 'boom' && catalog().stale === true);
		const after = await pages();
		expect('quick list: after a failed run the whole list is read', after.pages === 3 && !after.r.stopped && catalog().stale === undefined);

		// A 429 is a pause, not a failure: the remembered list stays good.
		limited = true;
		const paused = await pages();
		limited = false;
		quick.web.cooldownUntil = undefined;
		quick.web.resumeAfter429 = undefined;
		expect('quick list: a rate-limit pause does not force a full read', paused.r.resumeAt !== undefined && catalog().stale === undefined && (await pages()).pages === 1);

		// Also reading archived chats is another list: read in full once.
		quick.web.includeArchived = true;
		const scoped = await pages();
		expect('quick list: a changed scope means a full read', scoped.pages === 4 && catalog().scope === 'active+archived', `${scoped.pages} pages`);
		quick.web.includeArchived = false;
		await pages();

		// A list that is not newest change first is never cut short.
		const swap = big[40]!;
		big[40] = big[41]!;
		big[41] = swap;
		catalog().fullAt = 0;
		const unordered = await pages();
		const still = await pages();
		expect('quick list: a list in another order is read in full every time', unordered.pages === 3 && !catalog().ordered && still.pages === 3 && still.r.quickList === false, `${unordered.pages} and ${still.pages} pages`);
		expect('quick list: the remembered list keeps only what the sync uses', Object.keys(catalog().rows[0]!.item).sort().join() === 'created_at,name,project,updated_at,uuid');
		big = null;

		// The rules by themselves.
		const row = (n: number, at: number) => ({ uuid: id(n), name: `c${n}`, created_at: day(1), updated_at: day(at) });
		const cat: ListCatalog = { scope: 'active', fullAt: 1000, ordered: true, rows: [{ item: row(2, 5), archived: false }, { item: row(1, 4), archived: false }] };
		expect('quick list rules: when the whole list is needed', needsFullList(undefined, 'active', 2000) && !needsFullList(cat, 'active', 2000) && needsFullList(cat, 'active+archived', 2000) && needsFullList({ ...cat, ordered: false }, 'active', 2000) && needsFullList({ ...cat, stale: true }, 'active', 2000) && needsFullList(cat, 'active', 1000 + FULL_LIST_EVERY) && needsFullList(cat, 'active', 500));
		const cutRead = new ListRead(cat, 'active', 2000, false);
		expect('quick list rules: a page of known rows stops the read, an empty one does not', !new ListRead(cat, 'active', 2000, false).page([], false) && cutRead.page([row(2, 5)], false) && cutRead.done().rows.length === 2 && cutRead.done().catalog.fullAt === 1000 && !cutRead.done().changed);
		const moved = new ListRead(cat, 'active', 2000, false);
		expect('quick list rules: a row that changed, is new, or sits in the other list does not stop it', !moved.page([row(2, 6)], false) && !new ListRead(cat, 'active', 2000, false).page([row(3, 9)], false) && !new ListRead(cat, 'active', 2000, false).page([row(2, 5)], true) && !new ListRead(cat, 'active', 2000, true).page([row(2, 5)], false));
		const both = new ListRead(undefined, 'active+archived', 2000, true);
		both.page([row(2, 5)], false);
		both.page([row(2, 5)], true);
		expect('quick list rules: a chat in both lists is kept once and marked so', both.done().rows.length === 1 && both.done().rows[0]!.archived === null && both.done().catalog.ordered);
		const wrong = new ListRead(cat, 'active', 2000, false);
		expect('quick list rules: rows out of order end the trust', !wrong.page([row(1, 4), row(2, 5)], false) && !wrong.done().catalog.ordered && wrong.done().changed);
	}

	// A 429 pauses this one account: the run waits (not an error), nothing is asked while the
	// pause lasts, and a run that gets through ends it.
	{
		const web = account.web;
		limited = true;
		const hit = await runSync(plugin, account);
		expect('429: the run waits, with the time the retry comes, and is not an error', typeof hit.resumeAt === 'number' && hit.resumeAt === web.cooldownUntil && web.resumeAfter429?.consecutive === 1 && (hit.stopped ?? '').startsWith('claude.ai answered 429') && (hit.stopped ?? '').endsWith('Automatic retry scheduled.'), hit.stopped);
		expect('429: the first pause is at least 30 seconds', web.cooldownUntil! - Date.now() > 29_000 && web.cooldownUntil! - Date.now() <= 30_000);
		requests = 0;
		const held = await runSync(plugin, account);
		expect('429: while the pause lasts nothing is asked of claude.ai', requests === 0 && held.resumeAt === web.cooldownUntil && (held.stopped ?? '').startsWith('claude.ai is cooling down until'), `${requests} ${held.stopped}`);
		web.cooldownUntil = Date.now() - 1;
		const again = await runSync(plugin, account);
		expect('429: a second one in a row waits longer', again.resumeAt !== undefined && web.resumeAfter429?.consecutive === 2 && web.cooldownUntil! - Date.now() > 59_000, String(web.cooldownUntil! - Date.now()));
		limited = false;
		web.cooldownUntil = Date.now() - 1;
		testHooks.requestUrl = async () => ({ status: 404, headers: { 'content-type': 'application/json' }, text: '{}', arrayBuffer: new ArrayBuffer(0) });
		const through = await runSync(plugin, account);
		testHooks.requestUrl = null;
		expect('429: a run that gets through ends the pause', !through.stopped && through.resumeAt === undefined && web.cooldownUntil === undefined && web.resumeAfter429 === undefined, through.stopped ?? '');

		// The shared rules, used the same way by Gemini, AI Studio and Lumo.
		const c: Cooling = {};
		const r: { stopped?: string; resumeAt?: number } = {};
		expect('pause rules: not paused, nothing held', !heldByCooldown(c, 'Lumo', r, 1000) && r.resumeAt === undefined && coolingUntil(c, 1000) === 0);
		expect('pause rules: only a 429 starts a pause', !pausedBy(new StopError('x'), c, r, 1000) && pausedBy(new RateLimitError('Lumo', 5000), c, r, 1000) && c.cooldownUntil === 31_000 && r.resumeAt === 31_000 && c.resumeAfter429?.consecutive === 1, JSON.stringify(c));
		const r2: { stopped?: string; resumeAt?: number } = {};
		expect('pause rules: a paused account is held and says until when', heldByCooldown(c, 'Lumo', r2, 2000) && r2.resumeAt === 31_000 && (r2.stopped ?? '').startsWith('Lumo is cooling down until'));
		expect('pause rules: a waiting run does not end the pause, a finished one does', !endCooldown(c, r2) && endCooldown(c, {}) && c.cooldownUntil === undefined && !endCooldown(c, {}));
		const adopted: Cooling = { cooldownUntil: 9000 };
		expect('pause rules: a pause without a waiting retry gets one; a canceled retry stays canceled', stillCooling(adopted, 1000) === 9000 && adopted.resumeAfter429?.consecutive === 1 && stillCooling({ cooldownUntil: 9000, resumeAfter429: null }, 1000) === 9000);
		expect('pause rules: the server\'s wait is respected when it is longer', startCooldown({}, 600_000, 0) === 600_000 && retryDeadline('120', 1000) === 121_000 && retryDeadline('', 1000) === 601_000 && clearCooldown({ resumeAfter429: null }));
		expect('pause rules: the countdown reads mm:ss', countdown(65_000, 0) === '01:05' && countdown(0, 5000) === '00:00');
	}

	// A request that gets no answer at all is tried again, up to 3 times (as ChatGPT since 0.41.3).
	const waited: number[] = [];
	netRetry.pause = async (ms) => void waited.push(ms);
	let sends = 0;
	testHooks.requestUrl = async () => {
		if (++sends < 3) throw new Error('net::ERR_SSL_BAD_RECORD_MAC_ALERT');
		return { status: 200, headers: { 'content-type': 'application/octet-stream' }, text: 'ok', arrayBuffer: new TextEncoder().encode('ok').buffer };
	};
	const third = await new ClaudeApi(ORG, () => 'k').getOutputFile(CHAT, '/mnt/user-data/outputs/a.md');
	expect('retry: a broken connection is tried again, the third try answers', third.status === 200 && sends === 3 && waited.join() === '2000,5000', `${sends} sends, waits ${waited.join()}`);
	sends = 0;
	testHooks.requestUrl = async () => { sends++; throw new Error('net::ERR_CONNECTION_RESET k'); };
	const gaveUp = await new ClaudeApi(ORG, () => 'k').getOutputFile(CHAT, '/mnt/user-data/outputs/a.md').then(() => 'no stop', (e: unknown) => (e instanceof StopError ? e.message : `other: ${String(e)}`));
	expect('retry: three failed tries stop the sync and say so', sends === 3 && gaveUp.startsWith('Network error: ') && gaveUp.endsWith('(tried 3 times)'), gaveUp);
	testHooks.requestUrl = null;
	let runs = 0;
	const once = await sendWithRetry(async () => { runs++; return 'fine'; });
	expect('retry: a request that answers is sent once', once === 'fine' && runs === 1);
	const failure = await sendWithRetry(async () => { throw new Error('x'); }).then(() => null, (e: unknown) => e);
	expect('retry: giving up names the tries and keeps the cause', failure instanceof NetworkFailure && failure.tries === 3 && (failure.cause as Error).message === 'x' && triedText(1) === '' && triedText(3) === ' (tried 3 times)');

	console.log(failures ? `\n${failures} FAILED` : '\nAll Claude sync tests passed.');
	process.exit(failures ? 1 : 0);
})().catch((e: unknown) => {
	console.error(e);
	process.exit(1);
});
