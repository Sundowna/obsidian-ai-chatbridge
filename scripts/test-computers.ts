// One vault, several computers: data.json holds what you set, computers/<name>.json what each
// computer synced; what the others synced is combined before a sync; the busy marker.
// Run: npm run test:computers

(globalThis as unknown as { window: unknown }).window = globalThis;

import { normalizeSettings } from '../src/migrate';
import { autoRunsOf, DEFAULT_SETTINGS, type Settings } from '../src/settings';
import { accountKey, hasMachinePart, isUnsplit, joinSaved, machinePart, machinePaths, parseComputerFile, splitSettings, STORAGE_VERSION, withoutMachinePart, type ComputerFile } from '../src/computers/split';
import { awaitingFiles, mergeIndex, mergeOthers, mergeRuns, pickEntry, syncedLastHere } from '../src/computers/merge';
import { ABANDONED_AFTER_MS, anyBusyElsewhere, busyElsewhere, busyText, idleMarker, parseBusy, runningMarker } from '../src/computers/busy';
import { computerName, localFolder, setComputerName } from '../src/computer';
import { layoutMoves } from '../src/desktop/layout';
import { chatFolderStorage } from '../src/chat-folder-target';
import { DEVICE_KEY } from '../src/computers/store';
import { Arrivals, ARRIVING_FILES, MAX_WAIT_MS, QUIET_MS } from '../src/computers/arrivals';
import { isConflictCopy, preferOriginal } from '../src/conflict-copies';
import { adoptFiles, adoptFolderFiles, heldBy, noteProps, noteVersions, sameMoment, sameSaved } from '../src/adopt';
import { withVersionInfo } from '../src/versions';
import { refreshIndex, reindexText, vaultLookup } from '../src/reindex';
import { lookupParts } from './fake-vault';
import { appendLog, logPathFor, setLogComputer } from '../src/log';
import { TFile } from 'obsidian';
import { belongsHere, ComputerStore } from '../src/computers/store';
import { allText, countsText, runText, type LastRun } from '../src/last-run';
import type { IndexEntry } from '../src/types';

let failures = 0;
function expect(label: string, ok: boolean, detail = '') {
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
	if (!ok) failures++;
}
/** JSON with sorted keys: the same content in another key order compares equal. */
function canon(v: unknown): string {
	return JSON.stringify(v, (_k, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) : x));
}
/** Where two texts first differ, for a failing comparison. */
function firstDiff(a: string, b: string): string {
	let i = 0;
	while (i < a.length && a[i] === b[i]) i++;
	return i >= a.length && a.length === b.length ? '' : `at ${i}: …${a.slice(Math.max(0, i - 60), i + 60)}… vs …${b.slice(Math.max(0, i - 60), i + 60)}…`;
}

const entry = (md: string, synced: string, extra: Partial<IndexEntry> = {}): IndexEntry => ({ updated_at: synced, json: md.replace(/\.md$/, '.json'), md, synced, ...extra });
const run = (at: number, label = 'claude.ai', device?: string): LastRun => ({ at, trigger: 'auto', outcome: 'ok', label, newCount: 1, changedCount: 0, unchanged: 3, restored: 0, leftForLater: 0, ...(device ? { device } : {}) });

/** A Tower-like settings object: two Claude accounts, ChatGPT with a cooldown, Claude Code and Hermes. */
function towerSettings(): Settings {
	const s = normalizeSettings(JSON.parse(JSON.stringify(DEFAULT_SETTINGS))).settings;
	s.claude[0]!.web.index = { c1: entry('AI Chats/Claude/Chat/One.md', '2026-11-01T10:00:00Z') };
	s.claude[0]!.web.fileIndex = { f1: 'AI Chats/Claude/Chat/Attachments/a.png' };
	s.claude[0]!.web.cloudIndex = { cse_1: { updated: 'x', md: 'AI Chats/Claude/Code-Cloud/s.md', json: 's.json', synced: '2026-11-01T10:00:00Z' } };
	s.claude[0]!.desktop.extraFolders = ['D:/Old/claude/projects'];
	s.claude[0]!.desktop.index = { d1: { updated: 'u', size: 1, mtime: 1, source: 'C:/Users/me/.claude/projects/a/d1.jsonl', md: 'AI Chats/Claude/Code-Local/Tower/d1.md', synced: 's' } };
	s.claude.push({ ...JSON.parse(JSON.stringify(s.claude[0])), id: 'work', label: 'Work' });
	s.claude[1]!.web.index = { w1: entry('AI Chats/Claude/Chat/Work.md', '2026-11-02T10:00:00Z') };
	s.chatgpt[0]!.web.index = { g1: entry('AI Chats/ChatGPT/Chat/G.md', '2026-11-03T10:00:00Z') };
	s.chatgpt[0]!.web.cooldownUntil = 12345;
	s.chatgpt[0]!.web.workspaceId = 'ws-1';
	s.gemini[0]!.studio.index = { p1: entry('AI Chats/Gemini/AI Studio/P.md', '2026-11-04T10:00:00Z') };
	s.hermes.profiles = [{ id: 'd:/ai/hermes', label: 'default', path: 'D:/AI/Hermes', enabled: true, index: {} }];
	s.hermes.pythonPath = 'C:/Python/python.exe';
	s.memory.states = { 'claude/Main': { hash: 'h', snapshot: 'AI Memory/x.md', synced: '2026-11-05T10:00:00Z', files: 2 } };
	s.lastRuns = { 'web:claude:default': run(1000) };
	s.lastAll = { start: 1, at: 2, trigger: 'manual', stopped: false };
	s.intervalMinutes = 60;
	return s;
}

// --- split and join -------------------------------------------------------------------
{
	const s = towerSettings();
	const { shared, local } = splitSettings(s, 'Tower', new Date('2026-11-19T12:00:00Z'));
	const sharedText = JSON.stringify(shared);
	expect('split: data.json is marked as split', shared.storage === STORAGE_VERSION && !isUnsplit(shared));
	expect('split: data.json keeps what you set', sharedText.includes('"intervalMinutes":60') && sharedText.includes('"workspaceId":"ws-1"') && sharedText.includes('"label":"Work"'));
	expect('split: no chat history, cooldown, run or path in data.json', !/"index"|fileIndex|cloudIndex|cooldownUntil|lastRuns|lastAll|extraFolders|profiles|pythonPath|"states"|\.claude\/projects|D:\/AI\/Hermes/.test(sharedText), sharedText.slice(0, 200));
	expect('split: the computer file names the computer and holds the history', local.computer === 'Tower' && local.savedAt === '2026-11-19T12:00:00.000Z'
		&& (local.accounts[accountKey('claude', 'default')]!.web!.index as Record<string, unknown>).c1 !== undefined
		&& (local.accounts[accountKey('claude', 'work')]!.web!.index as Record<string, unknown>).w1 !== undefined
		&& local.accounts[accountKey('chatgpt', 'default')]!.web!.cooldownUntil === 12345
		&& (local.accounts[accountKey('gemini', 'default')]!.studio!.index as Record<string, unknown>).p1 !== undefined);
	expect('split: the desktop paths and Hermes profiles go to the computer file', JSON.stringify(local.accounts[accountKey('claude', 'default')]!.desktop!.extraFolders) === '["D:/Old/claude/projects"]' && local.hermes?.pythonPath === 'C:/Python/python.exe' && local.hermes.profiles.length === 1);
	expect('split: the settings object itself is untouched', s.claude[0]!.web.index.c1 !== undefined && s.hermes.profiles.length === 1 && s.lastRuns['web:claude:default'] !== undefined);

	const back = normalizeSettings(joinSaved(JSON.parse(sharedText), JSON.parse(JSON.stringify(local)) as ComputerFile)).settings;
	expect("join: data.json plus the computer file gives the same settings back", canon(back) === canon(normalizeSettings(JSON.parse(JSON.stringify(s))).settings), firstDiff(canon(back), canon(normalizeSettings(JSON.parse(JSON.stringify(s))).settings)));

	const fresh = normalizeSettings(joinSaved(JSON.parse(sharedText), null)).settings;
	expect('join: a new computer gets the settings with an empty history', fresh.intervalMinutes === 60 && fresh.claude.length === 2 && Object.keys(fresh.claude[0]!.web.index).length === 0 && fresh.hermes.profiles.length === 0 && Object.keys(fresh.lastRuns).length === 0 && fresh.chatgpt[0]!.web.cooldownUntil === undefined);
	expect('join: the folders you chose are kept on a new computer', fresh.claude[0]!.web.chatFolder === s.claude[0]!.web.chatFolder && fresh.claude[0]!.desktop.folder === s.claude[0]!.desktop.folder && fresh.hermes.folder === s.hermes.folder);

	// An older ChatBridge on another computer wrote everything into data.json again.
	const old = JSON.parse(sharedText);
	old.claude[0].web.index = { stale: entry('Old.md', '2020-01-01T00:00:00Z') };
	const joined = normalizeSettings(joinSaved(old, JSON.parse(JSON.stringify(local)) as ComputerFile)).settings;
	expect('join: history in data.json never wins over the computer file', joined.claude[0]!.web.index.stale === undefined && joined.claude[0]!.web.index.c1 !== undefined);
	expect('join: data.json from before the split counts as unsplit', isUnsplit(JSON.parse(JSON.stringify(s))) && !isUnsplit(null));
}

// An upgrade and a settings reload keep the existing account folders and history.
{
	const folder = 'Existing workspace/Custom ChatGPT exports';
	const rawFolder = 'Existing workspace/Chat history JSON';
	const note = entry(`${folder}/Personal/Original filename.md`, '2026-11-03T10:00:00Z', { json: `${rawFolder}/Original filename.json` });
	const s = normalizeSettings({ claude: [{ web: { chatFolder: 'Existing workspace/Claude notes' } }],
		chatgpt: [{ id: 'default', web: { folder, rawFolder, includeArchived: true, index: { synthetic: note } } }] }).settings;
	const web = s.chatgpt[0]!.web;
	expect('archive upgrade: old folders and index stay, separation defaults off',
		web.folder === folder && web.rawFolder === rawFolder && web.separateArchived !== true && canon(web.index.synthetic) === canon(note));
	web.separateArchived = true;
	const { shared, local } = splitSettings(s, 'Synthetic');
	const loaded = normalizeSettings(joinSaved(JSON.parse(JSON.stringify(shared)), JSON.parse(JSON.stringify(local)) as ComputerFile)).settings.chatgpt[0]!.web;
	expect('archive restart: enabling and reloading keeps custom folders and filenames',
		loaded.separateArchived === true && loaded.folder === folder && loaded.rawFolder === rawFolder && canon(loaded.index.synthetic) === canon(note));
	const flat = normalizeSettings({ gpt: { folder, rawFolder } }).settings.chatgpt[0]!.web;
	expect('archive upgrade: the legacy ChatGPT folders also stay', flat.folder === folder && flat.rawFolder === rawFolder && flat.separateArchived !== true);
}

// --- the part that belongs to one computer ---------------------------------------------
{
	const { local } = splitSettings(towerSettings(), 'Tower');
	const paths = machinePaths(local);
	expect('machine: its paths are the extra folders, session sources and Hermes homes', paths.includes('D:/Old/claude/projects') && paths.includes('C:/Users/me/.claude/projects/a/d1.jsonl') && paths.includes('D:/AI/Hermes'));
	expect('machine: it is this computer when one of them exists here', belongsHere(local, (p) => p === 'D:/AI/Hermes') && !belongsHere(local, () => false));
	const part = machinePart(local);
	const rest = withoutMachinePart(local);
	expect('machine: the put-aside part has only desktop apps and Hermes', !JSON.stringify(part).includes('"web"') && part.hermes?.profiles.length === 1 && hasMachinePart(part));
	expect('machine: what stays has the web history, no desktop or Hermes', JSON.stringify(rest).includes('"c1"') && !JSON.stringify(rest).includes('d1.jsonl') && rest.hermes === undefined && !hasMachinePart(rest));
	const none = splitSettings(normalizeSettings(JSON.parse(JSON.stringify(DEFAULT_SETTINGS))).settings, 'X').local;
	expect('machine: a computer with no desktop app or Hermes history belongs anywhere', belongsHere(none, () => false));
}

// --- combining what the other computers synced -----------------------------------------
{
	const here = (p: string) => p === 'Renamed.md' || p === 'A.md';
	expect('pick: the same entry stays ours', pickEntry(entry('A.md', '1'), entry('A.md', '1'), here).md === 'A.md');
	expect('pick: the entry whose note is in the vault wins (a rename on the other computer)', pickEntry(entry('Old name.md', '2026-11-02'), entry('Renamed.md', '2026-11-01'), here).md === 'Renamed.md');
	expect('pick: ours wins when only our note is there', pickEntry(entry('A.md', '2026-11-01'), entry('Gone.md', '2026-11-09'), here).md === 'A.md');
	expect('pick: otherwise the newer one', pickEntry(entry('X.md', '2026-11-01'), entry('Y.md', '2026-11-02'), () => false).md === 'Y.md' && pickEntry(entry('X.md', '2026-11-03'), entry('Y.md', '2026-11-02'), () => false).md === 'X.md');
	const idx: Record<string, unknown> = { a: entry('A.md', '1') };
	const incoming = { chat: entry('B.md', '2', { older: ['older.json'] }) };
	const local = {};
	expect('F-350: missing older part waits only on this account', mergeIndex(local, incoming, p => p !== 'older.json') === 0 && awaitingFiles(local, 'chat') && !awaitingFiles(idx, 'chat'));
	expect('F-350: completed pages release the same account', mergeIndex(local, incoming, () => true) === 1 && !awaitingFiles(local, 'chat'));
	expect('F-350: incomplete newer path cannot displace local history', mergeIndex(idx, { a: entry('Fresh.md', '3') }, p => p !== 'Fresh.json') === 0 && !awaitingFiles(idx, 'a'));
	const n = mergeIndex(idx, { a: entry('A.md', '1'), b: entry('B.md', '2') }, () => true);
	expect('index: a chat only the other computer saved is added; ours is kept', n === 1 && idx.b !== undefined && Object.keys(idx).length === 2);
	expect('index: junk from the other file is ignored', mergeIndex(idx, { c: 'nope', d: null }, () => true) === 0 && idx.c === undefined && mergeIndex(idx, 'junk', () => true) === 0);

	const s = normalizeSettings(JSON.parse(JSON.stringify(DEFAULT_SETTINGS))).settings;
	s.claude[0]!.web.index = { mine: entry('Mine.md', '2026-11-01T00:00:00Z') };
	s.lastRuns = { 'web:claude:default': run(500) };
	const tower = splitSettings(towerSettings(), 'Tower').local;
	const learned = mergeOthers(s, [tower], 'Laptop', () => true);
	expect('others: the laptop learns what the tower saved, and keeps its own', learned >= 4 && s.claude[0]!.web.index.c1 !== undefined && s.claude[0]!.web.index.mine !== undefined && s.chatgpt[0]!.web.index.g1 !== undefined && s.gemini[0]!.studio.index.p1 !== undefined);
	expect('others: downloaded files and cloud sessions too', s.claude[0]!.web.fileIndex.f1 !== undefined && s.claude[0]!.web.cloudIndex?.cse_1 !== undefined);
	expect('others: an account the laptop does not have is skipped', s.claude.length === 1);
	expect('others: desktop sessions, Hermes and cooldowns stay with their computer', Object.keys(s.claude[0]!.desktop.index).length === 0 && s.hermes.profiles.length === 0 && s.chatgpt[0]!.web.cooldownUntil === undefined && s.claude[0]!.desktop.extraFolders.length === 0);
	expect('others: web memory snapshots are known too', s.memory.states['claude/Main']?.hash === 'h');
	expect('others: the newer last run is shown, with its computer', s.lastRuns['web:claude:default']?.at === 1000 && s.lastRuns['web:claude:default']?.device === 'Tower');
	expect('others: our own file is never read as another computer', mergeOthers(s, [{ ...tower, computer: 'Laptop' }], 'Laptop', () => true) === 0);
	expect('others: merging again learns nothing new', mergeOthers(s, [tower], 'Laptop', () => true) === 0);

	const runs: Record<string, LastRun> = { a: run(5) };
	mergeRuns(runs, { a: run(9, 'x', 'Laptop'), b: run(3) }, 'Tower', 'Laptop');
	expect('runs: a run this computer did elsewhere comes back without a computer name', runs.a?.at === 9 && runs.a.device === undefined && runs.b?.device === 'Tower');
	expect('runs: "on Tower" appears in the last-sync line', runText(run(Date.now(), 'x', 'Tower')).text.includes(' on Tower') && !runText(run(Date.now())).text.includes(' on '));
}

// --- the busy marker ------------------------------------------------------------------
{
	const now = Date.UTC(2026, 10, 19, 10, 30);
	const m = runningMarker('Laptop', now - 20 * 60_000, now - 30_000);
	const back = parseBusy(JSON.stringify(m));
	expect('busy: a written marker reads back', back?.device === 'Laptop' && back.state === 'running');
	expect('busy: another computer that is syncing blocks', busyElsewhere(back, 'Tower', now)?.device === 'Laptop');
	expect('busy: our own marker never blocks us', busyElsewhere(back, 'Laptop', now) === null);
	expect('busy: a finished sync does not block', busyElsewhere(idleMarker('Laptop', now), 'Tower', now) === null);
	expect('busy: no sign of life for 30 minutes = left behind', busyElsewhere(runningMarker('Laptop', now - ABANDONED_AFTER_MS - 60_000, now - ABANDONED_AFTER_MS - 1), 'Tower', now) === null);
	expect('busy: a clock a little ahead on the other computer still counts as alive', busyElsewhere(runningMarker('Laptop', now, now + 90_000), 'Tower', now) !== null);
	expect('busy: half written, foreign or empty files are no marker', parseBusy(JSON.stringify(m).slice(0, 20)) === null && parseBusy('{"v":2}') === null && parseBusy('') === null && parseBusy(JSON.stringify({ ...m, at: 'soon' })) === null);
	expect('busy: the message names the computer and when it began', busyText(m, () => '10:10') === 'Laptop is syncing (since 10:10).');
}

// --- a sync tool's conflict copies are never the chat's note -----------------------------
{
	// F-349: Proton shortens long stems and can number either spelling.
	const proton = [
		'Plan (conflict from Laptop 2026-01-31 12-00-00) 2',
		'Plan (conflict 2026-12-19 1200 from Tower)',
		'Plan (conflict 2026-12-19 1200)',
		'Plan (conflict 2026-12-19 1200) 2',
		'Plan (conflict 2026-12-19 1200 from Tower (office)) 12',
		'x'.repeat(201) + ' (conflict 2026-12-19 1200 from X1)',
	];
	expect('conflict copies: Proton timestamp, missing device and numbered forms', proton.every(isConflictCopy));
	expect('conflict copies: similar titles remain ordinary notes', [
		'Plan (conflict 2026-12-19)', 'Plan (conflict 2026-12-19 1200 from Tower) notes', 'Plan (conflict resolution)',
	].every((name) => !isConflictCopy(name)));
	const copies = [
		'2026-11-06 Plan (conflict from Laptop 2026-01-31 12-00-00)',
		'2026-11-06 Plan (# Name clash 2026-11-19 a1B2c3 #)',
		"2026-11-06 Plan (Walter's conflicted copy 2026-11-19)",
		'2026-11-06 Plan (conflicted copy 2026-11-19 101010)',
		'2026-11-06 Plan.sync-conflict-20261119-101010-ABCDEFG',
	];
	expect('conflict copies: Proton, Dropbox, Nextcloud and Syncthing names are known', copies.every(isConflictCopy), copies.filter((c) => !isConflictCopy(c)).join(' | '));
	expect('conflict copies: an ordinary note name is not one', ['2026-11-06 Plan', 'Conflict resolution (notes)', 'Plan (2)', 'Plan (my edits 2026-01-31 1200)', 'a sync-conflict story'].every((n) => !isConflictCopy(n)));
	expect('conflict copies: of two notes with one chat ID the shorter name is the note (OneDrive, iCloud)', preferOriginal('AI/Plan-LAPTOP.md', 'AI/Plan.md') === 'AI/Plan.md' && preferOriginal('AI/Plan.md', 'AI/Plan 2.md') === 'AI/Plan.md' && preferOriginal('A/x.md', 'B/y.md') === 'A/x.md');
	const note = (id: string) => `---\nuuid: ${id}\n---\nText\n`;
	const vaultFiles = new Map<string, string>([
		['AI/Plan (conflict from Laptop 2026-01-31 12-00-00).md', note('c-1')],
		['AI/Plan-LAPTOP.md', note('c-1')],
		['AI/Plan.md', note('c-1')],
		['AI/Plan (my edits 2026-01-31 1200).md', note('c-1')],
		['AI/Only copy (conflicted copy 2026-11-19).md', note('c-2')],
	]);
	const parts = lookupParts(vaultFiles);
	const app = { vault: { getFiles: parts.getFiles, getAbstractFileByPath: (p: string) => (vaultFiles.has(p) ? new TFile(p, { size: 1 }) : null) }, metadataCache: parts.metadataCache } as never;
	const look = vaultLookup(app);
	expect('conflict copies: the look-up by chat ID takes the note, never a copy', look.transcriptOf('c-1') === 'AI/Plan.md' && look.transcriptOf('c-2') === null && look.conflictCopies?.length === 2, JSON.stringify({ one: look.transcriptOf('c-1'), two: look.transcriptOf('c-2'), copies: look.conflictCopies }));
	const s0 = normalizeSettings({}).settings;
	const r = refreshIndex(app, s0);
	expect('conflict copies: Refresh index counts and names them', r.copies === 2 && reindexText(r).includes('Conflict copies of chat notes left by a sync tool: 2'), reindexText(r));
	expect('conflict copies: none found, the result reads as before', !reindexText({ checked: 3, relinked: 0, missing: 0 }).includes('Conflict'));
	expect('result: adopted chats are named in the counts', countsText({ newCount: 0, changedCount: 0, unchanged: 5, restored: 0, leftForLater: 0, adopted: 12 }).includes('12 taken over') && !countsText({ newCount: 1, changedCount: 0, unchanged: 5, restored: 0, leftForLater: 0 }).includes('taken over'));
}

// --- saved files of a chat taken over from the vault ------------------------------------
void (async () => {
	const disk = new Map<string, Uint8Array>([
		['C/Attachments/Chat/pic.png', new Uint8Array([1, 2, 3])],
		['C/Attachments/Chat/pic (2).png', new Uint8Array([4, 5, 6])],
		['C/Artifacts/Chat/report.md', new Uint8Array([7])],
	]);
	const app = { vault: {
		getAbstractFileByPath: (p: string) => (disk.has(p) ? new TFile(p, { size: disk.get(p)!.byteLength }) : null),
		readBinary: async (f: { path: string }) => disk.get(f.path)!.buffer.slice(0),
	} } as never;
	expect('adopt files: the same bytes under the same name are found, no second copy', (await sameSaved(app, 'C/Attachments/Chat', 'pic.png', new Uint8Array([1, 2, 3]).buffer)) === 'C/Attachments/Chat/pic.png');
	expect('adopt files: the second file of that name is found as "(2)"', (await sameSaved(app, 'C/Attachments/Chat', 'pic.png', new Uint8Array([4, 5, 6]).buffer)) === 'C/Attachments/Chat/pic (2).png');
	expect('adopt files: other bytes, or no file of that name: saved as new', (await sameSaved(app, 'C/Attachments/Chat', 'pic.png', new Uint8Array([9, 9, 9]).buffer)) === null && (await sameSaved(app, 'C/Attachments/Chat', 'other.png', new Uint8Array([1, 2, 3]).buffer)) === null);
	const index: Record<string, string> = { known: 'C/Artifacts/Chat/report.md' };
	const n = adoptFiles(app, index, [{ id: 'a', name: 'pic.png' }, { id: 'b', name: 'pic.png' }, { id: 'c', name: 'gone.txt' }, { id: 'known', name: 'report.md' }, { id: 'd', name: 'report.md' }], ['C/Artifacts/Chat', 'C/Attachments/Chat']);
	expect('adopt files: files are found by name, two of one name in the order they were saved, none claimed twice', n === 2 && index.a === 'C/Attachments/Chat/pic.png' && index.b === 'C/Attachments/Chat/pic (2).png' && index.c === undefined && index.d === undefined && index.known === 'C/Artifacts/Chat/report.md', JSON.stringify(index));
	expect('adopt: the same moment is the same, however it is written', sameMoment('2026-11-06T10:00:00Z', '2026-11-06T10:00:00.000Z') && sameMoment('2026-11-06T10:00:00.000Z', '2026-11-06T10:00:00.400Z', 1000) && !sameMoment('2026-11-06T10:00:00Z', '2026-11-06T10:00:01Z') && !sameMoment(undefined, '2026-11-06T10:00:00Z') && !sameMoment('x', 'y'));
	expect('adopt: a note\'s properties are read as written', JSON.stringify(noteProps('---\nuuid: abc\nupdated: 2026-11-06T10:00:00Z\ntitle: "A: \\"b\\""\nearlier_raw:\n  - "[[x]]"\n---\nText')) === JSON.stringify({ uuid: 'abc', updated: '2026-11-06T10:00:00Z', title: 'A: "b"' }) && Object.keys(noteProps('no properties')).length === 0, JSON.stringify(noteProps('---\nuuid: abc\ntitle: "A: \\"b\\""\n---\n')));
})();

// --- a shared note has one writer at a time ---------------------------------------------
{
	const mine = { at: 200, label: 'claude.ai', outcome: 'ok' } as unknown as LastRun;
	const theirs = { at: 300, label: 'ChatGPT', outcome: 'ok', device: 'Laptop' } as unknown as LastRun;
	expect('upkeep: no run yet, or the newest run was here: this computer keeps the shared note', syncedLastHere({}) && syncedLastHere({ a: mine }) && syncedLastHere({ a: { ...theirs, at: 100 }, b: mine }));
	expect('upkeep: another computer synced last: the timed upkeep is left to it', !syncedLastHere({ a: mine, b: theirs }));
}

// --- a quiet vault before an automatic sync ---------------------------------------------
{
	const a = new Arrivals();
	const t0 = 1_000_000;
	expect('arrivals: an untouched vault is quiet', a.waitMs(t0) === 0);
	a.note('Notes/typing.md', t0);
	a.note('Notes/typing.md', t0 + 500);
	a.note('Notes/typing.md', t0 + 900);
	expect('arrivals: you typing in one note is not a delivery', a.waitMs(t0 + 1000) === 0);
	a.note('AI Chats/a.md', t0 + 1000);
	a.note('AI Chats/b.md', t0 + 2000);
	expect('arrivals: three different files changing = files are arriving, wait until 20 s after the last one', a.waitMs(t0 + 3000) === QUIET_MS - 1000 && ARRIVING_FILES === 3);
	a.note('AI Chats/c.json', t0 + 10_000);
	expect('arrivals: each new file moves the wait on', a.waitMs(t0 + 10_000) === QUIET_MS);
	expect('arrivals: 20 s without a change and the vault is quiet again', a.waitMs(t0 + 10_000 + QUIET_MS) === 0 && a.waitMs(t0 + 10_000 + QUIET_MS + 1) === 0);
	a.note('Notes/later.md', t0 + 100_000);
	expect('arrivals: old changes are forgotten, one new file is not a delivery', a.waitMs(t0 + 100_001) === 0);
	expect('arrivals: the automatic sync never waits longer than five minutes', MAX_WAIT_MS === 300_000);
	// Audit 2026-12-11: once files are arriving, the wait lasts until 20 s pass without ANY change.
	const b = new Arrivals();
	b.note('x/1.md', t0);
	b.note('x/2.md', t0 + 100);
	b.note('x/3.md', t0 + 200);
	b.note('x/4.md', t0 + 18_000);
	expect('arrivals: a fourth file 18 s into a delivery holds the sync 20 s more, not 2 s', b.waitMs(t0 + 20_300) === QUIET_MS - 2300, String(b.waitMs(t0 + 20_300)));
	b.note('x/5.md', t0 + 30_000);
	b.note('x/6.md', t0 + 41_000);
	expect('arrivals: one file every 11 s keeps the delivery going', b.waitMs(t0 + 52_000 - 1) > 0 && b.waitMs(t0 + 41_000 + QUIET_MS) === 0);
	b.note('x/7.md', t0 + 200_000);
	expect('arrivals: after the quiet, one file alone starts no new wait', b.waitMs(t0 + 200_001) === 0);
	expect('adopt: notes another account holds are named by heldBy', [...heldBy([{ a: { md: 'A.md' }, b: { md: '' } }, undefined, { c: { md: 'C.md' } }])].join() === 'A.md,C.md');
}

// --- the store, over a fake plugin folder ----------------------------------------------
async function store() {
	const files = new Map<string, string>();
	const writes: string[] = [];
	const dirs = new Set<string>(['P']);
	const adapter = {
		exists: async (p: string) => files.has(p) || dirs.has(p),
		read: async (p: string) => {
			const t = files.get(p);
			if (t === undefined) throw new Error('missing');
			return t;
		},
		write: async (p: string, t: string) => {
			writes.push(p);
			files.set(p, t);
		},
		mkdir: async (p: string) => void dirs.add(p),
		list: async (p: string) => ({ files: [...files.keys()].filter((f) => f.startsWith(`${p}/`) && !f.slice(p.length + 1).includes('/')), folders: [] }),
	};
	let dataJson: unknown = null;
	const saveData = async (d: unknown) => {
		writes.push('data.json');
		dataJson = JSON.parse(JSON.stringify(d));
	};
	const st = new ComputerStore(() => adapter as never, () => 'P');
	const name = st.here; // "This computer" outside Obsidian
	const own = `P/computers/${name}.json`;

	// A vault from before the split, on a computer where none of its desktop or Hermes paths exist.
	const before = JSON.parse(JSON.stringify(towerSettings()));
	const loaded = await st.load(before);
	expect('store: an old data.json is split once', loaded.firstSplit);
	expect('store: desktop and Hermes history from another computer is put aside', loaded.putAside && files.has('P/computers/_unclaimed.json') && JSON.stringify(parseComputerFile(files.get('P/computers/_unclaimed.json')!)).includes('D:/AI/Hermes'));
	const s = normalizeSettings(loaded.raw).settings;
	expect('store: the web history is kept here, the desktop history is not', s.claude[0]!.web.index.c1 !== undefined && Object.keys(s.claude[0]!.desktop.index).length === 0 && s.hermes.profiles.length === 0);
	await st.save(s, saveData);
	expect('store: the first save writes data.json and this computer\'s file', writes.includes('data.json') && files.has(own) && (dataJson as { storage?: number }).storage === STORAGE_VERSION);
	writes.length = 0;
	await st.save(s, saveData);
	expect('store: saving again with nothing changed writes nothing', writes.length === 0, writes.join());
	s.claude[0]!.web.index.c2 = entry('Two.md', '2026-11-19T00:00:00Z');
	await st.save(s, saveData);
	expect('store: a new chat rewrites only this computer\'s file, not data.json', writes.length === 1 && writes[0] === own, writes.join());
	writes.length = 0;
	s.maxChatsPerRun = 9;
	await st.save(s, saveData);
	expect('store: a changed setting rewrites only data.json', writes.length === 1 && writes[0] === 'data.json', writes.join());

	// Another computer's file appears (the vault's sync delivered it), plus a clash copy and junk.
	const laptop = splitSettings(towerSettings(), 'Laptop').local;
	(laptop.accounts[accountKey('claude', 'default')]!.web!.index as Record<string, unknown>).fromLaptop = entry('L.md', '2026-11-19T01:00:00Z');
	files.set('P/computers/Laptop.json', JSON.stringify(laptop));
	files.set('P/computers/Laptop (Name clash 2026-11-19).json', JSON.stringify(laptop));
	files.set('P/computers/notes.txt', 'x');
	files.set('P/computers/Broken.json', '{"v":1,');
	const others = await st.others();
	expect('store: other computers are read, our own file and the put-aside one are not', others.length === 2 && others.every((f) => f.computer === 'Laptop'), others.map((f) => f.computer).join());
	const n = await st.mergeOthers(s, () => true);
	expect('store: what the laptop synced is combined here', n > 0 && s.claude[0]!.web.index.fromLaptop !== undefined);

	// The same vault opened again: data.json is split now.
	const st2 = new ComputerStore(() => adapter as never, () => 'P');
	const again = await st2.load(dataJson);
	const s2 = normalizeSettings(again.raw).settings;
	expect('store: reopened, it is not split again and the history comes from the computer file', !again.firstSplit && s2.claude[0]!.web.index.c2 !== undefined && s2.maxChatsPerRun === 9);
	writes.length = 0;
	await st2.save(s2, saveData);
	expect('store: reopened and saved unchanged, data.json is not rewritten', !writes.includes('data.json'), writes.join());
	expect('auto runs: a computer that has its own file is not new here', again.ownMissing === false);

	// Plan B (2026-12-19): a second computer joins a vault another computer already syncs.
	{
		const x1 = new ComputerStore(() => adapter as never, () => 'P');
		(x1 as unknown as { here: string }).here = 'WalterX1';
		const joined = await x1.load(dataJson);
		await x1.others();
		expect('auto runs: a computer with no file of its own sees that another computer already syncs this vault', joined.ownMissing === true && x1.shared);
		const lone = new ComputerStore(() => ({ ...adapter, exists: async (p: string) => p !== 'P/computers' && (await adapter.exists(p)) }) as never, () => 'P');
		(lone as unknown as { here: string }).here = 'Solo';
		const alone = await lone.load(dataJson);
		await lone.others();
		expect('auto runs: alone in its vault a new computer is not joining anyone', alone.ownMissing === true && !lone.shared);
	}
	{
		const set = normalizeSettings(JSON.parse(JSON.stringify(towerSettings()))).settings;
		set.autoRunsHere = 'local';
		const { shared, local } = splitSettings(set, 'WalterX1');
		expect('auto runs: the choice goes to this computer\'s file, never to data.json', local.autoRuns === 'local' && !('autoRunsHere' in shared), JSON.stringify(local.autoRuns));
		const back = normalizeSettings(joinSaved(JSON.parse(JSON.stringify(shared)), JSON.parse(JSON.stringify(local)) as ComputerFile)).settings;
		expect('auto runs: loaded back from the computer file', back.autoRunsHere === 'local' && autoRunsOf(back) === 'local');
		const leaked = { ...JSON.parse(JSON.stringify(shared)), autoRunsHere: 'off' };
		const other = normalizeSettings(joinSaved(leaked, { ...local, autoRuns: undefined })).settings;
		expect('auto runs: a value in data.json (another computer\'s, an older build) is never taken', other.autoRunsHere === undefined && autoRunsOf(other) === 'all');
		const odd = normalizeSettings(joinSaved(JSON.parse(JSON.stringify(shared)), { ...local, autoRuns: 'sometimes' })).settings;
		expect('auto runs: an unknown value counts as missing (everything, as before)', odd.autoRunsHere === undefined && autoRunsOf(odd) === 'all');
	}

	// Plan B (2026-12-19): the local-session folder is this computer's own, whatever data.json says.
	{
		const tower = 'SB/30 Sources/AI Chats/Claude/Code-Local/Tower';
		expect('local folder: on the Tower the Tower\'s folder stays', localFolder(tower, 'Tower') === tower);
		expect('local folder: on the X1 the same setting gives the X1\'s folder', localFolder(tower, 'WalterX1') === 'SB/30 Sources/AI Chats/Claude/Code-Local/WalterX1');
		expect('local folder: Codex too', localFolder('AI Chats/ChatGPT/Codex-Local/Tower', 'WalterX1') === 'AI Chats/ChatGPT/Codex-Local/WalterX1');
		expect('local folder: subfolders below the computer stay', localFolder('AI Chats/Claude/Code-Local/Tower/Work', 'WalterX1') === 'AI Chats/Claude/Code-Local/WalterX1/Work');
		expect('local folder: a folder chosen by hand outside the layout is used as it is', localFolder('My sessions/Claude Code', 'WalterX1') === 'My sessions/Claude Code');
		expect('local folder: "Code-Local" not under "Claude" is not the layout', localFolder('Notes/Code-Local/Tower', 'WalterX1') === 'Notes/Code-Local/Tower');
		expect('local folder: "Code-Local" with nothing after it is left alone', localFolder('AI Chats/Claude/Code-Local', 'WalterX1') === 'AI Chats/Claude/Code-Local');
		const set = normalizeSettings(JSON.parse(JSON.stringify(DEFAULT_SETTINGS))).settings;
		set.claude[0]!.desktop.folder = 'AI Chats/Claude/Code-Local/Tower';
		set.chatgpt[0]!.desktop.folder = 'AI Chats/ChatGPT/Codex-Local/Tower';
		const moves = layoutMoves(set, () => false, 'WalterX1').filter((m) => /Code-Local|Codex-Local/.test(m.from));
		expect('local folder: the X1 is never offered a move of the Tower\'s session folder into its own', moves.length === 0, moves.map((m) => `${m.from} > ${m.to}`).join('; '));
		const target = chatFolderStorage(set, { kind: 'claude-local', id: set.claude[0]!.id });
		setComputerName('WalterX1');
		const shown = chatFolderStorage(set, { kind: 'claude-local', id: set.claude[0]!.id });
		setComputerName(undefined);
		expect('local folder: the folder field and a folder move use this computer\'s folder', !!target && shown?.folder === 'AI Chats/Claude/Code-Local/WalterX1', shown?.folder);
	}

	// The computer the put-aside history belongs to opens the vault for the first time.
	const st3 = new ComputerStore(() => adapter as never, () => 'P');
	(st3 as unknown as { here: string }).here = 'Tower';
	const origExists = (globalThis as unknown as { require?: unknown }).require;
	(globalThis as unknown as { require: (m: string) => unknown }).require = (m: string) => (m === 'fs' ? { existsSync: (p: string) => p === 'D:/AI/Hermes' } : { homedir: () => 'C:/Users/me' });
	const tower = await st3.load(dataJson);
	(globalThis as unknown as { require?: unknown }).require = origExists;
	const s3 = normalizeSettings(tower.raw).settings;
	expect('store: that computer takes its desktop and Hermes history back', s3.hermes.profiles.length === 1 && s3.claude[0]!.desktop.index.d1 !== undefined);
	expect('store: the put-aside file is emptied, not deleted', files.has('P/computers/_unclaimed.json') && !hasMachinePart(parseComputerFile(files.get('P/computers/_unclaimed.json')!)!));

	// Busy marker through the store.
	await st.markRunning(Date.now());
	expect('store: our own running marker does not block us', (await st.busyElsewhere()) === null);
	expect('store: but it blocks the tower', (await st3.busyElsewhere())?.device === name);
	await st.markIdle();
	expect('store: after the sync it blocks nobody', (await st3.busyElsewhere()) === null);

	// One writer per file: each computer has its own marker; the old shared file is read, never written.
	writes.length = 0;
	await st.markRunning(Date.now());
	await st3.markRunning(Date.now());
	expect('busy: each computer writes only its own marker file', writes.join() === `P/busy/${name}.json,P/busy/Tower.json` && !files.has('P/sync-busy.json'), writes.join());
	expect('busy: two computers syncing at once see each other', (await st.busyElsewhere())?.device === 'Tower' && (await st3.busyElsewhere())?.device === name);
	await st.markIdle();
	await st3.markIdle();
	files.set('P/sync-busy.json', JSON.stringify(runningMarker('Old laptop', Date.now(), Date.now())));
	expect('busy: an older build\'s shared marker still blocks', (await st.busyElsewhere())?.device === 'Old laptop');
	files.set('P/busy/Laptop (conflict from Tower 2026-01-31 12-00-00).json', JSON.stringify(runningMarker('Laptop', Date.now(), Date.now() + 1000)));
	expect('busy: a sync tool\'s clash copy of a marker is read too, the latest sign of life wins', (await st.busyElsewhere())?.device === 'Laptop');
	files.delete('P/sync-busy.json');
	files.delete('P/busy/Laptop (conflict from Tower 2026-01-31 12-00-00).json');
	expect('busy: anyBusyElsewhere ignores idle, abandoned and our own markers', anyBusyElsewhere([null, idleMarker('A', Date.now()), runningMarker('Me', Date.now(), Date.now()), runningMarker('B', 0, 0)], 'Me', Date.now()) === null);

	// One writer per file: with several computers on one vault each has a log note of its own.
	expect('log: one computer writes the log note as set', logPathFor('AI Chats/_ai-chatbridge-log.md', undefined) === 'AI Chats/_ai-chatbridge-log.md');
	expect('log: several computers each write "<log> (<computer>).md" beside it', logPathFor('AI Chats/_ai-chatbridge-log.md', 'Tower') === 'AI Chats/_ai-chatbridge-log (Tower).md' && logPathFor('log', 'Tower') === 'log (Tower)' && logPathFor('a.b/log', 'T') === 'a.b/log (T)');
	await st.others();
	expect('log: the store knows whether another computer shares this vault', st.shared === true && (await (async () => { const alone = new ComputerStore(() => ({ ...adapter, list: async () => ({ files: [], folders: [] }) }) as never, () => 'P'); await alone.others(); return alone.shared; })()) === false);
	{
		const notes = new Map<string, string>();
		const app = { vault: {
			getAbstractFileByPath: (p: string) => (notes.has(p) ? new TFile(p, { size: 1 }) : null),
			create: async (p: string, d: string) => void notes.set(p, d),
			createFolder: async () => undefined,
			process: async (f: { path: string }, fn: (d: string) => string) => void notes.set(f.path, fn(notes.get(f.path) ?? '')),
		}, fileManager: { processFrontMatter: async () => undefined } } as never;
		await appendLog(app, 'Logs/log.md', '- alone', new Date(2026, 11, 11));
		setLogComputer('Tower');
		await appendLog(app, 'Logs/log.md', '- from the tower', new Date(2026, 11, 11));
		setLogComputer(undefined);
		expect('log: this computer\'s lines go to its own note, the shared one is left alone', notes.get('Logs/log.md')!.includes('- alone') && !notes.get('Logs/log.md')!.includes('tower') && (notes.get('Logs/log (Tower).md') ?? '').includes('- from the tower'), [...notes.keys()].join());
	}

	// A device keeps its name for this vault (Obsidian's local storage), whatever the computer is called later.
	const local = new Map<string, unknown>();
	const storage = { load: (k: string) => local.get(k) ?? null, save: (k: string, v: unknown) => void local.set(k, v) };
	const fresh = new ComputerStore(() => adapter as never, () => 'P');
	await fresh.identify(storage, undefined, 'Studio');
	// C07: other computers' files are here and Obsidian knows nothing of this device: it asks first.
	expect('enrol: a new device on a vault other computers sync waits to be enrolled, nothing kept yet', fresh.pending?.reason === 'joining' && fresh.pending.newName === 'Studio' && !local.has(DEVICE_KEY), JSON.stringify(fresh.pending));
	fresh.enrol(storage, 'new');
	const keptId = (local.get(DEVICE_KEY) as { name: string; id: string }).id;
	expect('device: the first start keeps the name and a device ID on this device', fresh.here === 'Studio' && (local.get(DEVICE_KEY) as { name: string }).name === 'Studio' && !!keptId);
	const sFresh = normalizeSettings((await fresh.load(dataJson)).raw).settings;
	sFresh.claude[0]!.web.index.fromStudio = entry('S.md', '2026-11-20T00:00:00Z');
	await fresh.save(sFresh, saveData);
	expect('device: its file carries the device ID', parseComputerFile(files.get('P/computers/Studio.json')!)?.device === keptId);
	// The computer is renamed in its system settings: the kept name stays, the history is not orphaned.
	const later = new ComputerStore(() => adapter as never, () => 'P');
	await later.identify(storage, undefined, 'Renamed-PC');
	expect('device: after the computer is renamed, the kept name and file stay', later.here === 'Studio' && computerName() === 'Studio' && normalizeSettings((await later.load(dataJson)).raw).settings.claude[0]!.web.index.fromStudio !== undefined);
	// A second computer with the same network name: told apart by the device ID, it becomes "Studio 2".
	const local2 = new Map<string, unknown>();
	const twin = new ComputerStore(() => adapter as never, () => 'P');
	setComputerName(undefined);
	const host = computerName();
	files.set(`P/computers/${host}.json`, JSON.stringify({ ...splitSettings(towerSettings(), host).local, device: 'someone-else' }));
	await twin.identify({ load: (k) => local2.get(k) ?? null, save: (k, v) => void local2.set(k, v) });
	twin.enrol({ load: (k) => local2.get(k) ?? null, save: (k, v) => void local2.set(k, v) }, 'new'); // C07: enrolled as itself
	expect('device: a second computer of the same name gets its own name and file', twin.here === `${host} 2` && (local2.get(DEVICE_KEY) as { name: string }).name === `${host} 2`, twin.here);
	// A file from before device IDs with this computer's own folders is taken as ours.
	const local3 = new Map<string, unknown>();
	const old = new ComputerStore(() => adapter as never, () => 'P');
	files.set(`P/computers/${host}.json`, JSON.stringify(splitSettings(towerSettings(), host).local));
	await old.identify({ load: (k) => local3.get(k) ?? null, save: (k, v) => void local3.set(k, v) }, () => true);
	expect('device: a file from before device IDs that belongs here is kept', old.here === host);
	// Audit 2026-12-11: a file from before device IDs under this computer's name is ours, whatever
	// is left of its folders (Claude Code clears old session files): the name decides, as before 0.65.
	const byName = new ComputerStore(() => adapter as never, () => 'P');
	await byName.identify({ load: () => null, save: () => undefined }, () => false);
	expect('device: a file from before device IDs under this name is ours even when none of its folders is left (no "name 2" on update)', byName.here === host, byName.here);
	// Obsidian's local storage was lost (vault opened anew, Obsidian reinstalled): the file has a
	// device ID we no longer know, but its folders are on this computer: still ours, ID taken back.
	const local4 = new Map<string, unknown>();
	files.set(`P/computers/${host}.json`, JSON.stringify({ ...splitSettings(towerSettings(), host).local, device: 'my-old-id' }));
	const lost = new ComputerStore(() => adapter as never, () => 'P');
	await lost.identify({ load: (k) => local4.get(k) ?? null, save: (k, v) => void local4.set(k, v) }, () => true);
	expect('enrol: local storage lost, the file\'s folders are here: it proposes carrying on as that computer and keeps nothing until you say so', lost.pending?.reason === 'copied' && lost.pending.continueAs === host && !local4.has(DEVICE_KEY), JSON.stringify(lost.pending));
	lost.enrol({ load: (k) => local4.get(k) ?? null, save: (k, v) => void local4.set(k, v) }, 'carryOn'); // C07: the reinstall answer
	expect('device: local storage lost, the file\'s folders are here: the name, file and device ID are ours again', lost.here === host && (local4.get(DEVICE_KEY) as { id: string }).id === 'my-old-id', JSON.stringify([lost.here, local4.get(DEVICE_KEY)]));
	// The same file, but its folders are not on this computer: a second computer of that name.
	const other = new ComputerStore(() => adapter as never, () => 'P');
	await other.identify({ load: () => null, save: () => undefined }, () => false);
	expect('device: a file with another device ID whose folders are elsewhere is another computer\'s', other.here === `${host} 2`, other.here);
	// A device that has its own kept ID never takes a file with another ID, whatever its folders.
	const kept = new ComputerStore(() => adapter as never, () => 'P');
	await kept.identify({ load: () => ({ name: host, id: 'kept-id' }), save: () => undefined }, () => true);
	expect('device: with a kept ID of its own, a file with another ID is another computer\'s', kept.here === `${host} 2`, kept.here);

	// --- F-353 (C07): enrolment before anything runs or is written by itself ------------------
	{
		const v = new Map<string, string>();
		const vWrites: string[] = [];
		const vAdapter = {
			exists: async (p: string) => v.has(p) || p === 'V' || (p === 'V/computers' && [...v.keys()].some((k) => k.startsWith('V/computers/'))),
			read: async (p: string) => v.get(p) ?? '',
			write: async (p: string, t: string) => {
				vWrites.push(p);
				v.set(p, t);
			},
			mkdir: async () => undefined,
			list: async (dir: string) => ({ files: [...v.keys()].filter((f) => f.startsWith(`${dir}/`) && !f.slice(dir.length + 1).includes('/')), folders: [] }),
		};
		const towerFile = JSON.stringify({ ...splitSettings(towerSettings(), 'Tower').local, device: 'tower-id' });
		const mem = (start?: unknown) => {
			const m = new Map<string, unknown>(start ? [[DEVICE_KEY, start]] : []);
			return { m, s: { load: (k: string) => m.get(k) ?? null, save: (k: string, val: unknown) => void m.set(k, val) } };
		};
		const open = async (st: { load(k: string): unknown; save(k: string, v: unknown): void }, belongs: boolean, hostName = 'Tower', vault = 'C:/Vaults/Brain') => {
			const c = new ComputerStore(() => vAdapter as never, () => 'V');
			await c.identify(st, () => belongs, hostName, vault);
			return c;
		};

		// A vault with no computer file yet: the first computer is enrolled at once, as before.
		const first = mem();
		const alone = await open(first.s, true);
		expect('enrol: the first computer of a vault is enrolled at once, with the vault\'s place kept', alone.pending === null && (first.m.get(DEVICE_KEY) as { vault?: string }).vault === 'C:/Vaults/Brain', JSON.stringify(first.m.get(DEVICE_KEY)));

		v.set('V/computers/Tower.json', towerFile);
		// The original installation: Obsidian knows this device here. Nothing changes.
		const orig = mem({ name: 'Tower', id: 'tower-id', vault: 'C:/Vaults/Brain' });
		const o = await open(orig.s, true);
		expect('enrol: the original installation carries on without being asked', o.pending === null && o.here === 'Tower');
		// Kept by a version before C07 (no vault place): enrolled, the place filled in, not asked.
		const older = mem({ name: 'Tower', id: 'tower-id' });
		const u = await open(older.s, true, 'Tower', 'C:\\Vaults\\Brain\\');
		expect('enrol: a device kept before C07 is not asked after the update; the vault\'s place is filled in', u.pending === null && u.here === 'Tower' && (older.m.get(DEVICE_KEY) as { vault?: string }).vault === 'C:\\Vaults\\Brain\\');
		const again = await open(older.s, true, 'Tower', 'c:/vaults/brain');
		expect('enrol: the same folder written another way (case, slashes) is the same place', again.pending === null);

		// F-21 / D-9: a backup copy opened on the Tower. Obsidian starts it with empty storage; the
		// Tower's file is there and its folders exist here, so it would have become the Tower.
		const backup = mem();
		const b = await open(backup.s, true, 'Tower', 'C:/Backups/Brain copy');
		expect('enrol: a backup copy opened on the original computer is not taken for it unasked', b.pending?.reason === 'copied' && b.pending.continueAs === 'Tower' && b.pending.newName === 'Tower 2' && !backup.m.has(DEVICE_KEY), JSON.stringify(b.pending));
		vWrites.length = 0;
		const sB = normalizeSettings((await b.load({})).raw).settings;
		sB.claude[0]!.web.index.fromCopy = entry('Copy.md', '2026-12-20T00:00:00Z');
		await b.save(sB, async () => undefined);
		expect('enrol: before enrolment nothing is written into the Tower\'s file', !vWrites.some((p) => p.startsWith('V/computers/')) && v.get('V/computers/Tower.json') === towerFile, vWrites.join());
		// Not now: the next start asks again.
		const b2 = await open(backup.s, true, 'Tower', 'C:/Backups/Brain copy');
		expect('enrol: closed without an answer, the next start asks again', b2.pending?.reason === 'copied');
		// A computer of its own: a new ID and "Tower 2", never the Tower's file.
		b2.enrol(backup.s, 'new');
		const keptB = backup.m.get(DEVICE_KEY) as { name: string; id: string; vault: string };
		expect('enrol: "a computer of its own" gives a new name, a new ID and keeps where the vault is', b2.pending === null && b2.here === 'Tower 2' && keptB.name === 'Tower 2' && keptB.id !== 'tower-id' && keptB.vault === 'C:/Backups/Brain copy', JSON.stringify(keptB));
		await b2.save(sB, async () => undefined);
		expect('enrol: once enrolled as its own computer it writes its own file, the Tower\'s stays as it was', v.has('V/computers/Tower 2.json') && v.get('V/computers/Tower.json') === towerFile && parseComputerFile(v.get('V/computers/Tower 2.json')!)?.device === keptB.id);
		const b3 = await open(backup.s, true, 'Tower', 'C:/Backups/Brain copy');
		expect('enrol: once answered it is not asked again', b3.pending === null && b3.here === 'Tower 2');

		// Reinstallation (Obsidian's storage lost, the vault where it was): carrying on keeps the history.
		v.delete('V/computers/Tower 2.json');
		const reinstall = mem();
		const r = await open(reinstall.s, true);
		r.enrol(reinstall.s, 'carryOn');
		const keptR = reinstall.m.get(DEVICE_KEY) as { name: string; id: string };
		expect('enrol: after a reinstall, carrying on takes back the name, file and device ID', r.here === 'Tower' && keptR.name === 'Tower' && keptR.id === 'tower-id');

		// Another computer with the same name and the same folders: told apart only by asking.
		const twinPc = mem();
		const tw = await open(twinPc.s, true, 'Tower', 'C:/Vaults/Brain');
		expect('enrol: a different installation with the same name and matching folders is asked, not merged', tw.pending?.reason === 'copied' && tw.pending.newName === 'Tower 2');
		// Same name, folders elsewhere: a computer of its own, still enrolled first.
		const sameName = await open(mem().s, false);
		expect('enrol: the same name with folders elsewhere is a new computer, enrolled first', sameName.pending?.reason === 'joining' && sameName.here === 'Tower 2');
		// Another computer opening the shared vault (or a copy on another computer).
		const laptop = mem();
		const l = await open(laptop.s, false, 'Laptop', 'D:/Brain');
		expect('enrol: a new computer on a shared vault waits to be enrolled under its own name', l.pending?.reason === 'joining' && l.pending.newName === 'Laptop' && l.here === 'Laptop');
		l.enrol(laptop.s, 'carryOn');
		expect('enrol: a joining computer has only its own name to take', l.here === 'Laptop' && (laptop.m.get(DEVICE_KEY) as { name: string }).name === 'Laptop');

		// The vault moved (Obsidian kept this device's storage, the folder is elsewhere now).
		const moved = mem({ name: 'Tower', id: 'tower-id', vault: 'C:/Vaults/Brain' });
		const mv = await open(moved.s, true, 'Tower', 'E:/Elsewhere/Brain');
		expect('enrol: a vault enrolled in another folder asks before anything runs', mv.pending?.reason === 'moved' && mv.pending.continueAs === 'Tower');
		mv.enrol(moved.s, 'carryOn');
		expect('enrol: carrying on after a move keeps the ID and the new place', mv.here === 'Tower' && (moved.m.get(DEVICE_KEY) as { id: string; vault: string }).vault === 'E:/Elsewhere/Brain' && (moved.m.get(DEVICE_KEY) as { id: string }).id === 'tower-id');
		// A phone or a test without a vault folder: nothing to compare, as before.
		const noPlace = new ComputerStore(() => vAdapter as never, () => 'V');
		await noPlace.identify(mem({ name: 'Tower', id: 'tower-id', vault: 'C:/Vaults/Brain' }).s, () => true, 'Tower');
		expect('enrol: without a known vault folder an enrolled device carries on', noPlace.pending === null);
		setComputerName(undefined);
	}

	// --- added by audit 2026-12-11 ---------------------------------------------------------
	// One computer answers (FEATURES.md section 10): the order comes from the history files. The
	// remote tests fake this number; here it is worked out from real files.
	{
		const q = new Map<string, string>();
		const qAdapter = {
			exists: async (path: string) => q.has(path) || path === 'Q' || path === 'Q/computers',
			read: async (path: string) => q.get(path) ?? '',
			write: async (path: string, text: string) => void q.set(path, text),
			mkdir: async () => undefined,
			list: async (dir: string) => ({ files: [...q.keys()].filter((f) => f.startsWith(`${dir}/`) && !f.slice(dir.length + 1).includes('/')), folders: [] }),
		};
		const fileOf = (computer: string, savedAt: string) => JSON.stringify({ ...splitSettings(normalizeSettings({}).settings, computer).local, savedAt });
		q.set('Q/computers/Tower.json', fileOf('Tower', '2026-12-11T10:00:00.000Z'));
		q.set('Q/computers/Tower (conflict from Laptop 2026-12-11 10-00-00).json', fileOf('Tower', '2026-12-11T09:59:00.000Z'));
		q.set('Q/computers/Laptop.json', fileOf('Laptop', '2026-12-11T09:00:00.000Z'));
		q.set('Q/computers/Zenbook.json', fileOf('Zenbook', '2026-12-11T08:00:00.000Z'));
		const rankOf = async (computer: string): Promise<number> => {
			const st = new ComputerStore(() => qAdapter as never, () => 'Q');
			await st.identify({ load: () => ({ name: computer, id: `id-${computer}` }), save: () => undefined }, undefined, computer);
			await st.load(null);
			return st.turnRank();
		};
		const ranks = [await rankOf('Tower'), await rankOf('Laptop'), await rankOf('Zenbook'), await rankOf('Newcomer')];
		expect('one answers (store): the computer whose history file was saved last goes first, each other one a place later; a sync tool\'s copy of a file counts once; a computer with no file goes last', ranks.join() === '0,1,2,3', ranks.join());
	}

	// Adopt: the earlier versions a note links (`earlier_raw:`) come back, those whose file is still there.
	{
		const there = new Set(['Raw/Chat (version 2026-11-06 1100).json', 'Raw/Chat (version 2026-11-07 0900).json']);
		const app = {
			vault: { getAbstractFileByPath: (path: string) => (there.has(path) ? new TFile(path, { size: 1 }) : null) },
			metadataCache: { getFirstLinkpathDest: (link: string) => { const hit = [...there].find((f) => f === link || f === `${link}.json` || f.endsWith(`/${link}`) || f.endsWith(`/${link}.json`)); return hit ? new TFile(hit, { size: 1 }) : null; } },
		} as never;
		const written = withVersionInfo('---\nuuid: v-1\nupdated: 2026-11-08T10:00:00Z\nunread: true\n---\nBody\n', [
			{ at: '2026-11-06T10:00:00Z', files: ['Raw/Chat (version 2026-11-06 1100).json'] },
			{ at: '2026-11-07T08:00:00Z', files: ['Raw/Chat (version 2026-11-07 0900).json'] },
			{ at: '2026-11-05T08:00:00Z', files: ['Raw/Chat (version 2026-11-05 0900).json'] }, // deleted since
		], 'AI');
		const back = noteVersions(app, written, 'AI/Chat.md');
		expect('adopt: a note\'s earlier versions are read back from its earlier_raw links, a deleted one left out', written.includes('earlier_raw:') && JSON.stringify(back?.map((v) => v.files)) === JSON.stringify([['Raw/Chat (version 2026-11-06 1100).json'], ['Raw/Chat (version 2026-11-07 0900).json']]), JSON.stringify({ back, written }));
		expect('adopt: a note without earlier versions, or without properties, has none', noteVersions(app, '---\nuuid: v-2\n---\nBody', 'AI/x.md') === undefined && noteVersions(app, 'Body only', 'AI/x.md') === undefined);
	}

	// Adopt (claude.ai): every other file lying in the chat's folders is kept under a key of its own.
	{
		const lying = ['C/Artifacts/Chat/view.png', 'C/Artifacts/Chat/report.md', 'C/Attachments/Chat/pic.png'];
		const app = { vault: { adapter: {
			exists: async (dir: string) => lying.some((f) => f.startsWith(`${dir}/`)),
			list: async (dir: string) => ({ files: lying.filter((f) => f.startsWith(`${dir}/`)), folders: [] }),
		} } } as never;
		const index: Record<string, string> = { 'file-1': 'C/Artifacts/Chat/report.md' };
		const n = await adoptFolderFiles(app, index, 'adopted:chat-1:', ['C/Artifacts/Chat', 'C/Attachments/Chat', 'C/Missing/Chat']);
		expect('adopt files: files lying in the chat\'s folders that the history does not list are kept under their own key, known ones are not listed twice', n === 2 && index['adopted:chat-1:view.png'] === 'C/Artifacts/Chat/view.png' && index['adopted:chat-1:pic.png'] === 'C/Attachments/Chat/pic.png' && Object.keys(index).length === 3, JSON.stringify(index));
		expect('adopt files: a second look adds nothing', (await adoptFolderFiles(app, index, 'adopted:chat-1:', ['C/Artifacts/Chat', 'C/Attachments/Chat'])) === 0 && Object.keys(index).length === 3);
	}

	// Result: the "Sync all" line adds up what the parts took over.
	{
		const part = (at: number, adopted?: number): LastRun => ({ ...run(at), newCount: 0, ...(adopted ? { adopted } : {}) });
		const line = allText({ at: 2000, start: 1000, trigger: 'manual' } as never, { a: part(1100, 98), b: part(1200, 19), c: part(1300) }, 3000).text;
		expect('result: Sync all adds up the chats its parts took over', line.includes('117 taken over'), line);
		expect('result: one source\'s last-run line names them too', runText(part(1100, 98), 3000).text.includes('98 taken over'), runText(part(1100, 98), 3000).text);
	}
	setComputerName(undefined);
}

void store().then(() => {
	console.log(failures ? `\n${failures} FAILED` : '\nAll computer tests passed.');
	process.exit(failures ? 1 : 0);
});
