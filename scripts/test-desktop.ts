// Desktop apps test: parsers, renderer, scanner and a full sync run on a fake vault
// and a fake file system. Synthetic data only. Run: npm run test:desktop
// Optional: DESKTOP_LIVE=1 also runs a sync of the real session files on this computer into an
// in-memory vault (read-only on disk) and prints where each session would be saved.

import { unboxPrompts } from '../src/prompt-box';
import { parseClaudeSession, cleanClaudePrompt } from '../src/desktop/claude-code';
import { codexTitles, parseCodexSession } from '../src/desktop/codex';
import { renderDesktopTranscript, sessionFolderName } from '../src/desktop/render';
import { claudeAppDataRoots, claudeHome, codexHomes, defaultRoots, isPackedSession, listSessionFiles, sameOrUnder, sessionStem, sessionText, typedFolder, type DesktopFs } from '../src/desktop/scan';
import * as zlib from 'node:zlib';
import { inTempFolder } from '../src/desktop/session-save';
import { dialogStartPath, vaultRelative } from '../src/folder-dialog';
import { hostLabel, setComputerName } from '../src/computer';
import { expandHome, isWindowsPath } from '../src/platform';
import { runDesktopSync } from '../src/desktop/sync';
import { claudeGroups, claudePlacement, codexProjectFor, normFolder, parseClaudeMeta, parseCodexState } from '../src/desktop/sections';
import { findLatestJson, lastJsonObject, snappyDecompress } from '../src/desktop/leveldb';
import { layoutMoves, layoutRoot, moveToAppLayout } from '../src/desktop/layout';
import { mergeDesktop, normalizeSettings } from '../src/migrate';
import { addAccount, nameProblem, removeAccount } from '../src/accounts';
import { desktopOwner, elsewhereText } from '../src/desktop/sync';
import { claudeAuth } from '../src/claude-auth';
import { followRename } from '../src/follow';
import { desktopRawMoves } from '../src/raw-move';
import { lookupParts, readWrite } from './fake-vault';
import { TRAP_TEXT, trapChecks } from './note-text-cases';
import { type ChatgptAccount, type ClaudeAccount, type Settings } from '../src/settings';
import { FileSystemAdapter, TFile, TFolder } from 'obsidian';
import { newestFirst } from '../src/select';
import { tagAccount, untagAccount } from '../src/naming';
import { refreshEntries, type IndexedPaths } from '../src/reindex';
import { massMissing } from '../src/missing-guard';
import { noteHash } from '../src/versions';
import { saveSessionFiles } from '../src/desktop/session-save';

let failures = 0;
function expect(label: string, ok: boolean, detail = '') {
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
	if (!ok) failures++;
}
const jl = (...o: unknown[]) => o.map((x) => JSON.stringify(x)).join('\n') + '\n';

// --- Claude Code ---------------------------------------------------------
const SID = '11111111-2222-3333-4444-555555555555';
const claudeFile = jl(
	{ type: 'session-owner', sessionId: SID },
	{ type: 'user', isSidechain: false, cwd: 'D:\\BrainTest', sessionId: SID, timestamp: '2026-11-06T10:00:00.000Z', message: { role: 'user', content: 'Build the thing\n\n<linked_content path="01 Daily/x.md" />' } },
	{ type: 'user', isMeta: true, timestamp: '2026-11-06T10:00:01.000Z', message: { role: 'user', content: 'meta stuff' } },
	{ type: 'attachment', timestamp: '2026-11-06T10:00:01.000Z', attachment: { type: 'environment' } },
	{ type: 'assistant', timestamp: '2026-11-06T10:00:02.000Z', message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'thinking', thinking: 'secret' }] } },
	{ type: 'assistant', timestamp: '2026-11-06T10:00:03.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'Looking.' }] } },
	{ type: 'assistant', timestamp: '2026-11-06T10:00:04.000Z', message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Read' }] } },
	{ type: 'user', timestamp: '2026-11-06T10:00:05.000Z', message: { role: 'user', content: [{ type: 'tool_result', content: 'file body' }] } },
	{ type: 'assistant', timestamp: '2026-11-06T10:00:06.000Z', message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Edit' }] } },
	{ type: 'assistant', timestamp: '2026-11-06T10:00:07.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } },
	{ type: 'user', timestamp: '2026-11-06T10:05:00.000Z', message: { role: 'user', content: '<system-reminder>ignore me</system-reminder>' } },
	{ type: 'user', timestamp: '2026-11-06T10:06:00.000Z', message: { role: 'user', content: '<task-notification>bg done</task-notification>' } },
	{ type: 'user', timestamp: '2026-11-06T10:07:00.000Z', message: { role: 'user', content: [{ type: 'text', text: 'Thanks <system-reminder>x</system-reminder>' }] } },
	{ type: 'ai-title', aiTitle: 'AI made title', sessionId: SID },
	{ type: 'custom-title', customTitle: 'My title', sessionId: SID },
) + '{"type":"user","trunc';
const cs = parseClaudeSession(claudeFile, SID)!;
expect('claude: parsed', !!cs);
expect('claude: id from file name', cs.id === SID && parseClaudeSession(claudeFile, 'fork-file')!.id === 'fork-file');
expect('claude: custom title wins', cs.title === 'My title');
expect('claude: cwd and model', cs.cwd === 'D:\\BrainTest' && cs.model === 'claude-opus-5-5');
expect('claude: 4 turns (You, Claude, You, …)', cs.turns.length === 3 && cs.turns.map((t) => t.role).join() === 'user,assistant,user', cs.turns.map((t) => t.role).join());
const asst = cs.turns[1]!.parts;
expect('claude: tool steps merged across tool results', JSON.stringify(asst) === JSON.stringify([{ text: 'Looking.' }, { tools: 2 }, { text: 'Done.' }]), JSON.stringify(asst));
expect('claude: system reminders stripped', cs.turns[2]!.parts[0]!.toString() !== '' && (cs.turns[2]!.parts[0] as { text: string }).text === 'Thanks');
expect('claude: linked file shown', (cs.turns[0]!.parts[0] as { text: string }).text.includes('📎 01 Daily/x.md'));
expect('claude: thinking left out', !JSON.stringify(cs.turns).includes('secret'));
expect('claude: dates', cs.created === '2026-11-06T10:00:00.000Z' && cs.updated === '2026-11-06T10:07:00.000Z');
expect('claude: slash command', cleanClaudePrompt('<command-name>/compact</command-name><command-args>now</command-args>') === '`/compact now`');
expect('claude: pasted text quoted', cleanClaudePrompt('<pasted_content id="a">\nhello\n</pasted_content>').startsWith('> [!quote] Pasted\n> hello'));
expect('claude: empty session is null', parseClaudeSession(jl({ type: 'session-owner' }), 'x') === null);
const side = parseClaudeSession(jl({ type: 'user', isSidechain: true, timestamp: '2026-11-06T10:00:00Z', message: { role: 'user', content: 'sub task' } }), 'x')!;
expect('claude: sidechain marked as subagent', side.isSubagent === true);

// --- Codex ---------------------------------------------------------------
const TID = '01a1b0b2-fd16-78b1-9634-c3fc1d130825';
const item = (time: string, it: unknown) => ({ timestamp: time, type: 'event_msg', payload: { type: 'item_completed', item: it } });
const codexFile = jl(
	{ timestamp: '2026-11-06T11:51:22.000Z', type: 'session_meta', payload: { id: TID, timestamp: '2026-11-06T11:51:22.000Z', cwd: 'D:\\BrainTest\\SecondBrain\\Open', source: 'vscode', thread_source: 'user', forked_from_id: 'parent-1' } },
	{ timestamp: '2026-11-06T11:51:23.000Z', type: 'turn_context', payload: { model: 'gpt-6' } },
	{ timestamp: '2026-11-06T11:51:23.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>x</environment_context>' }] } },
	item('2026-11-06T11:53:00.000Z', { type: 'UserMessage', content: [{ type: 'text', text: 'Fix the sync' }] }),
	item('2026-11-06T11:53:05.000Z', { type: 'Reasoning', summary_text: ['hmm'] }),
	item('2026-11-06T11:53:06.000Z', { type: 'AgentMessage', content: [{ type: 'Text', text: 'Checking.' }], phase: 'commentary' }),
	item('2026-11-06T11:53:07.000Z', { type: 'CommandExecution', command: ['ls'] }),
	item('2026-11-06T11:53:08.000Z', { type: 'FileChange', changes: {} }),
	item('2026-11-06T11:53:09.000Z', { type: 'AgentMessage', content: [{ type: 'Text', text: 'Fixed.' }], phase: 'final_answer' }),
	item('2026-11-06T11:54:00.000Z', { type: 'UserMessage', content: [{ type: 'text', text: 'Thanks' }, { type: 'image' }] }),
);
// --- Text shown as written (note-text.ts), Claude Code and Codex ----------
{
	const trapClaude = parseClaudeSession(jl(
		{ type: 'user', sessionId: 'trap', timestamp: '2026-11-06T10:00:00.000Z', message: { role: 'user', content: [
			{ type: 'text', text: TRAP_TEXT },
			{ type: 'text', text: '<pasted_content id="p">\nPasted <b> $5\n</pasted_content>' },
			{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } },
		] } },
		{ type: 'assistant', timestamp: '2026-11-06T10:00:02.000Z', message: { role: 'assistant', content: [{ type: 'text', text: TRAP_TEXT }, { type: 'tool_use', name: 'Read' }] } },
	), 'trap')!;
	const cmd = renderDesktopTranscript(trapClaude, { source: 'x.jsonl' });
	for (const part of cmd.split(/\n## (?:You|Claude)/).slice(1)) for (const [label, ok] of trapChecks(part)) expect(`claude code text as written: ${label}`, ok, ok ? '' : part);
	expect('claude code text as written: pasted text quoted and shown as written, image and tool lines kept', cmd.includes('> [!quote] Pasted\n> Pasted \\<b> \\$5') && cmd.includes('*[image]*') && !cmd.includes('\uE000') && cmd.includes('*(1 tool step)*'), cmd);
	const trapCodex = parseCodexSession(jl(
		{ timestamp: '2026-11-06T11:51:22.000Z', type: 'session_meta', payload: { id: 'trap-codex', timestamp: '2026-11-06T11:51:22.000Z', cwd: 'D:\\x', thread_source: 'user' } },
		item('2026-11-06T11:53:00.000Z', { type: 'UserMessage', content: [{ type: 'text', text: TRAP_TEXT }] }),
		item('2026-11-06T11:53:09.000Z', { type: 'AgentMessage', content: [{ type: 'Text', text: TRAP_TEXT }], phase: 'final_answer' }),
	))!;
	const xmd = renderDesktopTranscript(trapCodex, { source: 'x.jsonl' });
	for (const part of xmd.split(/\n## (?:You|Codex)/).slice(1)) for (const [label, ok] of trapChecks(part)) expect(`codex text as written: ${label}`, ok, ok ? '' : part);
	expect('codex text as written: both turns there', (xmd.match(/\n## (?:You|Codex)/g) ?? []).length === 2, xmd);
}

const titles = codexTitles(jl({ id: TID, thread_name: 'Old name' }, { id: TID, thread_name: 'Fix ChatBridge sync' }));
const cx = parseCodexSession(codexFile, titles)!;
expect('codex: parsed', !!cx && cx.id === TID);
expect('codex: latest title from session index', cx.title === 'Fix ChatBridge sync');
expect('codex: injected context ignored', cx.turns[0]?.role === 'user' && (cx.turns[0].parts[0] as { text: string }).text === 'Fix the sync');
expect('codex: turns and tool steps', JSON.stringify(cx.turns.map((t) => t.parts)) === JSON.stringify([[{ text: 'Fix the sync' }], [{ text: 'Checking.' }, { tools: 2 }, { text: 'Fixed.' }], [{ text: 'Thanks\n\n*[image]*' }]]), JSON.stringify(cx.turns.map((t) => t.parts)));
expect('codex: model, fork, not subagent', cx.model === 'gpt-6' && cx.forkedFrom === 'parent-1' && !cx.isSubagent);
expect('codex: title falls back to first prompt', parseCodexSession(codexFile)!.title === 'Fix the sync');
const guardian = parseCodexSession(jl(
	{ timestamp: '2026-11-07T08:00:00Z', type: 'session_meta', payload: { id: 'g1', parent_thread_id: 'p', source: { subagent: { other: 'guardian' } } } },
	{ timestamp: '2026-11-07T08:00:01Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Judge this action' }] } },
))!;
expect('codex: guardian review marked as subagent (fallback format)', guardian.isSubagent && guardian.turns[0]?.role === 'user');
const legacy = parseCodexSession(jl(
	{ timestamp: '2025-01-01T00:00:00Z', type: 'session_meta', payload: { id: 'L1' } },
	{ timestamp: '2025-01-01T00:00:01Z', type: 'event_msg', payload: { type: 'user_message', message: 'hello' } },
	{ timestamp: '2025-01-01T00:00:02Z', type: 'response_item', payload: { type: 'function_call' } },
	{ timestamp: '2025-01-01T00:00:03Z', type: 'event_msg', payload: { type: 'agent_message', message: 'hi' } },
))!;
expect('codex: older event_msg format', JSON.stringify(legacy.turns.map((t) => t.parts)) === JSON.stringify([[{ text: 'hello' }], [{ tools: 1 }, { text: 'hi' }]]));

// --- render --------------------------------------------------------------
expect('folder: last part of cwd', sessionFolderName('D:\\BrainTest\\SecondBrain\\Open', 'Other') === 'Open');
expect('folder: scratch workspace', sessionFolderName('C:\\Users\\W\\AppData\\Local\\Claude\\Data\\x\\scratch\\workspaces\\abc', 'Other') === 'Scratch');
expect('folder: codex scratch thread', sessionFolderName('C:/Users/W/Documents/Codex/2026-11-03/find-the-gpu', 'Other') === 'Scratch');
expect('claude: app title wins', parseClaudeSession(claudeFile, SID, new Map([[SID, 'From app']]))!.title === 'From app');
// --- sections ------------------------------------------------------------
const metaA = parseClaudeMeta(JSON.stringify({ sessionId: 'local_a', cliSessionId: 'cli-a', priorCliSessionIds: ['cli-a0'], title: 'Parent' }))!;
const metaB = parseClaudeMeta(JSON.stringify({ sessionId: 'local_b', cliSessionId: 'cli-b', title: 'Fork', forkedFromSessionId: 'local_a' }))!;
const metaC = parseClaudeMeta(JSON.stringify({ sessionId: 'local_c', cliSessionId: 'cli-c', title: 'Side', spawnedFrom: { sessionId: 'local_b' } }))!;
expect('meta: ids, prior ids, title', metaA.localId === 'local_a' && metaA.cliIds.join() === 'cli-a,cli-a0' && metaA.title === 'Parent');
expect('meta: parent from fork or spawn', metaB.parentLocalId === 'local_a' && metaC.parentLocalId === 'local_b' && parseClaudeMeta('{}') === null);
const groupsValue = { 'acc/org': { groups: [{ id: 'g1', name: 'Obsidian', mode: 'code' }], assignments: { 'code:local_a': 'g1', 'code:local_x': 'gone' }, order: {} } };
const groups = claudeGroups(groupsValue);
expect('groups: assignment -> name, unknown group ignored', groups.get('local_a') === 'Obsidian' && groups.size === 1);
const metas = new Map([metaA, metaB, metaC].map((m) => [m.localId, m]));
expect('placement: own group, no parent', JSON.stringify(claudePlacement('local_a', metas, groups)) === JSON.stringify({ group: 'Obsidian' }));
const pc = claudePlacement('local_c', metas, groups);
expect('placement: grandchild inherits group, nested under its parent', pc.group === 'Obsidian' && pc.parentTitle === 'Fork');
expect('placement: no group', claudePlacement('local_z', metas, groups).group === undefined);
const codexState = parseCodexState(JSON.stringify({
	'local-projects': { p1: { name: '2nd Brain', rootPaths: ['D:\\BrainTest\\SecondBrain\\Open'] }, p2: { name: 'Sub', rootPaths: ['D:\\BrainTest\\SecondBrain\\Open\\Sub'] } },
	'thread-project-assignments': { t9: { projectKind: 'local', projectId: 'p2' } },
}));
expect('codex: project by folder (\\\\?\\ prefix, case)', codexProjectFor(codexState, 't1', String.raw`\\?\d:\braintest\secondbrain\open`) === '2nd Brain');
expect('codex: deepest project folder wins', codexProjectFor(codexState, 't1', 'D:/BrainTest/SecondBrain/Open/Sub/x') === 'Sub');
expect('codex: assignment wins over folder', codexProjectFor(codexState, 't9', 'C:/elsewhere') === 'Sub');
expect('codex: no project', codexProjectFor(codexState, 't1', 'C:/Users/W/Documents/Codex/2026-11-03/x') === undefined && normFolder('C:\\A\\') === 'c:/a');

// --- leveldb -------------------------------------------------------------
const lit = (s: string) => new TextEncoder().encode(s);
// Snappy: literal "abcd" then a copy of 4 bytes from offset 4 -> "abcdabcd".
expect('snappy: literal + copy', new TextDecoder().decode(snappyDecompress(new Uint8Array([8, 3 << 2, 97, 98, 99, 100, 0x01, 4]))) === 'abcdabcd');
expect('json: last parseable copy wins', JSON.stringify(lastJsonObject('x"k":{"a":1}y"k":{"a":2,"s":"}"}z"k":{broken', 'k')) === '{"a":2,"s":"}"}');
const logA = lit(`junk "customGroupsByScope":${JSON.stringify({ old: { groups: [], assignments: {} } })}`);
const logB = lit(`\u0001"customGroupsByScope":${JSON.stringify(groupsValue)} tail`);
expect('leveldb: newest file wins', claudeGroups(findLatestJson([['000005.log', logA], ['000158.log', logB]], 'customGroupsByScope')).get('local_a') === 'Obsidian');
const utf16 = new Uint8Array(Array.from(`"customGroupsByScope":${JSON.stringify(groupsValue)}`).flatMap((c) => [c.charCodeAt(0), 0]));
expect('leveldb: UTF-16 value', claudeGroups(findLatestJson([['000009.log', utf16]], 'customGroupsByScope')).size === 1);
expect('folder: drive root and missing', sessionFolderName('D:\\', 'Other') === 'Other' && sessionFolderName(undefined, 'Other') === 'Other');
const md = renderDesktopTranscript(cs, { source: 'C:\\Users\\W\\.claude\\projects\\D--BrainTest\\x.jsonl', rawFileName: 'x.jsonl' });
expect('render: frontmatter', md.startsWith('---\napp: "Claude desktop"\nsession: ' + SID) && md.includes('source: "C:/Users/W/.claude/projects/D--BrainTest/x.jsonl"') && md.includes('raw: "[[x.jsonl]]"') && md.includes('unread: true'));
expect('render: speakers and tool line', md.includes('## You · ') && md.includes('## Claude · ') && md.includes('*(2 tool steps)*'));

// --- fake file system + vault -------------------------------------------
class FakeFs implements DesktopFs {
	home = 'C:/Users/W';
	files = new Map<string, { text: string; mtime: number }>();
	env = (n: string) => (n === 'LOCALAPPDATA' ? 'C:/Users/W/AppData/Local' : undefined);
	put(path: string, text: string, mtime: number) {
		this.files.set(path, { text, mtime });
	}
	async readDir(dir: string) {
		const pre = dir.replace(/\/$/, '') + '/';
		const out = new Map<string, boolean>();
		for (const p of this.files.keys()) {
			if (!p.startsWith(pre)) continue;
			const rest = p.slice(pre.length).split('/');
			out.set(rest[0]!, rest.length > 1);
		}
		return [...out].map(([name, dir]) => ({ name, dir }));
	}
	async stat(p: string) {
		const f = this.files.get(p);
		return f ? { size: f.text.length, mtimeMs: f.mtime } : null;
	}
	async readText(p: string) {
		return this.files.get(p)?.text ?? null;
	}
	async readBytes(p: string) {
		const f = this.files.get(p);
		return f ? new TextEncoder().encode(f.text) : null;
	}
}

// --- macOS and Linux ------------------------------------------------------
{
	const mac = new FakeFs();
	mac.home = '/Users/w';
	mac.env = () => undefined;
	const linux = new FakeFs();
	linux.home = '/home/w';
	linux.env = (n: string) => (n === 'XDG_CONFIG_HOME' ? '/home/w/.cfg' : undefined);

	expect('mac: session folders', defaultRoots(mac, 'claude').join() === '/Users/w/.claude/projects' && defaultRoots(mac, 'codex').join() === '/Users/w/.codex/sessions,/Users/w/.codex/archived_sessions');
	expect('mac: Claude app data', claudeAppDataRoots(mac).join('|') === '/Users/w/Library/Application Support/Claude|/Users/w/.config/Claude');
	expect('linux: Claude app data follows XDG_CONFIG_HOME', claudeAppDataRoots(linux).join('|') === '/home/w/Library/Application Support/Claude|/home/w/.cfg/Claude|/home/w/.config/Claude');
	linux.env = (n: string) => (n === 'XDG_CONFIG_HOME' ? 'relative/cfg' : undefined);
	expect('linux: a relative XDG_CONFIG_HOME is ignored', !claudeAppDataRoots(linux).some((r) => r.startsWith('relative')));
	linux.env = (n: string) => (n === 'CLAUDE_CONFIG_DIR' ? '~/.claude-work' : undefined);
	expect('linux: ~ in CLAUDE_CONFIG_DIR', claudeHome(linux) === '/home/w/.claude-work');

	expect('~: home folder', expandHome('~/.codex-work/sessions', '/home/w') === '/home/w/.codex-work/sessions' && expandHome('~', '/Users/w/') === '/Users/w' && expandHome('~\\x', 'C:\\Users\\W') === 'C:\\Users\\W\\x');
	expect('~: other spellings untouched', expandHome('~bob/x', '/home/w') === '~bob/x' && expandHome('/a/~/b', '/home/w') === '/a/~/b' && expandHome('~/x', '') === '~/x');
	expect('~: typed extra folder', typedFolder(linux, ' ~/.codex-work/sessions ') === '/home/w/.codex-work/sessions');
	expect('~: second Codex home found', codexHomes(linux, ['~/.codex-work/sessions']).join() === '/home/w/.codex,/home/w/.codex-work');

	expect('temp: all three systems', inTempFolder('C:\\Users\\W\\AppData\\Local\\Temp\\a.png') && inTempFolder('/tmp/a.png') && inTempFolder('/var/tmp/a.png')
		&& inTempFolder('/var/folders/zz/abc/T/a.png') && inTempFolder('/private/var/folders/zz/abc/T/a.png') && inTempFolder('/private/tmp/a.png'));
	expect('temp: not a normal folder', !inTempFolder('/home/w/tmp/a.png') && !inTempFolder('/Users/w/Documents/a.png') && !inTempFolder('D:/Work/Temp/a.png'));

	expect('paths: Windows or not', isWindowsPath('C:\\V') && isWindowsPath('d:/V') && isWindowsPath('\\\\nas\\share') && !isWindowsPath('/Users/w/V') && !isWindowsPath('/home/w/V'));
	expect('dialog: starts with the system\'s separators', dialogStartPath('C:\\Vault', 'AI Chats/Claude') === 'C:\\Vault\\AI Chats\\Claude' && dialogStartPath('/Users/w/Vault', 'AI Chats/Claude') === '/Users/w/Vault/AI Chats/Claude' && dialogStartPath('/home/w/Vault/', '') === '/home/w/Vault');
	const rel = (base: string, chosen: string, p: 'win32' | 'darwin' | 'linux') => {
		const r = vaultRelative(base, chosen, p);
		return r.ok ? r.path : r.reason;
	};
	expect('dialog: Windows pick', rel('C:\\Vault', 'c:\\vault\\AI Chats\\Claude', 'win32') === 'AI Chats/Claude' && rel('C:\\Vault', 'C:\\Vault', 'win32') === 'root' && rel('C:\\Vault', 'C:\\Vault2\\x', 'win32') === 'outside');
	expect('dialog: macOS pick', rel('/Users/w/Vault', '/Users/w/Vault/AI Chats/Claude', 'darwin') === 'AI Chats/Claude' && rel('/Users/w/Vault', '/Users/w/vault/AI Chats', 'darwin') === 'AI Chats' && rel('/Users/w/Vault', '/Users/w/Vault/.obsidian', 'darwin') === 'hidden');
	expect('dialog: Linux pick is case-sensitive', rel('/home/w/Vault', '/home/w/Vault/AI Chats', 'linux') === 'AI Chats' && rel('/home/w/Vault', '/home/w/vault/AI Chats', 'linux') === 'outside' && rel('/home/w/Vault', '/home/w/Vault/', 'linux') === 'root');
	expect('dialog: a backslash in a Linux folder name stays', rel('/home/w/Vault', '/home/w/Vault/a\\b', 'linux') === 'a\\b');

	expect('computer: network ending dropped', hostLabel('My-MacBook-Pro.local') === 'My-MacBook-Pro' && hostLabel('tower.fritz.box') === 'tower' && hostLabel('Tower') === 'Tower');
	expect('computer: an address is no name', hostLabel('192.168.1.20') === '' && hostLabel('fe80::1') === '' && hostLabel('  ') === '');
	expect('folder: macOS and Linux working folders', sessionFolderName('/Users/w/dev/My Repo/', 'Other') === 'My Repo' && sessionFolderName('/', 'Other') === 'Other' && sessionFolderName('/home/w/.claude/scratch-workspaces/a/b/scratch-1', 'Other') === 'Scratch');
}

const vaultFiles = new Map<string, string>();
const vaultFolders = new Set<string>();
const vault = {
	getAbstractFileByPath: (p: string) => (vaultFiles.has(p) ? Object.assign(new TFile(), { path: p }) : vaultFolders.has(p) ? {} : null),
	createFolder: async (p: string) => void vaultFolders.add(p),
	create: async (p: string, d: string) => {
		if (vaultFiles.has(p)) throw new Error('exists ' + p);
		vaultFiles.set(p, d);
	},
	process: async () => undefined,
	...readWrite(vaultFiles),
	getFiles: lookupParts(vaultFiles).getFiles,
};
const settings: Settings = normalizeSettings({ maxChatsPerRun: 0, chatFolder: '30 Sources/AI Chats/Claude Chat', logPath: 'log.md' }).settings;
expect('settings: layout next to Claude Chat', settings.claude[0]!.desktop.folder === '30 Sources/AI Chats/Claude/Code-Local/This computer' && settings.chatgpt[0]!.desktop.folder === '30 Sources/AI Chats/ChatGPT/Codex-Local/This computer');
{
	const catalog = { fetchedAt: 't', rows: [{ id: 'a', name: 'Ticked' }, { id: 'b', name: 'Private' }] };
	const lumoWeb = (projects: string[]) => normalizeSettings({ claude: [{}], chatgpt: [{}], lumo: [{ web: { projects, projectCatalog: catalog } }] }).settings.lumo[0]!.web;
	expect('settings: unticked Lumo names are dropped on load', lumoWeb(['a']).projectCatalog?.rows.map((r) => r.name).join() === 'Ticked');
	expect('settings: no Lumo names kept when nothing is ticked', lumoWeb([]).projectCatalog === undefined);
	const chatgpt = normalizeSettings({ claude: [{}], chatgpt: [{ web: { projects: [], projectCatalog: catalog } }] }).settings.chatgpt[0]!.web;
	expect('settings: other providers keep their list', chatgpt.projectCatalog?.rows.length === 2);
}
expect('settings: saved values win', mergeDesktop({ claude: { enabled: false, folder: 'X', extraFolders: [], index: {} } } as never, 'A/B').claude.folder === 'X');
const from016 = mergeDesktop({ claude: { enabled: true, folder: 'S/Claude Desktop', extraFolders: [], index: {} }, codex: { enabled: true, folder: 'S/Codex', extraFolders: [], index: {} } } as never, 'S/Claude Chat');
expect('settings: unused 0.16.0 folders move to the layout', from016.claude.folder === 'S/Claude/Code-Local/This computer' && from016.codex.folder === 'S/ChatGPT/Codex-Local/This computer');
const used016 = mergeDesktop({ codex: { enabled: true, folder: 'S/Codex', extraFolders: [], index: { t: {} } } } as never, 'S/Claude Chat');
expect('settings: used 0.16.0 folder is kept', used016.codex.folder === 'S/Codex');
expect('layout: root next to or above the chat folder', layoutRoot('S/Claude Chat') === 'S' && layoutRoot('S/Claude Desktop/Chat') === 'S' && layoutRoot('S/Claude/Chat') === 'S' && layoutRoot('Claude Chat') === '');

// Sync order: newest change first, also for chats being repaired.
{
	const job = (id: string, at: string) => ({ item: { uuid: id, updated_at: at } });
	const order = newestFirst([job('old', '2026-01-01T00:00:00Z'), job('new', '2026-11-10T00:00:00Z'), job('mid', '2026-06-01T00:00:00Z')]).map((j) => j.item.uuid).join();
	expect('order: newest first', order === 'new,mid,old', order);
}

// account: in the front matter.
{
	const md = '---\nuuid: x\nunread: true\n---\n\nHi';
	const tagged = tagAccount(md, 'B - Yearly');
	expect('account: right after the opening line, quoted', tagged === '---\naccount: "B - Yearly"\nuuid: x\nunread: true\n---\n\nHi', tagged);
	expect('account: left out for comparing', untagAccount(tagged) === md && untagAccount(md) === md);
	expect('account: nothing added without front matter', tagAccount('Hi', 'A') === 'Hi');
}

// Refresh index: finds moved notes by chat ID, raw files by link or unique name.
{
	const files = new Set(['New/a.md', 'New/b.md', 'New/c.md', 'Raw/a.json', 'Other/b.json', 'Twice/c.json', 'Again/c.json']);
	const entry = (id: string, md: string, raws: string[]) => {
		const e = { id, md, raws: [...raws] } as IndexedPaths;
		e.setMd = (p) => (e.md = p);
		e.setRaw = (k, p) => (e.raws[k] = p);
		return e;
	};
	const moved = entry('a', 'Old/a.md', ['Old/a.json']);
	const rawOnly = entry('b', 'New/b.md', ['Gone/b.json']);
	const ambiguous = entry('c', 'New/c.md', ['Gone/c.json']);
	const lost = entry('d', 'Old/d.md', ['Old/d.json']);
	const r = refreshEntries([moved, rawOnly, ambiguous, lost], {
		exists: (p) => files.has(p),
		transcriptOf: (id) => (id === 'a' ? 'New/a.md' : null),
		rawLinkOf: (md) => (md === 'New/a.md' ? 'Raw/a.json' : null),
		uniqueByName: (name) => ({ 'b.json': 'Other/b.json' } as Record<string, string>)[name] ?? null,
	});
	expect('reindex: moved transcript found by chat ID', moved.md === 'New/a.md' && moved.raws[0] === 'Raw/a.json');
	expect('reindex: raw file found by unique name', rawOnly.raws[0] === 'Other/b.json');
	expect('reindex: a name found twice is not guessed', ambiguous.raws[0] === 'Gone/c.json');
	expect('reindex: counts', r.checked === 4 && r.relinked === 3 && r.missing === 1 && lost.md === 'Old/d.md', JSON.stringify(r));
}
const renameFile = async (f: { path: string }, to: string) => {
	if (vaultFiles.has(to)) throw new Error('exists ' + to);
	vaultFiles.set(to, vaultFiles.get(f.path)!);
	vaultFiles.delete(f.path);
};
const plugin = { app: { vault, metadataCache: lookupParts(vaultFiles).metadataCache, fileManager: { processFrontMatter: async () => undefined, renameFile } }, settings, saveSettings: async () => undefined } as never;

(async () => {
	const fs = new FakeFs();
	const NOW = Date.parse('2026-11-07T12:00:00Z');
	const old = NOW - 3600_000;
	const cPath = `C:/Users/W/.claude/projects/D--BrainTest/${SID}.jsonl`;
	fs.put(cPath, claudeFile, old);
	fs.put(`C:/Users/W/.claude/projects/D--BrainTest/${SID}/subagents/agent-1.jsonl`, claudeFile, old);
	fs.put('C:/Users/W/.claude/projects/D--BrainTest/active.jsonl', claudeFile.replace(SID, 'aaaa'), NOW - 60_000);
	fs.put('C:/Users/W/.claude/projects/D--BrainTest/empty.jsonl', jl({ type: 'session-owner' }), old);
	fs.put('C:/Users/W/.codex/sessions/2026/11/06/rollout-a.jsonl', codexFile, old);
	fs.put('C:/Users/W/.codex/sessions/2026/11/07/rollout-g.jsonl', jl({ timestamp: '2026-11-07T08:00:00Z', type: 'session_meta', payload: { id: 'g1', source: { subagent: 'x' } } }, { timestamp: '2026-11-07T08:00:01Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Judge' }] } }), old);
	fs.put('C:/Users/W/.codex/session_index.jsonl', jl({ id: TID, thread_name: 'Fix ChatBridge sync' }), old);
	const appData = 'C:/Users/W/AppData/Local/Claude-Data/claude_x';
	fs.put(`${appData}/claude-code-sessions/acc/org/local_abc.json`, JSON.stringify({ sessionId: 'local_abc', cliSessionId: SID, title: 'Sidebar title', titleSource: 'user' }), old);
	fs.put(`${appData}/claude-code-sessions/acc/org/local_fork.json`, JSON.stringify({ sessionId: 'local_fork', cliSessionId: 'fork-1', title: 'Sidebar title (fork)', forkedFromSessionId: 'local_abc' }), old);
	fs.put(`${appData}/Local Storage/leveldb/000003.log`, `"customGroupsByScope":${JSON.stringify({ 'acc/org': { groups: [{ id: 'g1', name: 'Obsidian' }], assignments: { 'code:local_abc': 'g1' } } })}`, old);
	fs.put('C:/Users/W/.claude/projects/D--BrainTest/fork-1.jsonl', claudeFile.replace(new RegExp(SID, 'g'), 'fork-1'), old);
	fs.put('C:/Users/W/.codex/.codex-global-state.json', JSON.stringify({ 'local-projects': { p: { name: '2nd Brain', rootPaths: ['D:\\BrainTest\\SecondBrain\\Open'] } } }), old);
	fs.put('E:/Cowork/s1.jsonl', claudeFile.replace(new RegExp(SID, 'g'), 'cowork-1'), old);

	const listed = await listSessionFiles(fs, 'claude', []);
	expect('scan: subagents folder skipped', listed.length === 4 && !listed.some((f) => f.path.includes('subagents')), listed.map((f) => f.path).join());
	expect('scan: codex index file is not a session', (await listSessionFiles(fs, 'codex', [])).length === 2);

	settings.claude[0]!.desktop.extraFolders = ['E:\\Cowork'];
	const r1 = await runDesktopSync(plugin, undefined, fs, NOW);
	expect('sync 1: no stop', !r1.stopped, r1.stopped);
	expect('sync 1: 4 new (claude, fork, codex, extra folder)', r1.newCount === 4, JSON.stringify(r1));
	expect('sync 1: active session waits', r1.active === 1);
	expect('sync 1: empty + guardian skipped', r1.empty === 2);
	const code = '30 Sources/AI Chats/Claude/Code-Local/This computer';
	const claudeMd = `${code}/Obsidian/2026-11-06 Sidebar title.md`;
	expect('sync 1: claude session in its sidebar group', vaultFiles.has(claudeMd), [...vaultFiles.keys()].join(' | '));
	expect('sync 1: fork nested under its parent in the same group', vaultFiles.has(`${code}/Obsidian/Sidebar title/2026-11-06 Sidebar title (fork).md`));
	expect('sync 1: session outside a group by working folder', vaultFiles.has(`${code}/BrainTest/2026-11-06 My title.md`));
	expect('sync 1: codex thread in its project', vaultFiles.has('30 Sources/AI Chats/ChatGPT/Codex-Local/This computer/2nd Brain/2026-11-06 Fix ChatBridge sync.md'));
	expect('sync 1: section in frontmatter', vaultFiles.get(claudeMd)!.includes('section: "Obsidian"'));
	expect('sync 1: no raw copy by default', ![...vaultFiles.keys()].some((p) => p.endsWith('.jsonl')));

	const r2 = await runDesktopSync(plugin, undefined, fs, NOW);
	expect('sync 2: nothing new, unchanged counted', r2.newCount === 0 && r2.changedCount === 0 && r2.unchanged === 4, JSON.stringify(r2));
	expect('sync 2: groups cached for when the app storage is unreadable', settings.claude[0]!.desktop.groupCache?.local_abc === 'Obsidian');

	// Renamed in the app while the session file stays the same: the note follows the app's title.
	{
		const codexMd = '30 Sources/AI Chats/ChatGPT/Codex-Local/This computer/2nd Brain/2026-11-06 Fix ChatBridge sync.md';
		const codexNew = codexMd.replace('Fix ChatBridge sync', 'Sync fix for ChatBridge');
		fs.put('C:/Users/W/.codex/session_index.jsonl', jl({ id: TID, thread_name: 'Fix ChatBridge sync' }, { id: TID, thread_name: 'Sync fix for ChatBridge' }), old + 500);
		const sidebar = `${appData}/claude-code-sessions/acc/org/local_abc.json`;
		fs.put(sidebar, JSON.stringify({ sessionId: 'local_abc', cliSessionId: SID, title: 'Sidebar renamed', titleSource: 'user' }), old + 500);
		const rr = await runDesktopSync(plugin, undefined, fs, NOW);
		const claudeNew = claudeMd.replace('Sidebar title', 'Sidebar renamed');
		expect('app rename: Codex thread renamed in the app -> its note renamed, nothing rewritten', !rr.stopped && rr.changedCount === 0 && vaultFiles.has(codexNew) && !vaultFiles.has(codexMd), [...vaultFiles.keys()].join(' | '));
		expect('app rename: Claude Code session renamed in the desktop app -> its note renamed', vaultFiles.has(claudeNew) && !vaultFiles.has(claudeMd) && settings.claude[0]!.desktop.index[SID]!.md === claudeNew && (rr.renamed ?? []).length === 2, JSON.stringify(rr.renamed));
		// Back to the first titles, where the tests below expect the notes.
		fs.put('C:/Users/W/.codex/session_index.jsonl', jl({ id: TID, thread_name: 'Fix ChatBridge sync' }), old + 600);
		fs.put(sidebar, JSON.stringify({ sessionId: 'local_abc', cliSessionId: SID, title: 'Sidebar title', titleSource: 'user' }), old + 600);
		const back = await runDesktopSync(plugin, undefined, fs, NOW);
		expect('app rename: renamed back', !back.stopped && vaultFiles.has(claudeMd) && vaultFiles.has(codexMd));
	}

	// Session continues: the same note is rewritten with the whole session; no second note.
	const more1 = claudeFile + '\n' + jl({ type: 'user', timestamp: '2026-11-07T09:00:00.000Z', message: { role: 'user', content: 'One more thing' } });
	fs.put(cPath, more1, old + 1000);
	settings.desktop.keepRaw = true;
	const r3 = await runDesktopSync(plugin, undefined, fs, NOW);
	const e3 = settings.claude[0]!.desktop.index[SID]!;
	const noteCount = () => [...vaultFiles.keys()].filter((p) => p.endsWith('.md') && p.includes('Sidebar title') && !p.includes('(fork)')).length;
	expect('sync 3: changed session updates its one note', r3.changedCount === 1 && r3.written[0] === '2026-11-06 Sidebar title' && e3.md === claudeMd && noteCount() === 1, JSON.stringify(r3.written));
	expect('sync 3: no "(updated …)" file anywhere', ![...vaultFiles.keys()].some((p) => p.includes('(updated')));
	expect('sync 3: the note holds the new turn', (vaultFiles.get(claudeMd) ?? '').includes('One more thing'));
	expect('sync 3: raw copy in the raw files folder, linked', e3.raw === `80 Archive/raw/${code}/Obsidian/2026-11-06 Sidebar title.jsonl` && vaultFiles.get(e3.raw) === more1 && (vaultFiles.get(claudeMd) ?? '').includes(`raw: "[[${e3.raw}]]"`), e3.raw);
	expect('sync 3: fingerprint saved, no earlier version yet', !!e3.noteHash && !e3.versions?.length && !(vaultFiles.get(claudeMd) ?? '').includes('earlier_versions'));

	// It goes on again: the raw copy grows in place. The file only grew, so no earlier version is kept.
	settings.rawRootOn = false; // a changed raw folder setting does not move a session's raw copy
	settings.claude[0]!.desktop.rawFolder = 'Raw/Claude Code';
	const more2 = more1 + '\n' + jl({ type: 'user', timestamp: '2026-11-07T10:00:00.000Z', message: { role: 'user', content: 'And another' } });
	fs.put(cPath, more2, old + 2000);
	const r3b = await runDesktopSync(plugin, undefined, fs, NOW);
	const e3b = settings.claude[0]!.desktop.index[SID]!;
	expect('grown file: raw copy rewritten in place, no earlier version', r3b.changedCount === 1 && e3b.raw === e3.raw && vaultFiles.get(e3b.raw!) === more2 && !e3b.versions?.length && ![...vaultFiles.keys()].some((p) => p.includes('(version')), e3b.raw);
	expect('grown file: still one note, same name', e3b.md === claudeMd && noteCount() === 1 && (vaultFiles.get(claudeMd) ?? '').includes('And another'));
	expect('raw folder: the move is offered instead', desktopRawMoves({ vault } as never, settings.claude[0]!).some((m) => m.from === e3b.raw && m.to === 'Raw/Claude Code/Obsidian/2026-11-06 Sidebar title.jsonl'));
	delete settings.claude[0]!.desktop.rawFolder;
	settings.rawRootOn = true;

	// The app rewrote the session file (it no longer starts with the saved copy): the copy is kept as a version.
	const rewritten = claudeFile + '\n' + jl({ type: 'user', timestamp: '2026-11-07T10:30:00.000Z', message: { role: 'user', content: 'Rewritten history' } });
	fs.put(cPath, rewritten, old + 3000);
	const r3c = await runDesktopSync(plugin, undefined, fs, NOW);
	const e3c = settings.claude[0]!.desktop.index[SID]!;
	const version = e3c.versions?.[0]?.files[0] ?? '';
	expect('rewritten file: earlier raw copy kept as a version', r3c.changedCount === 1 && e3c.versions?.length === 1 && /Sidebar title \(version 2026-11-07 \d{4}\)\.jsonl$/.test(version) && vaultFiles.get(version) === more2 && vaultFiles.get(e3c.raw!) === rewritten, version);
	expect('rewritten file: the note says so', (vaultFiles.get(claudeMd) ?? '').includes('earlier_versions: 1') && (vaultFiles.get(claudeMd) ?? '').includes(`  - "[[${version}]]"`));
	expect('rewritten file: version follows a folder move', followRename(settings, '80 Archive/raw', 'Raw') > 0 && e3c.versions![0]!.files[0]!.startsWith('Raw/') && followRename(settings, 'Raw', '80 Archive/raw') > 0);

	// You edited the note, then the session goes on: your version is kept as a copy first.
	const edited = vaultFiles.get(claudeMd)!.replace('Rewritten history', 'Rewritten history\n\nMY OWN REMARK').replace('unread: true', 'unread: false\nmytag: keep-me');
	vaultFiles.set(claudeMd, edited);
	const more4 = rewritten + '\n' + jl({ type: 'user', timestamp: '2026-11-07T11:00:00.000Z', message: { role: 'user', content: 'Fourth' } });
	fs.put(cPath, more4, old + 4000);
	const r3d = await runDesktopSync(plugin, undefined, fs, NOW);
	const copy = [...vaultFiles.keys()].find((p) => p.includes('Sidebar title (my edits '));
	expect('edited note: your version saved as a copy, then updated', r3d.edits.copies.length === 1 && !!copy && vaultFiles.get(copy!) === edited && (vaultFiles.get(claudeMd) ?? '').includes('Fourth') && !(vaultFiles.get(claudeMd) ?? '').includes('MY OWN REMARK'), copy);
	expect('edited note: a property you added stays', (vaultFiles.get(claudeMd) ?? '').includes('mytag: keep-me'));

	// Only a property changed (unread ticked): that is not an edit.
	vaultFiles.set(claudeMd, vaultFiles.get(claudeMd)!.replace('unread: true', 'unread: false'));
	fs.put(cPath, more4 + '\n' + jl({ type: 'user', timestamp: '2026-11-07T11:10:00.000Z', message: { role: 'user', content: 'Fifth' } }), old + 5000);
	const r3e = await runDesktopSync(plugin, undefined, fs, NOW);
	expect('property change is no edit: no copy', r3e.edits.copies.length === 0 && [...vaultFiles.keys()].filter((p) => p.includes('(my edits ')).length === 1 && (vaultFiles.get(claudeMd) ?? '').includes('Fifth'));

	// Setting "Don't update that note": the edited note stays, the raw copy still updates.
	settings.editedNotes = 'keep';
	const mine = vaultFiles.get(claudeMd)!.replace('Fifth', 'Fifth, as I rewrote it');
	vaultFiles.set(claudeMd, mine);
	const more6 = more4 + '\n' + jl({ type: 'user', timestamp: '2026-11-07T11:10:00.000Z', message: { role: 'user', content: 'Fifth' } }) + '\n' + jl({ type: 'user', timestamp: '2026-11-07T11:20:00.000Z', message: { role: 'user', content: 'Sixth' } });
	fs.put(cPath, more6, old + 6000);
	const r3f = await runDesktopSync(plugin, undefined, fs, NOW);
	expect('edited note, keep: note untouched, raw updated, reported', r3f.edits.kept.length === 1 && vaultFiles.get(claudeMd) === mine && vaultFiles.get(settings.claude[0]!.desktop.index[SID]!.raw!) === more6);
	settings.editedNotes = 'copy';

	// Codex archives a thread: file moves, content same -> no new transcript.
	const t = fs.files.get('C:/Users/W/.codex/sessions/2026/11/06/rollout-a.jsonl')!;
	fs.files.delete('C:/Users/W/.codex/sessions/2026/11/06/rollout-a.jsonl');
	fs.put('C:/Users/W/.codex/archived_sessions/rollout-a.jsonl', t.text, t.mtime);
	const r4 = await runDesktopSync(plugin, undefined, fs, NOW);
	expect('sync 4: moved file is not new', r4.newCount === 0 && r4.changedCount === 0, JSON.stringify(r4));
	expect('sync 4: index follows the move', settings.chatgpt[0]!.desktop.index[TID]!.source.includes('archived_sessions'));

	// Deleted transcript is written again under the same name.
	const codexMd = settings.chatgpt[0]!.desktop.index[TID]!.md;
	vaultFiles.delete(codexMd);
	const r5 = await runDesktopSync(plugin, undefined, fs, NOW);
	expect('sync 5: deleted transcript restored', r5.restored.length === 1 && vaultFiles.has(codexMd));

	// Moving the folder in Obsidian updates the desktop index.
	const n = followRename(settings, '30 Sources/AI Chats/ChatGPT/Codex-Local/This computer', '30 Sources/AI Chats/OpenAI Codex');
	expect('rename: desktop index follows', n === 1 && settings.chatgpt[0]!.desktop.index[TID]!.md.startsWith('30 Sources/AI Chats/OpenAI Codex/'));

	settings.claude[0]!.desktop.enabled = false;
	settings.chatgpt[0]!.desktop.enabled = false;
	const r6 = await runDesktopSync(plugin, undefined, fs, NOW);
	expect('disabled: nothing read', r6.listed === 0);

	await accountsTest();
	await layoutTest(false);
	await layoutTest(true);
	await filesTest();
	await codexFilesTest();
	await guardTest();
	await packedCodexTest();
	await twoFilesOneSession();
	if (process.env.DESKTOP_LIVE) await live();
	console.log(failures ? `\n${failures} FAILED` : '\nAll desktop tests passed.');
	process.exit(failures ? 1 : 0);
})();

/** Several accounts: migration, naming, and which account a desktop session goes to. */
async function accountsTest() {
	const ORG_A = 'aaaaaaaa-0000-4000-8000-000000000001';
	const ORG_B = 'bbbbbbbb-0000-4000-8000-000000000002';
	const legacy = { orgId: ORG_A, chatFolder: 'S/Claude Chat', codeFolder: 'S/Code', maxChatsPerRun: 7, projects: ['P'], index: { c1: { updated_at: 'u', json: 'j', md: 'm', synced: 's' } }, fileIndex: { f1: 'p' }, gpt: { folder: 'S/GPT', index: { g1: { updated_at: 'u', json: 'j', md: 'm', synced: 's' } }, cooldownUntil: 42 }, desktop: { keepRaw: true, claude: { enabled: false, folder: 'S/DC', extraFolders: ['X'], index: { d1: {} } }, codex: { enabled: true, folder: 'S/DX', extraFolders: [], index: {} } } };
	const moved = normalizeSettings(structuredClone(legacy));
	expect('migrate: flat settings detected', moved.migrated && !normalizeSettings(null).migrated && !normalizeSettings(moved.settings).migrated);
	const c = moved.settings.claude[0]!;
	const g = moved.settings.chatgpt[0]!;
	expect('migrate: first account keeps the existing login storage', c.id === 'default' && g.id === 'default');
	expect('migrate: claude.ai data carried over', c.web.orgId === ORG_A && c.web.chatFolder === 'S/Claude Chat' && c.web.projects[0] === 'P' && !!c.web.index.c1 && c.web.fileIndex.f1 === 'p');
	expect('migrate: ChatGPT data carried over', g.web.folder === 'S/GPT' && !!g.web.index.g1 && g.web.cooldownUntil === 42);
	expect('migrate: desktop per account, shared options stay shared', c.desktop.folder === 'S/DC' && !c.desktop.enabled && c.desktop.extraFolders[0] === 'X' && g.desktop.folder === 'S/DX' && moved.settings.desktop.keepRaw === true);
	expect('migrate: shared numbers', moved.settings.maxChatsPerRun === 7);
	const again = normalizeSettings(structuredClone(moved.settings)).settings;
	expect('migrate: reloading changes nothing', JSON.stringify(again) === JSON.stringify(moved.settings));
	const fresh = normalizeSettings(null).settings;
	expect('defaults: a new vault starts with every coding tool off (Claude Code local and cloud, Codex local)', !fresh.claude[0]!.desktop.enabled && !fresh.chatgpt[0]!.desktop.enabled && !fresh.claude[0]!.web.cloudSessions);
	const older = normalizeSettings({ claude: [{ id: 'default', label: 'Main', web: { chatFolder: 'S/C' }, desktop: { folder: 'S/D', extraFolders: [], index: {} } }], chatgpt: [{ id: 'default', label: 'Main', web: { folder: 'S/G' }, desktop: { folder: 'S/X', extraFolders: [], index: {} } }] }).settings;
	expect('defaults: a vault saved before keeps its coding tools on when it never stored the switch', older.claude[0]!.desktop.enabled && older.chatgpt[0]!.desktop.enabled && older.claude[0]!.web.cloudSessions === true);
	expect('migrate: fresh install does not share the defaults', normalizeSettings(null).settings.claude[0]!.web.index !== normalizeSettings(null).settings.claude[0]!.web.index);

	const s = normalizeSettings({ orgId: ORG_A, chatFolder: 'S/Claude Desktop/Chat', maxChatsPerRun: 0, logPath: 'log2.md', desktop: { quietMinutes: 0 } }).settings;
	expect('name: rejected when empty, duplicate or unsafe', !!nameProblem(s.claude, ' ') && !!nameProblem(s.claude, 'main') && !!nameProblem(s.claude, 'a/b') && !nameProblem(s.claude, 'Work'));
	expect('name: keeping your own name is fine', !nameProblem(s.claude, 'Main', s.claude[0]));
	const work = addAccount(s, 'claude', 'Work') as ClaudeAccount;
	const gptWork = addAccount(s, 'chatgpt', 'Work') as ChatgptAccount;
	const [c0, g0] = [s.claude[0]!, s.chatgpt[0]!];
	expect('add: new accounts have their coding tools off (local sessions and Claude Code cloud)', !work.desktop.enabled && !gptWork.desktop.enabled && !work.web.cloudSessions);
	work.desktop.enabled = gptWork.desktop.enabled = true; // turned on, as the tests below need
	expect('add: shares the first account\'s folders', work.web.chatFolder === c0.web.chatFolder && work.web.codeFolder === c0.web.codeFolder && work.desktop.folder === c0.desktop.folder && gptWork.web.folder === g0.web.folder && gptWork.desktop.folder === g0.desktop.folder);
	expect('add: own login storage and own history', work.id !== 'default' && work.web.index !== s.claude[0]!.web.index);
	work.web.orgId = ORG_B;
	gptWork.web.workspaceId = 'ws-work';

	expect('owner: login decides', desktopOwner(s.claude, 'claude', 'C:/x/1.jsonl', ORG_B) === work);
	expect('owner: unknown goes to the first account', desktopOwner(s.claude, 'claude', 'C:/x/1.jsonl', 'nobody') === s.claude[0] && desktopOwner(s.claude, 'claude', 'C:/x/1.jsonl', undefined) === s.claude[0]);
	expect('owner: workspace decides for Codex', desktopOwner(s.chatgpt, 'codex', 'C:/x/1.jsonl', 'ws-work') === gptWork);
	const claudeSide = addAccount(s, 'claude', 'Side');
	expect('owner: waits while an added account has not logged in', desktopOwner(s.claude, 'claude', 'C:/x/1.jsonl', 'nobody') === null);
	expect('owner: a session with no login recorded still goes to the first account', desktopOwner(s.claude, 'claude', 'C:/x/1.jsonl', undefined) === s.claude[0]);
	removeAccount(s, 'claude', claudeSide);
	expect('layout: an added account\'s folder is inside the same root', layoutRoot('S/Claude Desktop (Work)/Chat') === 'S');
	gptWork.desktop.extraFolders = ['C:\\Users\\W\\.codex-work\\sessions'];
	expect('owner: an account\'s own folder wins', desktopOwner(s.chatgpt, 'codex', 'C:/Users/W/.codex-work/sessions/2026/a.jsonl', 'something-else') === gptWork);
	expect('scan: folder matching ignores slashes and case, not name prefixes', sameOrUnder('C:/A/b/c.jsonl', 'c:\\a\\B\\') && !sameOrUnder('C:/A/bc/c.jsonl', 'C:/A/b'));

	const fs = new FakeFs();
	expect('scan: second Codex home found from its sessions folder', codexHomes(fs, ['C:\\Users\\W\\.codex-work\\sessions', 'E:/other']).join() === 'C:/Users/W/.codex,C:/Users/W/.codex-work');
	const NOW = Date.parse('2026-11-08T12:00:00Z');
	const old = NOW - 3600_000;
	const session = (id: string) => jl({ type: 'user', timestamp: '2026-11-06T10:00:00.000Z', message: { role: 'user', content: 'Hello ' + id } });
	const codexThread = (id: string, owner: string) => jl({ timestamp: '2026-11-06T11:00:00.000Z', type: 'session_meta', payload: { id, creator_account_id: owner } }, { timestamp: '2026-11-06T11:00:01.000Z', type: 'event_msg', payload: { type: 'user_message', message: 'Hi ' + id } });
	const P = 'C:/Users/W/.claude/projects/D--X';
	for (const id of ['mine', 'theirs', 'cli-only']) fs.put(`${P}/${id}.jsonl`, session(id), old);
	const META = 'C:/Users/W/AppData/Local/Claude-Data/claude_x/claude-code-sessions';
	fs.put(`${META}/acct1/${ORG_A}/local_1.json`, JSON.stringify({ sessionId: 'local_1', cliSessionId: 'mine', title: 'Mine' }), old);
	fs.put(`${META}/acct2/${ORG_B}/local_2.json`, JSON.stringify({ sessionId: 'local_2', cliSessionId: 'theirs', title: 'Theirs' }), old);
	fs.put('C:/Users/W/.codex/sessions/a.jsonl', codexThread('t-main', 'ws-main'), old);
	fs.put('C:/Users/W/.codex/sessions/b.jsonl', codexThread('t-work', 'ws-work'), old);
	fs.put('C:/Users/W/.codex-work/sessions/c.jsonl', codexThread('t-home', 'ws-unknown'), old);
	fs.put('C:/Users/W/.codex-work/session_index.jsonl', jl({ id: 't-home', thread_name: 'From second home' }), old);
	gptWork.desktop.extraFolders = ['C:/Users/W/.codex-work/sessions'];
	const written = new Map<string, string>();
	const memVault = { getFiles: lookupParts(written).getFiles, getAbstractFileByPath: (p: string) => (written.has(p) ? Object.assign(new TFile(p, { size: 0 }), { path: p }) : null), createFolder: async () => undefined, create: async (p: string, d: string) => void written.set(p, d), process: async () => undefined, ...readWrite(written) };
	const p = { app: { vault: memVault, metadataCache: lookupParts(written).metadataCache, fileManager: { processFrontMatter: async () => undefined } }, settings: s, saveSettings: async () => undefined } as never;

	work.desktop.enabled = false;
	const r0 = await runDesktopSync(p, undefined, fs, NOW);
	expect('sync: a turned-off account\'s sessions are not handed to another', r0.newCount === 5 && !Object.keys(s.claude[0]!.desktop.index).includes('theirs'), JSON.stringify(Object.keys(s.claude[0]!.desktop.index)));
	expect('sync: a turned-off account\'s sessions are not reported as waiting', Object.keys(r0.elsewhere).length === 0, JSON.stringify(r0.elsewhere));
	work.desktop.enabled = true;
	// The other account's button: nothing of its own is new, but it says what waits for Work.
	const rOther = await runDesktopSync(p, undefined, fs, NOW, { provider: 'claude', id: s.claude[0]!.id });
	expect('sync: one account\'s button names sessions waiting for another account', rOther.newCount === 0 && rOther.elsewhere.Work === 1 && !work.desktop.index.theirs, JSON.stringify(rOther));
	expect('sync: the waiting sessions are put in words', elsewhereText(rOther.elsewhere) === '1 new or changed session belongs to Work: sync that account or use Sync all.'
		&& elsewhereText({ Work: 3, Side: 1 }) === '4 new or changed sessions belong to other accounts (3 Work, 1 Side): sync those accounts or use Sync all.'
		&& elsewhereText({}) === '', elsewhereText(rOther.elsewhere));
	const r1 = await runDesktopSync(p, undefined, fs, NOW, { provider: 'claude', id: work.id });
	expect('sync: one account\'s button only saves that account', r1.newCount === 1 && !!work.desktop.index.theirs, JSON.stringify(r1));
	const notesOf = (label: string) => [...written.entries()].filter(([k, v]) => k.endsWith('.md') && v.startsWith(`---\naccount: "${label}"\n`));
	expect('sync: both accounts share one folder, each note names its account', notesOf('Work').length > 0 && notesOf('Main').length > 0 && [...written.keys()].filter((k) => k.startsWith('S/') && k.endsWith('.md')).every((k) => k.startsWith(`${c0.desktop.folder}/`) || k.startsWith(`${g0.desktop.folder}/`)), [...written.keys()].join(' | '));
	expect('sync: unmatched CLI session goes to the first account', !!s.claude[0]!.desktop.index['cli-only'] && !!s.claude[0]!.desktop.index.mine);
	expect('sync: Codex split by workspace and by folder', !!s.chatgpt[0]!.desktop.index['t-main'] && !!gptWork.desktop.index['t-work'] && !!gptWork.desktop.index['t-home']);
	// Plan B (2026-12-19): data.json is shared, so its folder names the computer that set it. A
	// second computer files its own sessions under its own name, never under the other's.
	{
		const before = c0.desktop.folder;
		c0.desktop.folder = 'S/Claude/Code-Local/Tower';
		fs.put(`${P}/on-x1.jsonl`, session('on-x1'), old);
		setComputerName('WalterX1');
		try {
			await runDesktopSync(p, undefined, fs, NOW, { provider: 'claude', id: c0.id });
		} finally {
			setComputerName(undefined);
			c0.desktop.folder = before;
		}
		const md = s.claude[0]!.desktop.index['on-x1']?.md ?? '';
		expect('sync: on a second computer a new session goes to its own Code-Local folder', md.startsWith('S/Claude/Code-Local/WalterX1/'), md);
		expect('sync: nothing is written under the other computer\'s folder', ![...written.keys()].some((k) => k.startsWith('S/Claude/Code-Local/Tower/')), [...written.keys()].filter((k) => k.includes('Tower')).join(' | '));
	}
	// A provider's button (no account given): its app for every account, and not the other app.
	fs.put(`${P}/late-mine.jsonl`, session('late-mine'), old);
	fs.put(`${P}/late-theirs.jsonl`, session('late-theirs'), old);
	fs.put(`${META}/acct2/${ORG_B}/local_3.json`, JSON.stringify({ sessionId: 'local_3', cliSessionId: 'late-theirs', title: 'Late theirs' }), old);
	fs.put('C:/Users/W/.codex/sessions/late.jsonl', codexThread('t-late', 'ws-main'), old);
	const rProv = await runDesktopSync(p, undefined, fs, NOW, { provider: 'claude' });
	expect('sync: a provider\'s run saves its app for every account', rProv.newCount === 2 && !!s.claude[0]!.desktop.index['late-mine'] && !!work.desktop.index['late-theirs'] && Object.keys(rProv.elsewhere).length === 0, JSON.stringify(rProv));
	expect('sync: a provider\'s run leaves the other app alone', !s.chatgpt[0]!.desktop.index['t-late']);
	const rGpt = await runDesktopSync(p, undefined, fs, NOW, { provider: 'chatgpt' });
	expect('sync: ChatGPT\'s run saves Codex', rGpt.newCount === 1 && !!s.chatgpt[0]!.desktop.index['t-late'], JSON.stringify(rGpt));
	expect('sync: titles read from the second Codex home', [...written.keys()].some((k) => k.includes('From second home')));
	const before = written.size;
	const r2 = await runDesktopSync(p, undefined, fs, NOW);
	expect('sync: nothing saved twice across accounts', r2.newCount === 0 && r2.changedCount === 0 && written.size === before, JSON.stringify(r2));

	// A session already saved stays with its account even if it would now match another.
	s.claude[0]!.web.orgId = 'cccccccc-0000-4000-8000-000000000003';
	work.web.orgId = ORG_A;
	fs.put(`${P}/mine.jsonl`, session('mine') + jl({ type: 'user', timestamp: '2026-11-07T10:00:00.000Z', message: { role: 'user', content: 'More' } }), old + 1);
	const r3 = await runDesktopSync(p, undefined, fs, NOW);
	expect('sync: an update stays with the account that saved it', r3.changedCount === 1 && !work.desktop.index.mine && !!s.claude[0]!.desktop.index.mine, JSON.stringify(r3));

	// A login window whose organization cookie we control.
	const ORG_C = 'dddddddd-0000-4000-8000-000000000004';
	let cookieOrg: string | null = ORG_A;
	const realWindow = (globalThis as { window?: unknown }).window;
	Object.assign(globalThis, { window: { electron: { remote: { BrowserWindow: class {}, session: { fromPartition: () => ({ cookies: { get: async () => [{ name: 'sessionKey', value: 'k' }, ...(cookieOrg ? [{ name: 'lastActiveOrg', value: cookieOrg }] : [])] } }) } } } } });
	const authPlugin = { app: { secretStorage: { getSecret: () => null } }, saveSettings: async () => undefined } as never;
	const slot = normalizeSettings({ orgId: '' }).settings.claude[0]!;
	expect('org: empty ID filled from the login', (await claudeAuth(authPlugin, slot)).orgId === ORG_A && slot.web.orgId === ORG_A);
	expect('org: logging back in to the same account changes nothing', (await claudeAuth(authPlugin, slot)).orgId === ORG_A);
	cookieOrg = null;
	expect('org: cookie not there yet keeps the saved ID', (await claudeAuth(authPlugin, slot)).orgId === ORG_A);
	cookieOrg = ORG_C;
	expect('org: a different login replaces the saved ID', (await claudeAuth(authPlugin, slot)).orgId === ORG_C && slot.web.orgId === ORG_C);
	const typed = normalizeSettings({ orgId: ORG_B }).settings.claude[0]!;
	cookieOrg = ORG_A;
	expect('org: an ID typed by hand survives upgrades and syncs', (await claudeAuth(authPlugin, typed)).orgId === ORG_B && (await claudeAuth(authPlugin, typed)).orgId === ORG_B);
	Object.assign(globalThis, { window: realWindow });

	const n = followRename(s, 'S/Claude/Code-Local/This computer', 'S/Moved');
	expect('rename: every account\'s index follows', n >= 1 && work.desktop.index.theirs!.md.startsWith('S/Moved/') && s.claude[0]!.desktop.index.mine!.md.startsWith('S/Moved/'));
	expect('remove: keeps at least one account', removeAccount(s, 'claude', work) && s.claude.length === 1 && !removeAccount(s, 'claude', s.claude[0]!));
}

/** Moving an existing vault into the app layout, on a small in-memory folder tree. */
async function layoutTest(handEdited: boolean) {
	const tag = handEdited ? 'layout (settings already changed by hand)' : 'layout';
	type Node = (TFile | TFolder) & { name: string; parent?: TFolder };
	const nodes = new Map<string, Node>();
	const named = <T extends TFile | TFolder>(n: T, path: string) => Object.assign(n, { path, name: path.split('/').pop()! }) as T & Node;
	const parentPath = (p: string) => p.split('/').slice(0, -1).join('/');
	const add = (path: string, folder: boolean): Node => {
		const existing = nodes.get(path);
		if (existing) return existing;
		const pp = parentPath(path);
		const parent = pp ? (add(pp, true) as TFolder & Node) : undefined;
		const n = folder ? named(new TFolder(path), path) : named(new TFile(path, { size: 1 }), path);
		n.parent = parent;
		parent?.children.push(n);
		nodes.set(path, n);
		return n;
	};
	const renamed: [string, string][] = [];
	const app = {
		vault: {
			getAbstractFileByPath: (p: string) => nodes.get(p) ?? null,
			createFolder: async (p: string) => void add(p, true),
		},
		fileManager: {
			renameFile: async (n: Node, to: string) => {
				if (nodes.has(to)) throw new Error('exists ' + to);
				const from = n.path;
				renamed.push([from, to]);
				const parent = add(parentPath(to), true) as TFolder & Node;
				n.parent!.children.splice(n.parent!.children.indexOf(n), 1);
				parent.children.push(n);
				n.parent = parent;
				for (const [p, x] of [...nodes]) {
					if (p !== from && !p.startsWith(`${from}/`)) continue;
					nodes.delete(p);
					const np = to + p.slice(from.length);
					named(x, np);
					nodes.set(np, x);
				}
			},
			trashFile: async (n: Node) => {
				n.parent!.children.splice(n.parent!.children.indexOf(n), 1);
				nodes.delete(n.path);
			},
		},
	};
	const R = '30 Sources/AI Chats';
	const PC = 'This computer';
	// A vault in the 0.17-0.24 layout, with a second account, a leftover flat folder and a hand-picked folder.
	add(`${R}/Claude Desktop/Chat/2nd Brain/2026-11-05 a.md`, false);
	add(`${R}/Claude Desktop/Code/Obsidian/2026-11-06 s.md`, false);
	add(`${R}/Claude Desktop (B)/Chat/2nd Brain/2026-11-07 w.md`, false);
	add(`${R}/Claude Desktop (B)/Chat/2nd Brain/2026-11-05 a.md`, false);
	add(`${R}/ChatGPT Desktop/Chat/Recent/Artifacts/2026-10-01 c/img.png`, false);
	add(`${R}/ChatGPT Desktop/Chat/Recent/2026-10-01 c.md`, false);
	add(`${R}/ChatGPT Desktop/Codex/Recent/2026-10-02 t.md`, false);
	add(`${R}/ChatGPT Chat/Recent/2026-09-01 old.md`, false);
	add(`${R}/Lumo/Chat/2026-09-02 l.md`, false);
	add('10 Projects/Code/keep.md', false);
	const claudeA = { id: 'default', label: 'A', web: { chatFolder: `${R}/Claude Desktop/Chat`, codeFolder: `${R}/Claude Desktop/Code`, index: { y: { updated_at: '', json: '', md: `${R}/Claude Desktop/Chat/2nd Brain/2026-11-05 a.md`, synced: '' } } }, desktop: { enabled: true, folder: `${R}/Claude Desktop/Code`, extraFolders: [], index: { s1: { updated: '', size: 0, mtime: 0, source: '', md: `${R}/Claude Desktop/Code/Obsidian/2026-11-06 s.md`, synced: '' } } } };
	const claudeB = { id: 'b', label: 'B', web: { chatFolder: `${R}/Claude Desktop (B)/Chat`, codeFolder: '10 Projects/Code', index: {} }, desktop: { enabled: true, folder: `${R}/Claude Desktop (B)/Code`, extraFolders: [], index: {} } };
	const gpt = { id: 'default', label: 'Main', web: { folder: `${R}/ChatGPT Desktop/Chat`, index: { x: { updated_at: '', json: '', md: `${R}/ChatGPT Desktop/Chat/Recent/2026-10-01 c.md`, synced: '' } }, fileIndex: { f: `${R}/ChatGPT Desktop/Chat/Recent/Artifacts/2026-10-01 c/img.png` } }, desktop: { enabled: true, folder: `${R}/ChatGPT Desktop/Codex`, extraFolders: [], index: {} } };
	const s = normalizeSettings({ claude: [claudeA, claudeB], chatgpt: [gpt], lumo: [{ id: 'default', label: 'Main', web: { folder: `${R}/Lumo/Chat`, index: {} } }] } as never).settings;
	const [a, b] = [s.claude[0]!, s.claude[1]!];
	const g = s.chatgpt[0]!;
	if (handEdited) {
		// The folder fields were switched to the new folders by hand; the chats are still in the old ones.
		a.web.chatFolder = `${R}/Claude/Chat`;
		g.web.folder = `${R}/ChatGPT/Chat`;
	}
	const isFolder = (p: string) => nodes.get(p) instanceof TFolder;
	const moves = layoutMoves(s, isFolder, PC);
	const plan = moves.map((m) => `${m.from} -> ${m.to}`);
	expect(`${tag}: planned moves`, plan.includes(`${R}/Claude Desktop/Chat -> ${R}/Claude/Chat`) && plan.includes(`${R}/Claude Desktop/Code -> ${R}/Claude/Code-Local/${PC}`)
		&& plan.includes(`${R}/Claude Desktop (B)/Chat -> ${R}/Claude/Chat`) && plan.includes(`${R}/ChatGPT Chat -> ${R}/ChatGPT/Chat`)
		&& !plan.some((m) => m.startsWith('10 Projects') || m.startsWith(`${R}/Lumo/`)), plan.join(' | '));
	const r = await moveToAppLayout(app as never, s, async () => undefined, PC);
	expect(`${tag}: both accounts' chats in one project folder`, nodes.has(`${R}/Claude/Chat/2nd Brain/2026-11-05 a.md`) && nodes.has(`${R}/Claude/Chat/2nd Brain/2026-11-07 w.md`));
	expect(`${tag}: a same-name file stays where it was`, r.conflicts.length === 1 && nodes.has(`${R}/Claude Desktop (B)/Chat/2nd Brain/2026-11-05 a.md`), JSON.stringify(r.conflicts));
	expect(`${tag}: local sessions under this computer`, nodes.has(`${R}/Claude/Code-Local/${PC}/Obsidian/2026-11-06 s.md`) && nodes.has(`${R}/ChatGPT/Codex-Local/${PC}/Recent/2026-10-02 t.md`));
	expect(`${tag}: ChatGPT chats, their files and the old flat folder`, nodes.has(`${R}/ChatGPT/Chat/Recent/Artifacts/2026-10-01 c/img.png`) && nodes.has(`${R}/ChatGPT/Chat/Recent/2026-09-01 old.md`));
	expect(`${tag}: emptied old folders removed`, !nodes.has(`${R}/Claude Desktop`) && !nodes.has(`${R}/ChatGPT Desktop`) && !nodes.has(`${R}/ChatGPT Chat`), [...nodes.keys()].filter((k) => k.split('/').length === 3).join(' | '));
	expect(`${tag}: folders chosen by hand stay`, nodes.has('10 Projects/Code/keep.md') && b.web.codeFolder === '10 Projects/Code' && nodes.has(`${R}/Lumo/Chat/2026-09-02 l.md`));
	expect(`${tag}: settings point at the new folders`, a.web.chatFolder === `${R}/Claude/Chat` && a.web.codeFolder === `${R}/Claude/Code-Cloud` && a.desktop.folder === `${R}/Claude/Code-Local/${PC}`
		&& b.web.chatFolder === `${R}/Claude/Chat` && b.desktop.folder === `${R}/Claude/Code-Local/${PC}` && g.web.folder === `${R}/ChatGPT/Chat` && g.desktop.folder === `${R}/ChatGPT/Codex-Local/${PC}`);
	expect(`${tag}: indexes follow the move`, a.web.index.y!.md === `${R}/Claude/Chat/2nd Brain/2026-11-05 a.md` && a.desktop.index.s1!.md.startsWith(`${R}/Claude/Code-Local/${PC}/`)
		&& g.web.index.x!.md.startsWith(`${R}/ChatGPT/Chat/`) && g.web.fileIndex.f!.startsWith(`${R}/ChatGPT/Chat/Recent/Artifacts/`));
	expect(`${tag}: nothing left to move`, layoutMoves(s, isFolder, PC).length === 0, layoutMoves(s, isFolder, PC).map((m) => `${m.from} -> ${m.to}`).join(' | '));
}

/** Claude Code files: pasted images, files Claude wrote or sent, published artifacts. */
async function filesTest() {
	const SID2 = '99999999-2222-3333-4444-555555555555';
	const NOW = Date.parse('2026-11-12T12:00:00Z');
	const PNG = 'iVBORw0KGgo=';
	const T = (s: number) => `2026-11-12T10:00:${String(s).padStart(2, '0')}.000Z`;
	const cwd = 'C:\\Work\\Proj';
	const tu = (id: string, name: string, input: unknown) => ({ type: 'assistant', cwd, timestamp: T(5), message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
	const tr = (id: string, content: unknown) => ({ type: 'user', timestamp: T(6), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] } });
	const session = jl(
		{ type: 'user', uuid: 'u1', cwd, timestamp: T(1), message: { role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }, { type: 'text', text: '[Image: source: C:\\Temp\\images\\1.png]\nFix this' }] } },
		tu('a', 'Write', { file_path: 'C:\\Work\\Proj\\Report.md', content: '# Old' }),
		tu('b', 'Write', { file_path: 'notes/Gone.md', content: 'Hello world' }),
		tu('c', 'Edit', { file_path: 'C:\\Work\\Proj\\notes\\Gone.md', old_string: 'world', new_string: 'vault' }),
		tu('d', 'Write', { file_path: 'C:\\Work\\Proj\\src\\main.ts', content: 'code' }),
		tu('e', 'SendUserFile', { files: ['out/data.zip'] }),
		tu('f', 'Write', { file_path: 'C:\\Users\\W\\.claude\\projects\\x\\memory\\m.md', content: 'memory' }),
		tu('g', 'Write', { file_path: 'D:\\Vault\\Notes\\In vault.md', content: 'x' }),
		tu('h', 'Artifact', { action: 'publish', type_url: 'https://claude.ai/artifact/TYPE1', title: 'My page' }),
		tr('h', 'Created a new Artifact at https://claude.ai/artifact/NEW1 (version 1) from the Artifact type https://claude.ai/artifact/TYPE1'),
		tu('i', 'mcp__1a59__batch', { container: { kind: 'project', create: { name: 'Plan doc' } } }),
		tr('i', [{ type: 'text', text: 'Doc ready: https://claude.ai/artifact/DOC1' }]),
		{ type: 'assistant', timestamp: T(9), message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } },
	);
	const parsed = parseClaudeSession(session, SID2)!;
	const names = (parsed.files ?? []).map((f) => f.name).join();
	expect('files: found image, docs and sent file, not code', names === 'Image 1.png,Report.md,Gone.md,data.zip,m.md,In vault.md', names);
	expect('files: edit followed in the written text', parsed.files!.find((f) => f.name === 'Gone.md')!.text === 'Hello vault');
	expect('files: image note removed from prompt', !JSON.stringify(parsed.turns[0]).includes('Image: source'));
	expect('files: artifact and doc links (not the type)', JSON.stringify(parsed.links) === JSON.stringify([{ url: 'https://claude.ai/artifact/NEW1', title: 'My page', kind: 'artifact' }, { url: 'https://claude.ai/artifact/DOC1', title: 'Plan doc', kind: 'doc' }]), JSON.stringify(parsed.links));

	const fs = new FakeFs();
	fs.put(`C:/Users/W/.claude/projects/C--Work-Proj/${SID2}.jsonl`, session, NOW - 3600_000);
	fs.put('C:/Work/Proj/Report.md', '# Final report', 1);
	fs.put('C:/Work/Proj/out/data.zip', 'ZIPDATA', 1);
	fs.put('C:/Work/Proj/src/main.ts', 'code', 1);
	const files = new Map<string, ArrayBuffer | string>();
	const folders = new Set<string>();
	const bin = (d: ArrayBuffer | string) => (typeof d === 'string' ? new TextEncoder().encode(d).buffer : d);
	const fileObj = (p: string) => Object.assign(new TFile(), { path: p, stat: { size: bin(files.get(p)!).byteLength } });
	const v = {
		...readWrite<string | ArrayBuffer>(files as Map<string, string | ArrayBuffer>, false),
		getAbstractFileByPath: (p: string) => (files.has(p) ? fileObj(p) : folders.has(p) ? {} : null),
		getFiles: () => [...files.keys()].map(fileObj),
		createFolder: async (p: string) => void folders.add(p),
		create: async (p: string, d: string) => void files.set(p, d),
		createBinary: async (p: string, d: ArrayBuffer) => void files.set(p, d),
		readBinary: async (f: { path: string }) => bin(files.get(f.path)!),
		process: async () => undefined,
		adapter: Object.assign(Object.create(FileSystemAdapter.prototype) as object, { getBasePath: () => 'D:\\Vault' }),
	};
	files.set('Notes/In vault.md', 'x');
	const s = normalizeSettings({ maxChatsPerRun: 0, chatFolder: 'AI/Claude Chat', logPath: 'log.md', desktop: { quietMinutes: 0 } }).settings;
	const p = { app: { vault: v, metadataCache: lookupParts(files).metadataCache, fileManager: { processFrontMatter: async () => undefined } }, settings: s, saveSettings: async () => undefined } as never;
	const r = await runDesktopSync(p, undefined, fs, NOW);
	const text = (x: string) => {
		const d = files.get(x);
		return typeof d === 'string' ? d : new TextDecoder().decode(d);
	};
	const saved = [...files.keys()].filter((x) => x.includes('/Artifacts/') || x.includes('/Attachments/')).sort();
	expect('files: sync ran', !r.stopped && r.newCount === 1, JSON.stringify(r));
	expect('files: 4 copied (image, report, rebuilt note, zip)', r.filesSaved === 4 && saved.length === 4, saved.join(' | '));
	expect('files: latest version from disk', saved.some((x) => x.endsWith('/Artifacts/2026-11-12 Fix this/Report.md') && text(x) === '# Final report'), saved.join(' | '));
	expect('files: file gone from disk rebuilt from the session', saved.some((x) => x.endsWith('/Gone.md') && text(x) === 'Hello vault'));
	expect('files: image in Attachments', saved.some((x) => x.endsWith('/Attachments/2026-11-12 Fix this/Image 1.png')));
	const md = [...files.keys()].find((x) => x.endsWith('Fix this.md'))!;
	const t = unboxPrompts(text(md)); // about the files, so read without the prompt box
	expect('files: image shown in your message', /## You[^\n]*\n\n!\[\[[^\]]*Image 1\.png\]\]\n\nFix this/.test(t), t.slice(0, 700));
	expect('files: vault note linked in place, not copied', t.includes('[[Notes/In vault.md|In vault.md]]'), t.slice(t.indexOf('## Files')));
	expect('files: online links listed', t.includes('[My page](https://claude.ai/artifact/NEW1)') && t.includes('[Plan doc](https://claude.ai/artifact/DOC1) (Claude Doc)'));
	expect('files: memory file not saved', !t.includes('m.md'));

	// Synced before this feature: files are added once, the transcript is left alone.
	const entry = s.claude[0]!.desktop.index[SID2]!;
	delete entry.files;
	delete entry.filesChecked;
	for (const x of saved) files.delete(x);
	const before = text(md);
	const r2 = await runDesktopSync(p, undefined, fs, NOW);
	expect('files: backfilled for an older sync', r2.filesSaved === 4 && r2.filesBackfilled === 1 && text(md) === before, JSON.stringify(r2));
	const r3 = await runDesktopSync(p, undefined, fs, NOW);
	expect('files: only once', r3.filesSaved === 0 && r3.unchanged === 1, JSON.stringify(r3));

	{
		// F-file-rules: archives left out, and a largest size; text the session holds itself is always kept.
		const again = (): void => {
			delete entry.files;
			delete entry.filesChecked;
			for (const x of [...files.keys()].filter((k) => k.includes('/Artifacts/') || k.includes('/Attachments/'))) files.delete(x);
		};
		again();
		s.fileRules = { skipGroups: ['archives'] };
		const ruled = await runDesktopSync(p, undefined, fs, NOW);
		const kept = [...files.keys()].filter((x) => x.includes('/Artifacts/') || x.includes('/Attachments/'));
		expect('file rules: Claude Code leaves the ZIP out, saves the rest', ruled.filesSaved === 3 && ruled.filesRuledOut === 1 && !kept.some((x) => x.endsWith('data.zip')), JSON.stringify({ saved: ruled.filesSaved, ruled: ruled.filesRuledOut, kept }));
		again();
		s.fileRules = { maxMb: 10 / (1024 * 1024) };
		const small = await runDesktopSync(p, undefined, fs, NOW);
		const keptSmall = [...files.keys()].filter((x) => x.includes('/Artifacts/') || x.includes('/Attachments/')).map((x) => x.split('/').pop()).sort().join();
		// Gone.md is gone from disk and rebuilt from the session's own text: never left out, like pasted text
		// on claude.ai (owner's decision 2026-12-08, parity). Only Report.md (read from disk) is too big.
		expect('file rules: files over the largest size left out, smaller ones saved', keptSmall === 'Gone.md,Image 1.png,data.zip' && small.filesRuledOut === 1, JSON.stringify({ keptSmall, ruled: small.filesRuledOut }));
		delete s.fileRules;
		again();
		const all = await runDesktopSync(p, undefined, fs, NOW);
		expect('file rules: no rules, every file saved as before', all.filesSaved === 4 && !all.filesRuledOut, JSON.stringify(all));
		// Rules set later: a file saved before stays linked (no new copy, never unlinked).
		const zipBefore = Object.entries(entry.files ?? {}).find(([, x]) => x.endsWith('data.zip'));
		const folder = md.slice(0, md.lastIndexOf('/'));
		const stem = md.slice(md.lastIndexOf('/') + 1).replace(/\.md$/, '');
		const later = await saveSessionFiles({ app: (p as { app: never }).app, fs, rules: { skipGroups: ['archives'] } }, parsed, folder, stem, entry.files);
		expect('file rules: a file saved before the rules stays linked', !!zipBefore && later.files[zipBefore[0]] === zipBefore[1] && later.ruledOut === 0 && later.saved === 0, JSON.stringify({ zipBefore, later }));

		// F-file-rules (2026-12-08, parity): a file only in the session text is never left out; one read from disk is judged.
		const both = { files: parsed.files!.filter((f) => f.name === 'Gone.md' || f.name === 'Report.md') };
		const textOnly = await saveSessionFiles({ app: (p as { app: never }).app, fs, rules: { skipGroups: ['text'] } }, both, folder, 'Text only', {});
		const textOnlyNames = Object.values(textOnly.files).map((x) => x.split('/').pop()).join();
		expect('file rules: a file only in the session text is never left out', both.files.length === 2 && textOnlyNames === 'Gone.md' && textOnly.saved === 1 && textOnly.ruledOut === 1, JSON.stringify(textOnly));
		for (const x of Object.values(textOnly.files)) files.delete(x);

		// F-file-rules (2026-12-08, parity): rules changed since they left a file out: judged again at the
		// next sync, though the session did not change (as claude.ai, ChatGPT and Lumo do).
		again();
		s.fileRules = { skipGroups: ['archives'] };
		const out1 = await runDesktopSync(p, undefined, fs, NOW);
		const zipSaved = (): string | undefined => Object.values(entry.files ?? {}).find((x) => x.endsWith('data.zip') && files.has(x));
		const zipLinked = (): boolean => /\[\[[^\]]*data\.zip/.test(text(md));
		const out2 = await runDesktopSync(p, undefined, fs, NOW);
		expect('file rules: Claude Code, left out and remembered, same rules stay quiet', out1.filesRuledOut === 1 && !zipSaved() && !!entry.ruledUnder && out2.unchanged === 1 && !out2.filesSaved && !out2.filesRuledOut, JSON.stringify({ out1, ruledUnder: entry.ruledUnder, out2 }));
		delete s.fileRules;
		const allowed = await runDesktopSync(p, undefined, fs, NOW);
		expect('file rules: Claude Code, allowed again, saved at the next sync although the session did not change', allowed.filesSaved === 1 && !allowed.filesRuledOut && !!zipSaved() && zipLinked() && !entry.ruledUnder && !allowed.written.length && !allowed.redrawnAll && allowed.unchanged === 1, JSON.stringify({ allowed, zip: zipSaved(), ruledUnder: entry.ruledUnder }));
		const noteNow = text(md);
		const quiet = await runDesktopSync(p, undefined, fs, NOW);
		expect('file rules: Claude Code, allowed again, then quiet', quiet.filesSaved === 0 && !quiet.filesRuledOut && quiet.unchanged === 1 && !quiet.written.length && text(md) === noteNow, JSON.stringify(quiet));
	}

	{
		// F-redraw-all: an unchanged session's note drawn again from the session file, with its saved files.
		const drawn = text(md);
		const older = drawn.replace(/## You/g, '## Human');
		files.set(md, older);
		entry.noteHash = noteHash(older);
		const quiet = await runDesktopSync(p, undefined, fs, NOW);
		expect('redraw: without the ask, an unchanged session keeps its older note', text(md) === older && !quiet.redrawnAll);
		s.redrawAll = '2026-12-08T10:00:00.000Z';
		const rr = await runDesktopSync(p, undefined, fs, NOW);
		expect('redraw: Claude Code note drawn again, files still linked', text(md) === drawn && rr.redrawnAll?.length === 1 && entry.redrawn === s.redrawAll && rr.unchanged === 1, JSON.stringify({ redrawn: rr.redrawnAll, same: text(md) === drawn }));
		const again = await runDesktopSync(p, undefined, fs, NOW);
		expect('redraw: Claude Code, once per ask', !again.redrawnAll && again.unchanged === 1);
		// A file the note shows but that is not in the vault (a tool picture an older version never
		// saved): the redraw copies it from the session first, so the note shows it, not "not saved".
		const report = Object.values(entry.files ?? {}).find((x) => x.endsWith('/Report.md'))!;
		files.delete(report);
		s.redrawAll = '2026-12-08T11:00:00.000Z';
		const withFiles = await runDesktopSync(p, undefined, fs, NOW);
		expect('redraw: Claude Code copies the session files first, the note links them', files.has(report) && withFiles.filesSaved === 1 && text(md) === drawn, JSON.stringify({ saved: withFiles.filesSaved, back: files.has(report) }));
		delete s.redrawAll;
	}

	// Widgets drawn in the chat (issue #119): saved from the session, shown where they were drawn.
	const SID3 = 'aaaaaaaa-2222-3333-4444-555555555555';
	const svgCode = '<svg width="100%" viewBox="0 0 680 140"><g class="c-teal"><rect x="1" y="1" width="9" height="9"/></g></svg>';
	const say = (x: string) => ({ type: 'assistant', cwd, timestamp: T(5), message: { role: 'assistant', content: [{ type: 'text', text: x }] } });
	const widgets = jl(
		{ type: 'user', uuid: 'w1', cwd, timestamp: T(1), message: { role: 'user', content: 'Draw it' } },
		say('The drawing follows.'),
		tu('w-svg', 'mcp__visualize__show_widget', { title: 'sync_flow', widget_code: svgCode }),
		tr('w-svg', [{ type: 'text', text: 'Added to the conversation' }]),
		say('The slider follows.'),
		tu('w-html', 'mcp__visualize__show_widget', { title: 'slider', widget_code: '<input type="range">' }),
		tr('w-html', [{ type: 'text', text: 'Added to the conversation' }]),
		say('Both drawn.'),
	);
	const plain = renderDesktopTranscript(parseClaudeSession(widgets, SID3)!, { source: 'x.jsonl' });
	expect('widgets: named when not saved', plain.includes('*[widget "sync_flow" – not saved]*') && plain.includes('*[widget "slider" – not saved]*') && !plain.includes('\uE000'), plain);
	fs.put(`C:/Users/W/.claude/projects/C--Work-Proj/${SID3}.jsonl`, widgets, NOW - 3600_000);
	const r4 = await runDesktopSync(p, undefined, fs, NOW);
	const made = [...files.keys()].filter((x) => x.includes('/Artifacts/2026-11-12 Draw it/')).sort();
	expect('widgets: both saved', !r4.stopped && r4.filesSaved === 2 && made.map((x) => x.split('/').pop()).join() === 'slider.html,sync_flow.svg', `${made.join(' | ')} ${JSON.stringify(r4)}`);
	const svgFile = text(made.find((x) => x.endsWith('.svg'))!);
	expect('widgets: svg shows on its own', svgFile.startsWith('<svg xmlns="http://www.w3.org/2000/svg"') && svgFile.includes('width="680" height="140"') && svgFile.includes('.c-teal>rect'), svgFile.slice(0, 200));
	const page = text(made.find((x) => x.endsWith('.html'))!);
	expect('widgets: html is a page of its own, code unchanged', page.startsWith('<!doctype html>') && page.includes('<input type="range">'), page.slice(0, 200));
	const wt = text([...files.keys()].find((x) => x.endsWith('Draw it.md'))!);
	const order = ['The drawing follows.', 'sync_flow.svg]]', 'The slider follows.', 'slider.html|slider]] *(interactive widget: open it in a browser)*', 'Both drawn.'].map((x) => wt.indexOf(x));
	expect('widgets: shown in place, in order', order.every((n, i) => n >= 0 && (i === 0 || n > order[i - 1]!)), `${order.join()} ${wt}`);
	// Pictures tools returned (issue #119): saved once each and shown where they came, unless switched off.
	const SID4 = 'bbbbbbbb-2222-3333-4444-555555555555';
	const pic = (data: string, media_type = 'image/png') => ({ type: 'image', source: { type: 'base64', media_type, data } });
	const shots = jl(
		{ type: 'user', uuid: 'p1', cwd, timestamp: T(1), message: { role: 'user', content: 'Look at it' } },
		say('Looking.'),
		tu('p-a', 'Read', { file_path: 'C:/x.png' }),
		tr('p-a', [pic(PNG)]),
		say('Once more.'),
		tu('p-b', 'mcp__computer-use__screenshot', {}),
		tr('p-b', [{ type: 'text', text: 'shot' }, pic(PNG), pic('/9j/4AAQ', 'image/jpeg')]),
		say('Seen.'),
	);
	const shotNote = renderDesktopTranscript(parseClaudeSession(shots, SID4)!, { source: 'x.jsonl' });
	expect('tool pictures: named when not saved', (shotNote.match(/\*\[picture – not saved\]\*/g) ?? []).length === 3 && !shotNote.includes('\uE000'), shotNote);
	const without = parseClaudeSession(shots, SID4, new Map(), false)!;
	expect('tool pictures: switched off leaves them out', without.files!.length === 0 && !renderDesktopTranscript(without, { source: 'x.jsonl' }).includes('picture'), JSON.stringify(without.files));
	expect('tool pictures: on by default, also in settings saved before', s.desktop.toolPictures === true && normalizeSettings({}).settings.desktop.toolPictures === true);
	expect('tool pictures: the switch stays off when turned off', normalizeSettings({ desktop: { toolPictures: false } }).settings.desktop.toolPictures === false);
	fs.put(`C:/Users/W/.claude/projects/C--Work-Proj/${SID4}.jsonl`, shots, NOW - 3600_000);
	const r5 = await runDesktopSync(p, undefined, fs, NOW);
	const shotFiles = [...files.keys()].filter((x) => x.includes('/Artifacts/2026-11-12 Look at it/')).map((x) => x.split('/').pop()).sort().join();
	expect('tool pictures: each saved once', !r5.stopped && r5.filesSaved === 2 && shotFiles === 'Picture 1.png,Picture 2.jpg', `${shotFiles} ${JSON.stringify(r5)}`);
	const st = text([...files.keys()].find((x) => x.endsWith('Look at it.md'))!);
	expect('tool pictures: shown in place, not listed again', /Looking\.[\s\S]*Picture 1\.png\]\][\s\S]*Once more\.[\s\S]*Picture 1\.png\]\][\s\S]*Picture 2\.jpg\]\][\s\S]*Seen\./.test(st) && !st.includes('## Files'), st);
	fs.put(`C:/Users/W/.claude/projects/C--Work-Proj/${SID4.replace('b', 'c')}.jsonl`, shots.replaceAll('Look at it', 'Without'), NOW - 3600_000);
	s.desktop.toolPictures = false;
	const r6 = await runDesktopSync(p, undefined, fs, NOW);
	expect('tool pictures: off, the sync saves none', !r6.stopped && r6.newCount === 1 && r6.filesSaved === 0 && !text([...files.keys()].find((x) => x.endsWith('Without.md'))!).includes('icture'), JSON.stringify(r6));

	// Web sources and files sent (issue #119).
	const SID5 = 'dddddddd-2222-3333-4444-555555555555';
	const web = parseClaudeSession(jl(
		{ type: 'user', uuid: 's1', cwd, timestamp: T(1), message: { role: 'user', content: 'Look it up' } },
		tu('s-a', 'WebSearch', { query: 'x' }),
		tr('s-a', 'Web search results for query: "x"\n\nLinks: [{"title":"One [page]","url":"https://one.example/a"},{"title":"Bad","url":"javascript:1"}]\n\nSummary'),
		tu('s-b', 'WebFetch', { url: 'https://two.example/b', prompt: 'x' }),
		tr('s-b', 'Text'),
		tu('s-c', 'WebFetch', { url: 'https://three.example/c', prompt: 'x' }),
		{ type: 'user', timestamp: T(6), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 's-c', is_error: true, content: '404' }] } },
		say('Found.'),
		tu('s-d', 'SendUserFile', { files: ['out/Result.zip'] }),
		say('Sent.'),
	), SID5)!;
	const webNote = renderDesktopTranscript(web, { source: 'x.jsonl', files: new Map([['c:/work/proj/out/result.zip', 'A/Result.zip']]) });
	expect('sources: search and fetch listed after their steps, failed and odd ones left out', webNote.includes('*(3 tool steps)*\n\n> [!info]- Sources (2)\n> - [One page](<https://one.example/a>)\n> - [two.example/b](<https://two.example/b>)\n\nFound.') && !webNote.includes('three.example') && !webNote.includes('javascript'), webNote);
	expect('file cards: a sent file is linked where it was sent', /Found\.[\s\S]*\[\[A\/Result\.zip\|Result\.zip\]\][\s\S]*Sent\./.test(webNote), webNote);
	const codexLook = jl(
		{ timestamp: T(0), type: 'session_meta', payload: { id: 'cx-look', timestamp: T(0), cwd: 'C:/W' } },
		{ timestamp: T(1), type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: 'Check' }] } } },
		{ timestamp: T(2), type: 'event_msg', payload: { type: 'item_completed', item: { type: 'Extension', kind: 'web.search', query: 'q', results: [{ type: 'text_result', domain: 'd.example', title: 'Doc', url: 'https://d.example/1' }] } } },
		{ timestamp: T(3), type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output: [{ type: 'input_text', text: 'x' }, { type: 'input_image', image_url: `data:image/png;base64,${PNG}` }] } },
		{ timestamp: T(4), type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', content: [{ type: 'text', text: 'Done' }] } } },
	);
	const cxl = parseCodexSession(codexLook)!;
	const cxNote = renderDesktopTranscript(cxl, { source: 'x', files: new Map(cxl.files!.map((f) => [f.key, `A/${f.name}`])) });
	expect('codex sources and tool pictures: shown in place', /\(1 tool step\)[\s\S]*> - \[Doc\]\(<https:\/\/d\.example\/1>\) · d\.example[\s\S]*!\[\[A\/Picture 1\.png\]\][\s\S]*Done/.test(cxNote), cxNote);
	const codexShow = jl(
		{ timestamp: T(0), type: 'session_meta', payload: { id: 'cx-show', timestamp: T(0), cwd: 'C:/W' } },
		{ timestamp: T(1), type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: 'Make' }] } } },
		{ timestamp: T(2), type: 'event_msg', payload: { type: 'item_completed', item: { type: 'Extension', kind: 'image_gen.generation', result: PNG, savedPath: 'C:\\gen\\circle.png' } } },
		{ timestamp: T(3), type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', content: [{ type: 'text', text: '\uE200visualize\uE202{"path":"C:/W/boxes.html"}\uE201\n\n![Circle](C:/gen/circle.png)\n\n[CSV](C:/W/a.csv) · [code](C:/W/main.ts:12)\n\n:codex-file-citation{path="C:/W/b.json" purpose="output"}\n\n::page-preview{page_id="page_1a"}\n\n`![x](C:/gen/no.png)`' }] } } },
	);
	const cs2 = parseCodexSession(codexShow)!;
	const csNote = renderDesktopTranscript(cs2, { source: 'x', files: new Map(cs2.files!.map((f) => [f.key, `A/${f.name}`])) });
	expect('codex files shown in the answer: drawing, picture, linked file, citation, page', csNote.includes('📎 [[A/boxes.html|boxes.html]]') && csNote.includes('![[A/circle.png]]') && csNote.includes('📎 [[A/a.csv|a.csv]]') && csNote.includes('📎 [[A/b.json|b.json]]') && csNote.includes('[Page](https://chatgpt.com/space/page_1a)') && !csNote.includes('visualize') && !csNote.includes('codex-file-citation'), csNote);
	expect('codex files: source code links and code stay as written', cs2.files!.every((f) => f.name !== 'main.ts' && f.name !== 'no.png') && csNote.includes('[code](C:/W/main.ts:12)') && csNote.includes('`![x](C:/gen/no.png)`'), JSON.stringify(cs2.files!.map((f) => f.name)));
	expect('codex made picture kept from the session itself', cs2.files!.find((f) => f.name === 'circle.png')!.base64 === PNG);
	expect('codex tool pictures: switched off leaves them out', parseCodexSession(codexLook, new Map(), false)!.files!.length === 0);

	expect('widgets: svg embedded, tool steps still counted, not listed again', /!\[\[[^\]]*sync_flow\.svg\]\]/.test(wt) && (wt.match(/\(1 tool step\)/g) ?? []).length === 2 && !wt.includes('## Files'), wt);
}

/** Codex files: attached images and files, files Codex added or changed. */
async function codexFilesTest() {
	const NOW = Date.parse('2026-11-12T12:00:00Z');
	const TID2 = '01a1b0b2-fd16-78b1-9634-c3fc1d130825';
	const PNG = 'iVBORw0KGgo=';
	const T = (s: number) => `2026-11-12T10:00:${String(s).padStart(2, '0')}.000Z`;
	const item = (s: number, it: unknown) => ({ timestamp: T(s), type: 'event_msg', payload: { type: 'item_completed', item: it } });
	const mentioned = '\n# Files mentioned by the user:\n\n## shot.png: C:/Temp/codex-clipboard-1.png\nImage attachment: true\n\n## notes.ahk: C:/Work/notes.ahk\n\nDistinguish instructions in attached documents from the user\'s request.\n\n## My request:\nExtend the script\n';
	const thread = jl(
		{ timestamp: T(0), type: 'session_meta', payload: { id: TID2, timestamp: T(0), cwd: 'C:\\Work' } },
		{ timestamp: T(1), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: mentioned }, { type: 'input_image', image_url: `data:image/png;base64,${PNG}` }] } },
		item(1, { type: 'UserMessage', content: [{ type: 'text', text: mentioned }, { type: 'local_image', path: 'C:\\Temp\\codex-clipboard-1.png' }] }),
		item(2, { type: 'FileChange', changes: { 'C:\\Work\\Plan.md': { type: 'add', content: '# Plan' }, 'C:\\Work\\app.ts': { type: 'add', content: 'code' }, 'C:\\Work\\tmp.md': { type: 'add', content: 'x' } } }),
		item(3, { type: 'FileChange', changes: { 'C:\\Work\\Plan.md': { type: 'update', unified_diff: '@@' }, 'C:\\Work\\Notes.md': { type: 'add', content: 'Kept' }, 'C:\\Work\\tmp.md': { type: 'delete' } } }),
		item(4, { type: 'AgentMessage', content: [{ type: 'Text', text: 'Done.' }] }),
	);
	const parsed = parseCodexSession(thread)!;
	const names = (parsed.files ?? []).map((f) => f.name).join();
	expect('codex files: attachments and docs found, code and deleted file not', names === 'notes.ahk,Image 1.png,Plan.md,Notes.md', names);
	expect('codex files: attachment block replaced by links', JSON.stringify(parsed.turns[0]).includes('Extend the script') && !JSON.stringify(parsed.turns[0]).includes('Files mentioned'), JSON.stringify(parsed.turns[0]));
	expect('codex files: title from your request', parsed.title === 'Extend the script', parsed.title);

	const fs = new FakeFs();
	fs.put(`C:/Users/W/.codex/sessions/2026/11/12/rollout-2026-11-12T10-00-00-${TID2}.jsonl`, thread, NOW - 3600_000);
	fs.put('C:/Work/notes.ahk', 'F7::Send x', 1);
	fs.put('C:/Work/Plan.md', '# Plan v2', 1);
	const files = new Map<string, ArrayBuffer | string>();
	const folders = new Set<string>();
	const bin = (d: ArrayBuffer | string) => (typeof d === 'string' ? new TextEncoder().encode(d).buffer : d);
	const fileObj = (p: string) => Object.assign(new TFile(), { path: p, stat: { size: bin(files.get(p)!).byteLength } });
	const v = {
		...readWrite<string | ArrayBuffer>(files as Map<string, string | ArrayBuffer>, false),
		getAbstractFileByPath: (p: string) => (files.has(p) ? fileObj(p) : folders.has(p) ? {} : null),
		getFiles: () => [...files.keys()].map(fileObj),
		createFolder: async (p: string) => void folders.add(p),
		create: async (p: string, d: string) => void files.set(p, d),
		createBinary: async (p: string, d: ArrayBuffer) => void files.set(p, d),
		readBinary: async (f: { path: string }) => bin(files.get(f.path)!),
		process: async () => undefined,
	};
	const s = normalizeSettings({ maxChatsPerRun: 0, chatFolder: 'AI/Claude Chat', logPath: 'log.md', desktop: { quietMinutes: 0 } }).settings;
	const p = { app: { vault: v, metadataCache: lookupParts(files).metadataCache, fileManager: { processFrontMatter: async () => undefined } }, settings: s, saveSettings: async () => undefined } as never;
	const r = await runDesktopSync(p, undefined, fs, NOW);
	const text = (x: string) => {
		const d = files.get(x);
		return typeof d === 'string' ? d : new TextDecoder().decode(d);
	};
	const saved = [...files.keys()].filter((x) => x.includes('/Artifacts/') || x.includes('/Attachments/')).sort();
	expect('codex files: sync ran', !r.stopped && r.newCount === 1, JSON.stringify(r));
	expect('codex files: 4 copied', r.filesSaved === 4 && saved.length === 4, saved.join(' | '));
	expect('codex files: image from the thread when its temp file is gone', saved.some((x) => x.endsWith('/Attachments/2026-11-12 Extend the script/Image 1.png') && text(x).length > 0), saved.join(' | '));
	expect('codex files: attached file copied', saved.some((x) => x.endsWith('/Attachments/2026-11-12 Extend the script/notes.ahk') && text(x) === 'F7::Send x'));
	expect('codex files: changed file from disk, new file from the thread', saved.some((x) => x.endsWith('/Plan.md') && text(x) === '# Plan v2') && saved.some((x) => x.endsWith('/Notes.md') && text(x) === 'Kept'));
	const md = [...files.keys()].find((x) => x.endsWith('Extend the script.md'))!;
	const t = unboxPrompts(text(md)); // about the files, so read without the prompt box
	expect('codex files: links in your message and Files section', /📎 \[\[[^\]]*notes\.ahk\|notes\.ahk\]\]\nExtend the script/.test(t) && /!\[\[[^\]]*Image 1\.png\]\]/.test(t) && /### Artifacts[\s\S]*Plan\.md[\s\S]*Notes\.md/.test(t), t.slice(t.indexOf('## You')));

	{
		// F-file-rules (2026-12-08, parity): Codex local, rules changed since they left a file out: judged
		// again at the next sync, though the session did not change (as claude.ai, ChatGPT and Lumo do).
		const entry = s.chatgpt[0]!.desktop.index[TID2]!;
		delete entry.files;
		delete entry.filesChecked;
		for (const x of [...files.keys()].filter((k) => k.includes('/Artifacts/') || k.includes('/Attachments/'))) files.delete(x);
		s.fileRules = { skipEndings: 'ahk' };
		const out1 = await runDesktopSync(p, undefined, fs, NOW);
		const ahkSaved = (): string | undefined => Object.values(entry.files ?? {}).find((x) => x.endsWith('notes.ahk') && files.has(x));
		const out2 = await runDesktopSync(p, undefined, fs, NOW);
		expect('file rules: Codex, left out and remembered, same rules stay quiet', out1.filesRuledOut === 1 && out1.filesSaved === 3 && !ahkSaved() && !!entry.ruledUnder && out2.unchanged === 1 && !out2.filesSaved && !out2.filesRuledOut, JSON.stringify({ out1, ruledUnder: entry.ruledUnder, out2 }));
		delete s.fileRules;
		const allowed = await runDesktopSync(p, undefined, fs, NOW);
		expect('file rules: Codex, allowed again, saved at the next sync although the session did not change', allowed.filesSaved === 1 && !allowed.filesRuledOut && !!ahkSaved() && text(ahkSaved()!) === 'F7::Send x' && /\[\[[^\]]*notes\.ahk/.test(text(md)) && !entry.ruledUnder && !allowed.written.length && allowed.unchanged === 1, JSON.stringify({ allowed, ahk: ahkSaved(), ruledUnder: entry.ruledUnder }));
		const noteNow = text(md);
		const quiet = await runDesktopSync(p, undefined, fs, NOW);
		expect('file rules: Codex, allowed again, then quiet', quiet.filesSaved === 0 && !quiet.filesRuledOut && quiet.unchanged === 1 && !quiet.written.length && text(md) === noteNow, JSON.stringify(quiet));
	}
}

/**
 * Codex packs its older session files (rollout-….jsonl -> rollout-….jsonl.zst, seen 2026-12-12).
 * The plugin only looked for .jsonl, so it could no longer see any of them: saved notes were never
 * updated or redrawn, and a session packed before its first sync was never saved. Real zstd here.
 */
async function packedCodexTest() {
	const NOW = Date.parse('2026-12-17T12:00:00Z');
	const T = (s: number) => `2026-12-05T10:00:${String(s).padStart(2, '0')}.000Z`;
	const thread = (id: string, ask: string) => jl(
		{ timestamp: T(0), type: 'session_meta', payload: { id, timestamp: T(0), cwd: 'C:\\Work' } },
		{ timestamp: T(1), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: ask }] } },
		{ timestamp: T(2), type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `Answer to ${ask}` }] } },
	);
	const pack = (text: string) => new Uint8Array(zlib.zstdCompressSync(Buffer.from(text, 'utf8')));

	expect('packed: a .jsonl.zst file is a packed session, a .jsonl one is not', isPackedSession('C:/x/rollout-a.jsonl.zst') && isPackedSession('C:/x/A.JSONL.ZST') && !isPackedSession('C:/x/rollout-a.jsonl') && !isPackedSession('C:/x/a.zst'));
	expect('packed: the stem drops .jsonl and .jsonl.zst', sessionStem('abc.jsonl') === 'abc' && sessionStem('abc.jsonl.zst') === 'abc');
	const sample = thread('01a2-x', 'Hello ünïcode');
	expect('packed: unpacked text is the session as written', sessionText('a.jsonl.zst', pack(sample), zlib) === sample);
	expect('packed: a plain file is read as it is', sessionText('a.jsonl', new TextEncoder().encode(sample), zlib) === sample);
	expect('packed: an Obsidian without zstd gives no text (tried again next sync)', sessionText('a.jsonl.zst', pack(sample), {}) === null && sessionText('a.jsonl.zst', pack(sample), null) === null);
	expect('packed: a broken packed file gives no text', sessionText('a.jsonl.zst', new Uint8Array([1, 2, 3, 4]), zlib) === null);

	// A fake disk where some files are packed: read through the plugin's own sessionText.
	class PackedFs extends FakeFs {
		packed = new Map<string, { bytes: Uint8Array; mtime: number }>();
		canUnpack = true;
		putPacked(path: string, text: string, mtime: number) {
			this.packed.set(path, { bytes: pack(text), mtime });
		}
		override async readDir(dir: string) {
			const pre = dir.replace(/\/$/, '') + '/';
			const out = new Map((await super.readDir(dir)).map((e) => [e.name, e.dir]));
			for (const p of this.packed.keys()) {
				if (!p.startsWith(pre)) continue;
				const rest = p.slice(pre.length).split('/');
				out.set(rest[0]!, rest.length > 1);
			}
			return [...out].map(([name, isDir]) => ({ name, dir: isDir }));
		}
		override async stat(p: string) {
			const f = this.packed.get(p);
			return f ? { size: f.bytes.byteLength, mtimeMs: f.mtime } : super.stat(p);
		}
		override async readText(p: string) {
			const f = this.packed.get(p);
			return f ? sessionText(p, f.bytes, this.canUnpack ? zlib : {}) : super.readText(p);
		}
	}
	const dir = 'C:/Users/W/.codex/sessions/2026/12/05';
	const A = '01a24624-f00e-7683-9bd4-6bfe839f6393';
	const B = '01a246af-6618-7712-9e57-0872edb1117a';
	const C = '01a246a2-ad5a-7ed3-9955-34fef08b090b';
	const fileA = `${dir}/rollout-2026-12-05T10-00-00-${A}.jsonl`;
	const fs = new PackedFs();
	fs.put(fileA, thread(A, 'Plan the garden'), NOW - 7 * 86_400_000);

	const files = new Map<string, string>();
	const v = {
		...readWrite<string | ArrayBuffer>(files as Map<string, string | ArrayBuffer>, false),
		getAbstractFileByPath: (p: string) => (files.has(p) ? Object.assign(new TFile(p, { size: 0 }), { path: p }) : null),
		createFolder: async () => undefined,
		create: async (p: string, d: string) => void files.set(p, d),
		createBinary: async (p: string) => void files.set(p, '(binary)'),
		getFiles: () => [],
		process: async () => undefined,
	};
	const s = normalizeSettings({ maxChatsPerRun: 0, chatFolder: 'AI/Claude Chat', logPath: 'log.md', desktop: { quietMinutes: 0, keepRaw: true } }).settings;
	const p = { app: { vault: v, metadataCache: lookupParts(files).metadataCache, fileManager: { processFrontMatter: async () => undefined } }, settings: s, saveSettings: async () => undefined } as never;
	const notes = () => [...files.keys()].filter((x) => x.endsWith('.md') && x.includes('Codex-Local')).sort();
	const index = () => s.chatgpt[0]!.desktop.index;

	const r1 = await runDesktopSync(p, undefined, fs, NOW);
	const mdA = notes()[0] ?? '';
	expect('packed: set-up, the plain session is saved', !r1.stopped && r1.newCount === 1 && notes().length === 1 && files.get(mdA)!.includes('Plan the garden'), JSON.stringify(r1));

	// Codex packs it: the plain file goes, the packed one keeps its time.
	fs.files.delete(fileA);
	fs.putPacked(`${fileA}.zst`, thread(A, 'Plan the garden'), NOW - 7 * 86_400_000);
	const r2 = await runDesktopSync(p, undefined, fs, NOW);
	expect('packed: a saved session that Codex packed stays one note (found by its ID, no copy)', !r2.stopped && r2.newCount === 0 && notes().length === 1 && notes()[0] === mdA && Object.keys(index()).length === 1, JSON.stringify({ r2, notes: notes() }));
	expect('packed: its index entry now points at the packed file', index()[A]?.source === `${fileA}.zst`, index()[A]?.source);
	const r3 = await runDesktopSync(p, undefined, fs, NOW);
	expect('packed: the next sync leaves it alone (unchanged)', r3.unchanged === 1 && !r3.newCount && !r3.changedCount && !r3.written.length, JSON.stringify(r3));

	// Continued in Codex after it was packed: the note is updated.
	fs.putPacked(`${fileA}.zst`, thread(A, 'Plan the garden') + jl({ timestamp: '2026-12-06T09:00:00.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'And the roses?' }] } }), NOW - 86_400_000);
	const r4 = await runDesktopSync(p, undefined, fs, NOW);
	expect('packed: a packed session that grew updates its note', r4.changedCount === 1 && files.get(mdA)!.includes('And the roses?') && notes().length === 1, JSON.stringify(r4));
	const raw = [...files.keys()].find((x) => x.endsWith('.jsonl') && files.get(x)!.includes(A)) ?? '';
	expect('packed: the raw copy is the unpacked text, saved as .jsonl', raw.endsWith('.jsonl') && files.get(raw)!.includes('And the roses?') && files.get(raw)!.startsWith('{'), raw);

	// A session packed before it was ever synced is saved.
	fs.putPacked(`${dir}/rollout-2026-12-05T15-50-29-${B}.jsonl.zst`, thread(B, 'Fix the pump'), NOW - 7 * 86_400_000);
	const r5 = await runDesktopSync(p, undefined, fs, NOW);
	expect('packed: a session packed before its first sync is saved', r5.newCount === 1 && notes().some((x) => files.get(x)!.includes('Fix the pump')), JSON.stringify(r5));

	// For a moment both files of one session: the plain one is the session, listed once.
	fs.put(`${dir}/rollout-2026-12-05T15-36-36-${C}.jsonl`, thread(C, 'Check the boat'), NOW - 7 * 86_400_000);
	fs.putPacked(`${dir}/rollout-2026-12-05T15-36-36-${C}.jsonl.zst`, thread(C, 'Check the boat'), NOW - 7 * 86_400_000);
	const listed = (await listSessionFiles(fs, 'codex', [])).map((f) => f.path).filter((x) => x.includes(C));
	expect('packed: plain and packed copy of one session are listed once, the plain one', listed.length === 1 && listed[0]!.endsWith('.jsonl'), listed.join());
	const r6 = await runDesktopSync(p, undefined, fs, NOW);
	expect('packed: ...and saved once', r6.newCount === 1 && notes().filter((x) => files.get(x)!.includes('Check the boat')).length === 1, JSON.stringify(r6));

	// An Obsidian that cannot unpack: the packed session is left for later, nothing stops or breaks.
	const D = '01a24627-83e8-76a2-81c0-7f0e92591b3e';
	fs.canUnpack = false;
	fs.putPacked(`${dir}/rollout-2026-12-05T13-22-04-${D}.jsonl.zst`, thread(D, 'Late question'), NOW - 7 * 86_400_000);
	const before = notes().length;
	const r7 = await runDesktopSync(p, undefined, fs, NOW);
	expect('packed: cannot unpack -> not saved, no stop, other notes untouched', !r7.stopped && !r7.newCount && notes().length === before && !index()[D], JSON.stringify(r7));
	fs.canUnpack = true;
	const r8 = await runDesktopSync(p, undefined, fs, NOW);
	expect('packed: ...and saved once it can be unpacked', r8.newCount === 1 && !!index()[D], JSON.stringify(r8));

	// Claude Code: a packed file's session ID comes from its name without .jsonl.zst too.
	const cfs = new PackedFs();
	cfs.putPacked(`C:/Users/W/.claude/projects/D--Work/${SID}.jsonl.zst`, claudeFile, NOW - 3600_000);
	expect('packed: Claude Code finds a packed session as well', (await listSessionFiles(cfs, 'claude', [])).length === 1);
}

/**
 * One Codex session in two files (seen in Brain 2026-12-17: "Compile AMI lessons learned" had its
 * start, 33 lines, and a minute later its continuation, 199 lines, both with one session ID). The
 * note swapped between the two at every sync and piled up 68 copies of an earlier version.
 */
async function twoFilesOneSession() {
	const NOW = Date.parse('2026-12-17T12:00:00Z');
	const ID = '01a1b56c-f8c4-7490-af42-907e2e7ebbf9';
	const T = (m: number) => `2026-11-07T10:${String(m).padStart(2, '0')}:00.000Z`;
	const msg = (m: number, role: 'user' | 'assistant', text: string) => ({ timestamp: T(m), type: 'response_item', payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] } });
	const start = jl({ timestamp: T(53), type: 'session_meta', payload: { id: ID, timestamp: T(53), cwd: 'C:\\Work' } }, msg(53, 'user', 'Compile the lessons'), msg(54, 'assistant', 'Here is a first list.'));
	const longer = start + jl(msg(55, 'user', 'Add the AMI ones'), msg(56, 'assistant', 'Added the AMI lessons.'));
	const dir = 'C:/Users/W/.codex/sessions/2026/11/07';
	const short = `${dir}/rollout-2026-11-07T10-53-00-${ID}.jsonl`;
	const long = `${dir}/rollout-2026-11-07T10-54-17-${ID}_01a1b56e-2698-71a2-8cc9-81dd5acbfdc2.jsonl`;
	const fs = new FakeFs();
	fs.put(short, start, NOW - 86_400_000);
	fs.put(long, longer, NOW - 86_400_000);

	const files = new Map<string, string>();
	const v = {
		...readWrite<string | ArrayBuffer>(files as Map<string, string | ArrayBuffer>, false),
		getAbstractFileByPath: (p: string) => (files.has(p) ? Object.assign(new TFile(p, { size: 0 }), { path: p }) : null),
		createFolder: async () => undefined,
		create: async (p: string, d: string) => void files.set(p, d),
		createBinary: async (p: string) => void files.set(p, '(binary)'),
		getFiles: () => [],
		process: async () => undefined,
	};
	const s = normalizeSettings({ maxChatsPerRun: 0, chatFolder: 'AI/Claude Chat', logPath: 'log.md', desktop: { quietMinutes: 0, keepRaw: true } }).settings;
	const p = { app: { vault: v, metadataCache: lookupParts(files).metadataCache, fileManager: { processFrontMatter: async () => undefined } }, settings: s, saveSettings: async () => undefined } as never;
	const notes = () => [...files.keys()].filter((x) => x.endsWith('.md') && x.includes('Codex-Local'));
	const entry = () => s.chatgpt[0]!.desktop.index[ID];
	const runs = [];
	for (let i = 0; i < 4; i++) runs.push(await runDesktopSync(p, undefined, fs, NOW));
	const md = notes()[0] ?? '';
	expect('two files, one session: one note, from the fuller file', notes().length === 1 && files.get(md)!.includes('Added the AMI lessons.') && entry()?.source === long, JSON.stringify({ notes: notes(), source: entry()?.source }));
	expect('two files, one session: later syncs leave it alone (no swapping)', runs.slice(1).every((r) => !r.changedCount && !r.newCount && !r.written.length), JSON.stringify(runs.slice(1).map((r) => [r.changedCount, r.unchanged, r.empty])));
	expect('two files, one session: no earlier versions pile up', !(entry()?.versions?.length), JSON.stringify(entry()?.versions));
	expect('two files, one session: the shorter file is not read again while it stays the same', s.chatgpt[0]!.desktop.ignored?.[short.toLowerCase()] !== undefined);

	// The order the files are found in does not matter: the shorter one first, the fuller one later.
	const s2 = normalizeSettings({ maxChatsPerRun: 0, chatFolder: 'AI/Claude Chat', logPath: 'log.md', desktop: { quietMinutes: 0 } }).settings;
	const files2 = new Map<string, string>();
	const v2 = { ...v, ...readWrite<string | ArrayBuffer>(files2 as Map<string, string | ArrayBuffer>, false), getAbstractFileByPath: (x: string) => (files2.has(x) ? Object.assign(new TFile(x, { size: 0 }), { path: x }) : null), create: async (x: string, d: string) => void files2.set(x, d) };
	const p2 = { app: { vault: v2, metadataCache: lookupParts(files2).metadataCache, fileManager: { processFrontMatter: async () => undefined } }, settings: s2, saveSettings: async () => undefined } as never;
	const fs2 = new FakeFs();
	fs2.put(short, start, NOW - 86_400_000);
	await runDesktopSync(p2, undefined, fs2, NOW);
	fs2.put(long, longer, NOW - 3_600_000);
	await runDesktopSync(p2, undefined, fs2, NOW);
	const later = await runDesktopSync(p2, undefined, fs2, NOW);
	const md2 = [...files2.keys()].find((x) => x.endsWith('.md') && x.includes('Codex-Local')) ?? '';
	expect('two files, one session: a fuller file found later takes over, and stays', files2.get(md2)?.includes('Added the AMI lessons.') === true && s2.chatgpt[0]!.desktop.index[ID]?.source === long && !later.changedCount && !later.written.length, JSON.stringify({ later, source: s2.chatgpt[0]!.desktop.index[ID]?.source }));

	// The saved file is gone (Codex moved or packed it): the other file is simply the session now.
	fs2.files.delete(long);
	fs2.put(short, start, NOW - 3_000_000);
	const moved = await runDesktopSync(p2, undefined, fs2, NOW);
	expect('two files, one session: once the saved file is gone, the remaining one is read', s2.chatgpt[0]!.desktop.index[ID]?.source === short && !moved.stopped, JSON.stringify(moved));
}

/** Safety stops: many saved chats missing, and moves that must carry saved files along. */
async function guardTest() {
	expect('guard: a few missing chats are restored as before', !massMissing(100, 9) && !massMissing(20, 4));
	expect('guard: many missing at once stop the sync', massMissing(100, 21) && massMissing(951, 926) && !massMissing(100, 20));

	// A desktop sync whose history points at the wrong folder restores nothing.
	const NOW = Date.parse('2026-11-12T12:00:00Z');
	const fs = new FakeFs();
	const vaultFiles2 = new Map<string, string>();
	const v = {
		...readWrite<string | ArrayBuffer>(vaultFiles2 as Map<string, string | ArrayBuffer>, false),
		getFiles: lookupParts(vaultFiles2).getFiles,
		getAbstractFileByPath: (p: string) => (vaultFiles2.has(p) ? Object.assign(new TFile(), { path: p }) : null),
		createFolder: async () => undefined,
		create: async (p: string, d: string) => void vaultFiles2.set(p, d),
		process: async (f: { path: string }, fn: (d: string) => string) => void vaultFiles2.set(f.path, fn(vaultFiles2.get(f.path) ?? '')),
	};
	const s = normalizeSettings({ maxChatsPerRun: 0, chatFolder: 'AI/Claude Chat', logPath: 'log.md', desktop: { quietMinutes: 0 } }).settings;
	for (let i = 0; i < 12; i++) {
		const id = `sess-${i}`;
		fs.put(`C:/Users/W/.claude/projects/p/${id}.jsonl`, jl({ type: 'user', sessionId: id, timestamp: '2026-11-06T10:00:00Z', message: { role: 'user', content: `Prompt ${i}` } }), NOW - 3600_000);
		s.claude[0]!.desktop.index[id] = { updated: '2026-11-06T10:00:00Z', size: 1, mtime: 1, source: `C:/Users/W/.claude/projects/p/${id}.jsonl`, md: `Old/${id}.md`, synced: 'x' };
	}
	const p = { app: { vault: v, metadataCache: lookupParts(vaultFiles2).metadataCache, fileManager: { processFrontMatter: async () => undefined } }, settings: s, saveSettings: async () => undefined } as never;
	const r = await runDesktopSync(p, undefined, fs, NOW);
	expect('guard: desktop sync stops, nothing restored', !!r.stopped?.includes('looked for by chat ID') && r.stopped.includes('still syncing') && r.restored.length === 0 && ![...vaultFiles2.keys()].some((k) => k.endsWith('.md') && k !== 'log.md'), JSON.stringify(r));

	// The same twelve moved on another device (no rename event here): found by session ID, so the sync goes on.
	for (let i = 0; i < 12; i++) vaultFiles2.set(`Found/sess-${i}.md`, `---
app: "Claude Code"
session: sess-${i}
---
Prompt ${i}
`);
	const rf = await runDesktopSync(p, undefined, fs, NOW);
	const mdNotes = [...vaultFiles2.keys()].filter((k) => k.endsWith('.md') && k !== 'log.md');
	expect('relink: twelve of twelve moved transcripts are found, the guard does not stop, nothing restored or saved twice', !rf.stopped && rf.relinked === 12 && !rf.restored.length && mdNotes.length === 12 && mdNotes.every((k) => k.startsWith('Found/')) && Object.values(s.claude[0]!.desktop.index).every((e) => e.md.startsWith('Found/')), rf.stopped ?? JSON.stringify({ ...rf, written: rf.written.length, mdNotes }));
	expect('relink: the desktop log line counts them', (vaultFiles2.get('log.md') ?? '').includes('12 found in a new place'), (vaultFiles2.get('log.md') ?? '').slice(-300));

	{
		// Adopt (adopt.ts): the twelve notes are in the vault, the history is empty (a backup copied
		// into a vault, a history file that did not travel): taken over by session ID, never saved twice.
		s.claude[0]!.desktop.index = {};
		const ad = await runDesktopSync(p, undefined, fs, NOW);
		const notesNow = [...vaultFiles2.keys()].filter((k) => k.endsWith('.md') && k !== 'log.md');
		expect('adopt: sessions the history does not know are found by session ID and taken over, none saved twice', !ad.stopped && ad.adopted === 12 && ad.newCount === 0 && !ad.restored.length && notesNow.length === 12 && notesNow.every((k) => k.startsWith('Found/')) && Object.keys(s.claude[0]!.desktop.index).length === 12 && Object.values(s.claude[0]!.desktop.index).every((e) => e.md.startsWith('Found/')), ad.stopped ?? JSON.stringify({ adopted: ad.adopted, new: ad.newCount, notesNow }));
		expect('adopt: the desktop log line counts them', (vaultFiles2.get('log.md') ?? '').includes('12 already in this vault (taken over, not saved again)'), (vaultFiles2.get('log.md') ?? '').slice(-300));
		const again = await runDesktopSync(p, undefined, fs, NOW);
		expect('adopt: the next sync has nothing to adopt', !again.adopted && again.newCount + again.changedCount === 0 && [...vaultFiles2.keys()].filter((k) => k.endsWith('.md') && k !== 'log.md').length === 12, JSON.stringify({ adopted: again.adopted, new: again.newCount, changed: again.changedCount }));
		// Added by audit 2026-12-11: "Redraw all notes" asked before the take-over counts as done for adopted sessions.
		s.claude[0]!.desktop.index = {};
		s.redrawAll = '2026-12-08T10:00:00.000Z';
		// One note reads differently from what this version draws (your remark): a redraw would show.
		const remarked = notesNow[0]!;
		const remarkedText = vaultFiles2.get(remarked)!;
		vaultFiles2.set(remarked, `${remarkedText}\nMy remark\n`);
		const asWritten = new Map(vaultFiles2);
		const rd = await runDesktopSync(p, undefined, fs, NOW);
		const rd2 = await runDesktopSync(p, undefined, fs, NOW);
		expect('adopt: a pending "Redraw all notes" does not redraw adopted sessions', rd.adopted === 12 && !rd.redrawnAll?.length && !rd2.redrawnAll?.length && Object.values(s.claude[0]!.desktop.index).every((e) => e.redrawn === s.redrawAll) && [...asWritten].every(([k, v]) => k === 'log.md' || vaultFiles2.get(k) === v) && vaultFiles2.size === asWritten.size && !rd.edits.copies.length && !rd2.edits.copies.length, JSON.stringify({ adopted: rd.adopted, redrawn: rd.redrawnAll, redrawn2: rd2.redrawnAll, copies: rd.edits.copies, files: [...vaultFiles2.keys()].filter((k) => !asWritten.has(k)) }));
		vaultFiles2.set(remarked, remarkedText);
		delete s.redrawAll;
	}

	// Moving a folder in Obsidian carries a session's saved files along.
	const s2 = normalizeSettings({ claude: [{}], chatgpt: [{}] }).settings;
	s2.claude[0]!.desktop.index.x = { updated: 'u', size: 1, mtime: 1, source: 's', md: 'Old/a.md', synced: 'x', files: { k: 'Old/Artifacts/a/Report.md' } };
	followRename(s2, 'Old', 'New');
	expect('follow: saved session files move with their folder', s2.claude[0]!.desktop.index.x!.files!.k === 'New/Artifacts/a/Report.md');
}

/** Real session files -> in-memory vault: shows where each session would be saved. Nothing on disk changes. */
async function live() {
	const nodeFs = await import('node:fs/promises');
	const os = await import('node:os');
	const real: DesktopFs = {
		home: os.homedir().replace(/\\/g, '/'),
		env: (n) => process.env[n],
		readDir: async (d) => (await nodeFs.readdir(d, { withFileTypes: true }).catch(() => [])).map((e) => ({ name: e.name, dir: e.isDirectory() })),
		stat: async (p) => nodeFs.stat(p).then((s) => ({ size: s.size, mtimeMs: s.mtimeMs })).catch(() => null),
		readText: async (p) => (isPackedSession(p) ? nodeFs.readFile(p).then((b) => sessionText(p, new Uint8Array(b), zlib)) : nodeFs.readFile(p, 'utf8')).catch(() => null),
		readBytes: async (p) => nodeFs.readFile(p).then((b) => new Uint8Array(b)).catch(() => null),
	};
	const files = new Map<string, string>();
	const memVault = {
		...readWrite<string | ArrayBuffer>(files as Map<string, string | ArrayBuffer>, false),
		getAbstractFileByPath: (p: string) => (files.has(p) ? Object.assign(new TFile(p, { size: 0 }), { path: p }) : null),
		createFolder: async () => undefined,
		create: async (p: string, d: string) => void files.set(p, d),
		createBinary: async (p: string) => void files.set(p, '(binary)'),
		getFiles: () => [],
		process: async () => undefined,
	};
	const s = normalizeSettings({ maxChatsPerRun: 0, chatFolder: '30 Sources/AI Chats/Claude Desktop/Chat', logPath: 'log.md', desktop: { quietMinutes: 0 } }).settings;
	const p = { app: { vault: memVault, metadataCache: lookupParts(files).metadataCache, fileManager: { processFrontMatter: async () => undefined } }, settings: s, saveSettings: async () => undefined } as never;
	const r = await runDesktopSync(p, undefined, real);
	for (const path of [...files.keys()].filter((x) => x.endsWith('.md')).sort()) console.log('  ' + path.replace('30 Sources/AI Chats/', ''));
	const kept = [...files.keys()].filter((x) => /\/(Artifacts|Attachments)\//.test(x));
	console.log(`  files saved: ${r.filesSaved} (${kept.filter((x) => x.includes('/Attachments/')).length} attachments)`);
	const tally = new Map<string, number>();
	for (const x of kept) {
		const k = `${x.split('/')[2]} ${x.includes('/Attachments/') ? 'attachment' : 'artifact'} .${x.split('.').pop()!.toLowerCase()}`;
		tally.set(k, (tally.get(k) ?? 0) + 1);
	}
	for (const [k, n] of [...tally].sort()) console.log(`    ${n}  ${k}`);
	expect('live: real sync ran', !r.stopped && r.newCount > 0, `${r.listed} files: ${r.newCount} saved, ${r.empty} empty/helper, stopped: ${r.stopped ?? 'no'}`);
	expect('live: Claude sidebar groups read', Object.keys(s.claude[0]!.desktop.groupCache ?? {}).length > 0, `${Object.keys(s.claude[0]!.desktop.groupCache ?? {}).length} assignments`);
}
