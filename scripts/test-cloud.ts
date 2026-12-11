// Claude Code cloud sessions test: parser and a full cloud sync on an in-memory vault with a
// fake claude.ai. Synthetic data only, shaped like what claude.ai/v1/code/sessions sent on
// 2026-11-13. Run: npm run test:cloud

import { TFile } from 'obsidian';
import { checkCloudEvents, checkCloudList, cloudFolderName, isCloudSession, parseCloudRaw, parseCloudSession, cloudRaw } from '../src/cloud/claude-cloud';
import { emptyCloudResult, syncClaudeCloud, type CloudSyncContext } from '../src/cloud/sync';
import { normalizeSettings } from '../src/migrate';
import { MassMissingError } from '../src/missing-guard';
import { followRename } from '../src/follow';
import { lookupParts, readWrite } from './fake-vault';
import { renderDesktopTranscript } from '../src/desktop/render';
import { TRAP_TEXT, trapChecks } from './note-text-cases';
import { noteHash } from '../src/versions';

let failures = 0;
function expect(label: string, ok: boolean, detail = '') {
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
	if (!ok) failures++;
}

const CLOUD = 'cse_01Cloud';
const BRIDGE = 'cse_01Bridge';
const RUNNING = 'cse_01Running';
const listEntry = (id: string, kind: string, worker: string, last: string, title = 'Fix the README') => ({
	id, title, created_at: '2026-11-10T13:00:00Z', updated_at: last, last_event_at: last, status: 'active', status_bucket: 'completed',
	worker_status: worker, environment_kind: kind, tags: [], config: { model: 'claude-opus-5-5', sources: [{ type: 'git_repository', url: 'https://github.com/me/notes-app' }] },
});
let n = 0;
const ev = (type: string, payload: Record<string, unknown>, at = '2026-11-10T13:00:00Z') => ({ event_id: `e${++n}`, event_type: type, sequence_num: String(n), created_at: at, source: 'worker', payload });
const BASE_EVENTS = [
	ev('system', { type: 'system', subtype: 'init', cwd: '/home/user/notes-app', model: 'claude-opus-5-5', session_id: 'x' }),
	ev('env_manager_log', { type: 'env_manager_log', message: 'cloning' }),
	// The first prompt has no timestamp of its own: the event's created_at is used.
	ev('user', { type: 'user', uuid: 'u1', message: { role: 'user', content: 'Please fix the README<system-reminder>hidden</system-reminder>' } }, '2026-11-10T13:00:05Z'),
	ev('assistant', { type: 'assistant', uuid: 'a1', timestamp: '2026-11-10T13:00:07Z', message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'thinking', thinking: 'secret' }, { type: 'tool_use', id: 't1', name: 'Write', input: { file_path: '/home/user/notes-app/NOTES.md', content: '# Notes\n' } }] } }),
	ev('user', { type: 'user', uuid: 'u2', timestamp: '2026-11-10T13:00:08Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } }),
	ev('assistant', { type: 'assistant', uuid: 'a2', timestamp: '2026-11-10T13:00:09Z', message: { role: 'assistant', content: [{ type: 'text', text: 'Done, pushed to the branch.' }] } }),
	ev('result', { type: 'result', subtype: 'success' }),
];
const newestFirst = <T extends { sequence_num: string }>(a: T[]) => [...a].sort((x, y) => Number(y.sequence_num) - Number(x.sequence_num));

// --- parser ---------------------------------------------------------------
const list = checkCloudList({ data: [listEntry(CLOUD, 'anthropic_cloud', 'idle', '2026-11-10T13:00:09Z'), listEntry(BRIDGE, 'bridge', 'idle', '2026-11-10T13:00:09Z')], next_cursor: '' });
expect('list: repo from the git source', list.sessions[0]!.repo === 'me/notes-app' && list.cursor === undefined);
expect('list: Remote Control sessions are not cloud sessions', isCloudSession(list.sessions[0]!) && !isCloudSession(list.sessions[1]!));
let threw = false;
try {
	checkCloudList({ items: [] });
} catch {
	threw = true;
}
expect('list: odd shape stops', threw);

const events = checkCloudEvents({ data: newestFirst(BASE_EVENTS), resume_cursor: 'r' }).events;
const parsed = parseCloudSession(list.sessions[0]!, events)!;
expect('parse: session found', !!parsed);
{
	// Text shown as written (note-text.ts), drawn the way the sync draws a cloud session.
	const trapEvents = checkCloudEvents({ data: newestFirst([
		ev('user', { type: 'user', uuid: 'tu', message: { role: 'user', content: TRAP_TEXT } }, '2026-11-10T13:00:05Z'),
		ev('assistant', { type: 'assistant', uuid: 'ta', timestamp: '2026-11-10T13:00:09Z', message: { role: 'assistant', content: [{ type: 'text', text: TRAP_TEXT }] } }),
	]) }).events;
	const trapMd = renderDesktopTranscript(parseCloudSession(list.sessions[0]!, trapEvents)!, { source: 'https://claude.ai/code/x', appLabel: 'Claude Code cloud' });
	for (const part of trapMd.split(/\n## (?:You|Claude)/).slice(1)) for (const [label, ok] of trapChecks(part)) expect(`claude code cloud text as written: ${label}`, ok, ok ? '' : part);
	expect('claude code cloud text as written: both turns there', (trapMd.match(/\n## (?:You|Claude)/g) ?? []).length === 2, trapMd);
}
{
	// A widget drawn in the chat (issue #119) is kept from the session itself.
	const wEvents = checkCloudEvents({ data: newestFirst([
		ev('user', { type: 'user', uuid: 'wu', message: { role: 'user', content: 'Draw it' } }, '2026-11-10T13:00:05Z'),
		ev('assistant', { type: 'assistant', uuid: 'wa', timestamp: '2026-11-10T13:00:09Z', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'w1', name: 'mcp__visualize__show_widget', input: { title: 'flow', widget_code: '<svg viewBox="0 0 10 10"></svg>' } }] } }),
	]) }).events;
	const drawn = parseCloudSession(list.sessions[0]!, wEvents)!;
	expect('widget: kept from the cloud session', drawn.files?.length === 1 && drawn.files[0]!.name === 'flow.svg' && drawn.files[0]!.text!.includes('xmlns='), JSON.stringify(drawn.files));
	const wMd = renderDesktopTranscript(drawn, { source: 'https://claude.ai/code/x', appLabel: 'Claude Code cloud', files: new Map([[drawn.files![0]!.key, 'A/flow.svg']]) });
	const pEvents = checkCloudEvents({ data: newestFirst([
		ev('user', { type: 'user', uuid: 'pu', message: { role: 'user', content: 'Look' } }, '2026-11-10T13:00:05Z'),
		ev('assistant', { type: 'assistant', uuid: 'pa', timestamp: '2026-11-10T13:00:08Z', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'p1', name: 'Read', input: {} }] } }),
		ev('user', { type: 'user', uuid: 'pr', timestamp: '2026-11-10T13:00:09Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'p1', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } }] }] } }),
	]) }).events;
	const looked = parseCloudSession(list.sessions[0]!, pEvents)!;
	expect('tool picture: kept from the cloud session', looked.files?.map((f) => f.name).join() === 'Picture 1.png', JSON.stringify(looked.files));
	expect('tool picture: switched off leaves it out', parseCloudSession(list.sessions[0]!, pEvents, false)!.files!.length === 0);
	expect('widget: embedded in the cloud note', wMd.includes('![[A/flow.svg]]') && wMd.includes('*(1 tool step)*'), wMd);
}
expect('parse: title from claude.ai', parsed.title === 'Fix the README');
expect('parse: oldest first, prompt cleaned', parsed.turns[0]!.role === 'user' && 'text' in parsed.turns[0]!.parts[0]! && parsed.turns[0]!.parts[0].text === 'Please fix the README');
expect('parse: prompt time from the event', parsed.turns[0]!.time === '2026-11-10T13:00:05Z');
expect('parse: tool steps and reply', JSON.stringify(parsed.turns[1]!.parts) === JSON.stringify([{ tools: 1 }, { text: 'Done, pushed to the branch.' }]));
expect('parse: cwd and model from init', parsed.cwd === '/home/user/notes-app' && parsed.model === 'claude-opus-5-5');
expect('parse: thinking left out', !JSON.stringify(parsed.turns).includes('secret'));
expect('parse: written file kept from the session, not from a path', parsed.files?.length === 1 && parsed.files[0]!.source === undefined && parsed.files[0]!.text === '# Notes\n');
expect('folder: named after the repository', cloudFolderName(list.sessions[0]!, parsed.cwd, 'Other') === 'notes-app');
const round = parseCloudRaw(cloudRaw(list.sessions[0]!, events));
expect('raw: saved file reads back the same', JSON.stringify(parseCloudSession(round.session, round.events)) === JSON.stringify(parsed));
expect('parse: no message from you -> null', parseCloudSession(list.sessions[0]!, checkCloudEvents({ data: [BASE_EVENTS[0]] }).events) === null);

// --- sync on an in-memory vault ---------------------------------------------
(async () => {
const files = new Map<string, string>();
const vault = {
	getAbstractFileByPath: (p: string) => (files.has(p) ? new TFile(p, { size: files.get(p)!.length }) : null),
	createFolder: async () => undefined,
	create: async (p: string, d: string) => void files.set(p, d),
	createBinary: async (p: string, d: ArrayBuffer) => void files.set(p, new TextDecoder().decode(d)),
	...readWrite(files),
	getFiles: lookupParts(files).getFiles,
	adapter: { read: async (p: string) => files.get(p) ?? '' },
};
let sessionList: unknown[] = [];
const eventsOf: Record<string, unknown[]> = {};
const requested: string[] = [];
// Claude Code projects (claude.ai/code/project/chan_…): null = the account has none to offer (any answer but 200).
let channelList: unknown = { data: [] };
const threadRoots: Record<string, unknown> = {};
const sessionDetail: Record<string, unknown> = {};
const api = {
	codeSessionsPath: (c?: string) => `/v1/code/sessions?limit=100${c ? `&cursor=${c}` : ''}`,
	codeEventsPath: (id: string, c?: string) => `/v1/code/sessions/${id}/events?limit=200${c ? `&cursor=${c}` : ''}`,
	codeChannelsPath: () => '/v1/code/channels?scope=joined&include_archived=true&limit=200',
	codeThreadRootsPath: (id: string) => `/v1/code/channels/${id}/timeline?limit=200&thread_roots_only=true`,
	codeSessionPath: (id: string) => `/v1/code/sessions/${id}`,
	getOptional: async (path: string) => {
		requested.push(path);
		if (path.startsWith('/v1/code/channels?')) return channelList;
		const t = /channels\/([^/]+)\/timeline/.exec(path);
		if (t) return threadRoots[t[1]!] ?? null;
		return sessionDetail[path.split('/').pop()!] ?? null;
	},
	get: async (path: string) => {
		requested.push(path);
		if (path.startsWith('/v1/code/sessions?')) return { bytes: new ArrayBuffer(0), json: { data: sessionList, next_cursor: null } };
		const m = /sessions\/([^/]+)\/events(?:.*cursor=(\d+))?/.exec(path)!;
		const all = newestFirst(eventsOf[m[1]!] as { sequence_num: string }[]);
		// Two pages: newest 4, then the rest.
		const page = m[2] ? all.slice(4) : all.slice(0, 4);
		return { bytes: new ArrayBuffer(0), json: { data: page, next_cursor: m[2] || all.length <= 4 ? undefined : '4' } };
	},
};
const SENT_OK = '77777777-7777-4777-8777-777777777777';
const SENT_NO = '88888888-8888-4888-8888-888888888888';
let sentFetches = 0;
Object.assign(api, { getSentFile: async (id: string) => (sentFetches++, id === SENT_OK ? { status: 200, bytes: new TextEncoder().encode('zip').buffer } : { status: 415, bytes: null }) });
const s = normalizeSettings({ orgId: 'aaaaaaaa-0000-4000-8000-000000000001', maxChatsPerRun: 0}).settings;
const account = s.claude[0]!;
expect('settings: cloud sessions on by default', account.web.cloudSessions === true);
const renameFile = async (f: { path: string }, to: string) => {
	if (files.has(to)) throw new Error('exists ' + to);
	files.set(to, files.get(f.path)!);
	files.delete(f.path);
};
const ctx = (): CloudSyncContext => ({ app: { vault, metadataCache: lookupParts(files).metadataCache, fileManager: { renameFile } } as never, settings: s, account, api: api as never, delayMs: 0, progress: () => undefined, save: async () => undefined, sleep: async () => undefined });

sessionList = [listEntry(CLOUD, 'anthropic_cloud', 'idle', '2026-11-10T13:00:09Z'), listEntry(BRIDGE, 'bridge', 'idle', '2026-11-10T13:00:09Z'), listEntry(RUNNING, 'anthropic_cloud', 'running', '2026-11-10T14:00:00Z', 'Busy')];
eventsOf[CLOUD] = BASE_EVENTS;
const r1 = emptyCloudResult();
await syncClaudeCloud(ctx(), r1);
const code = account.web.codeFolder;
const md1 = `${code}/notes-app/2026-11-10 Fix the README.md`;
expect('sync: one new cloud session, bridge skipped, running waits', r1.newCount === 1 && r1.listed === 2 && r1.running === 1, JSON.stringify({ ...r1, written: undefined }));
expect('sync: transcript in Code Cloud/<repo>', files.has(md1), [...files.keys()].join(' | '));
expect('sync: raw file mirrored under the raw folder', files.has(`${s.rawRoot}/${code}/notes-app/2026-11-10 Fix the README.json`));
expect('sync: both event pages fetched', requested.filter((p) => p.includes(`${CLOUD}/events`)).length === 2);
const text = files.get(md1) ?? '';
expect('sync: front matter says cloud, repo and link', text.includes('app: "Claude Code (cloud)"') && text.includes('repo: "me/notes-app"') && text.includes(`source: "https://claude.ai/code/${CLOUD}"`) && text.includes('account: "Main"'));
expect('sync: written file saved as an artifact', files.has(`${code}/notes-app/Artifacts/2026-11-10 Fix the README/NOTES.md`));
expect('sync: never asks for the bridge session', !requested.some((p) => p.includes(BRIDGE)));

{
	// Files Claude sent are fetched by the ID in the step's result; a refusal never stops the sync (issue #119).
	const SENDER = 'cse_sender';
	eventsOf[SENDER] = [
		ev('user', { type: 'user', uuid: 'sf0', message: { role: 'user', content: 'Send it' } }, '2026-11-10T13:00:05Z'),
		ev('assistant', { type: 'assistant', uuid: 'sf1', timestamp: '2026-11-10T13:00:08Z', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'sf', name: 'SendUserFile', input: { files: ['/tmp/Sent.zip', '/tmp/Refused.bin'] } }] } }, '2026-11-10T13:00:08Z'),
		ev('user', { type: 'user', uuid: 'sf2', timestamp: '2026-11-10T13:00:09Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'sf', content: `2 files delivered to user.\n  /tmp/Sent.zip → file_uuid: ${SENT_OK}\n  /tmp/Refused.bin → file_uuid: ${SENT_NO}\n` }] } }, '2026-11-10T13:00:09Z'),
	];
	const kept = sessionList;
	sessionList = [...kept, listEntry(SENDER, 'anthropic_cloud', 'idle', '2026-11-10T13:00:09Z', 'Sender')];
	const rs = emptyCloudResult();
	await syncClaudeCloud(ctx(), rs);
	const note = [...files.entries()].find(([p]) => p.endsWith('Sender.md'))?.[1] ?? '';
	expect('sent files: fetched by their ID and linked, a refused one named', rs.newCount === 1 && [...files.keys()].some((p) => p.endsWith('/Sent.zip')) && /\[\[[^\]]*Sent\.zip\|Sent\.zip\]\]/.test(note) && note.includes('Refused.bin *(not saved)*'), `${JSON.stringify(rs)} ${note}`);
	sessionList = kept;
	delete account.web.cloudIndex![SENDER];
	for (const p of [...files.keys()]) if (p.includes("Sender")) files.delete(p);
}

{
	// F-file-rules (2026-12-08, parity): a sent file your rules left out is looked at again at the next
	// sync once the rules change, though the session did not, as claude.ai, ChatGPT and Lumo do.
	const RULED = 'cse_ruled';
	eventsOf[RULED] = [
		ev('user', { type: 'user', uuid: 'rf0', message: { role: 'user', content: 'Zip it' } }, '2026-11-10T13:00:05Z'),
		ev('assistant', { type: 'assistant', uuid: 'rf1', timestamp: '2026-11-10T13:00:08Z', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'rf', name: 'SendUserFile', input: { files: ['/tmp/Sent.zip'] } }] } }, '2026-11-10T13:00:08Z'),
		ev('user', { type: 'user', uuid: 'rf2', timestamp: '2026-11-10T13:00:09Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'rf', content: `1 file delivered to user.
  /tmp/Sent.zip → file_uuid: ${SENT_OK}
` }] } }, '2026-11-10T13:00:09Z'),
	];
	const kept = sessionList;
	sessionList = [...kept, listEntry(RULED, 'anthropic_cloud', 'idle', '2026-11-10T13:00:09Z', 'Ruled')];
	const zips = () => [...files.keys()].filter((p) => p.includes('Ruled') && p.endsWith('/Sent.zip'));
	const noteOf = () => [...files.entries()].find(([p]) => p.endsWith('Ruled.md'))?.[1] ?? '';
	s.fileRules = { skipGroups: ['archives'] };
	const rLeft = emptyCloudResult();
	await syncClaudeCloud(ctx(), rLeft);
	const er = account.web.cloudIndex![RULED]!;
	expect('file rules: Claude Code cloud, an archive left out and its rules remembered', rLeft.newCount === 1 && rLeft.filesRuledOut === 1 && zips().length === 0 && noteOf().includes('Sent.zip *(not saved)*') && !!er.ruledUnder, JSON.stringify({ rLeft, ruledUnder: er.ruledUnder }));
	sentFetches = 0;
	requested.length = 0;
	const rSame = emptyCloudResult();
	await syncClaudeCloud(ctx(), rSame);
	expect('file rules: Claude Code cloud, same rules: quiet', rSame.filesSaved === 0 && !rSame.filesRuledOut && sentFetches === 0 && zips().length === 0 && !requested.some((p) => p.includes('/events')), JSON.stringify({ rSame, sentFetches }));
	s.fileRules = {};
	sentFetches = 0;
	requested.length = 0;
	const rAgain = emptyCloudResult();
	await syncClaudeCloud(ctx(), rAgain);
	expect('file rules: Claude Code cloud, allowed again, saved at the next sync although the session did not change', rAgain.filesSaved === 1 && rAgain.changedCount === 0 && zips().length === 1 && /\[\[[^\]]*Sent\.zip\|Sent\.zip\]\]/.test(noteOf()) && !requested.some((p) => p.includes('/events')) && er.ruledUnder === undefined, JSON.stringify({ rAgain, zips: zips(), ruledUnder: er.ruledUnder, note: noteOf() }));
	const noteNow = noteOf();
	sentFetches = 0;
	const rQuiet = emptyCloudResult();
	await syncClaudeCloud(ctx(), rQuiet);
	expect('file rules: Claude Code cloud, then quiet', rQuiet.filesSaved === 0 && sentFetches === 0 && zips().length === 1 && noteOf() === noteNow && rQuiet.edits.copies.length === 0, JSON.stringify({ rQuiet, sentFetches }));
	sessionList = kept;
	delete account.web.cloudIndex![RULED];
	for (const p of [...files.keys()]) if (p.includes('Ruled')) files.delete(p);
}

requested.length = 0;
const r2 = emptyCloudResult();
await syncClaudeCloud(ctx(), r2);
expect('sync again: nothing new, no events fetched', r2.newCount === 0 && r2.unchanged === 1 && !requested.some((p) => p.includes('/events')));

// The session goes on: its one note is rewritten, the version before stays as raw .json. One of
// its events changed too, so the raw file before holds something the new one does not (a
// session that only grows keeps no earlier version).
eventsOf[CLOUD] = [BASE_EVENTS[0]!, { ...BASE_EVENTS[1]!, payload: { type: 'env_manager_log', message: 'cloning again' } }, ...BASE_EVENTS.slice(2), ev('user', { type: 'user', uuid: 'u3', timestamp: '2026-11-11T09:00:00Z', message: { role: 'user', content: 'One more thing' } }, '2026-11-11T09:00:00Z')];
sessionList = [listEntry(CLOUD, 'anthropic_cloud', 'idle', '2026-11-11T09:00:00Z')];
const r3 = emptyCloudResult();
await syncClaudeCloud(ctx(), r3);
const e3 = account.web.cloudIndex![CLOUD]!;
const mds = [...files.keys()].filter((p) => p.endsWith('.md') && !p.includes('/Artifacts/'));
expect('sync: changed session updates its one note', r3.changedCount === 1 && e3.md === md1 && mds.length === 1 && (files.get(md1) ?? '').includes('One more thing') && ![...files.keys()].some((p) => p.includes('(updated')), mds.join(' | '));
const keptRaw = e3.versions?.[0]?.files[0] ?? '';
expect('sync: the version before is kept as raw .json and named in the note', e3.versions?.length === 1 && keptRaw.startsWith(`${s.rawRoot}/${code}/notes-app/2026-11-10 Fix the README (version 2026-11-`) && keptRaw.endsWith('.json') && files.has(keptRaw) && (files.get(md1) ?? '').includes('earlier_versions: 1'), keptRaw);
expect('sync: the kept version reads back as the session it was', parseCloudSession(parseCloudRaw(files.get(keptRaw) ?? '{}').session, parseCloudRaw(files.get(keptRaw) ?? '{}').events)?.turns.length === parsed.turns.length);
expect('sync: unchanged file not copied again', [...files.keys()].filter((p) => p.includes('/Artifacts/')).length === 1);
{
	// F-redraw-all (audit 2026-12-08): "Redraw all notes" draws every saved note again from its raw file, no request.
	const current = files.get(md1)!;
	const older = current.replace(/## You/g, '## Human');
	files.set(md1, older);
	e3.noteHash = noteHash(older);
	requested.length = 0;
	const quiet = emptyCloudResult();
	await syncClaudeCloud(ctx(), quiet);
	expect('redraw: Claude Code cloud, without the ask an unchanged note keeps its older text', files.get(md1) === older && !quiet.redrawnAll, JSON.stringify(quiet.redrawnAll));
	s.redrawAll = '2026-12-08T10:00:00.000Z';
	requested.length = 0;
	const rr = emptyCloudResult();
	await syncClaudeCloud(ctx(), rr);
	expect('redraw: Claude Code cloud, asked, the note is drawn again from its raw file, no events fetched', files.get(md1) === current && rr.redrawnAll?.length === 1 && e3.redrawn === s.redrawAll && !requested.some((p) => p.includes('/events')), JSON.stringify({ redrawn: rr.redrawnAll, same: files.get(md1) === current, entry: e3.redrawn, requested }));
	const again = emptyCloudResult();
	await syncClaudeCloud(ctx(), again);
	expect('redraw: Claude Code cloud, done once per ask', !again.redrawnAll && files.get(md1) === current, JSON.stringify(again.redrawnAll));
	// "unread: false" ticked by you survives the redraw.
	const read = older.replace('unread: true', 'unread: false');
	files.set(md1, read);
	e3.noteHash = noteHash(read);
	s.redrawAll = '2026-12-08T11:00:00.000Z';
	const ru = emptyCloudResult();
	await syncClaudeCloud(ctx(), ru);
	expect('redraw: Claude Code cloud keeps unread: false', read.includes('unread: false') && files.get(md1) === current.replace('unread: true', 'unread: false') && ru.redrawnAll?.length === 1, JSON.stringify({ redrawn: ru.redrawnAll, note: files.get(md1) }));
	files.set(md1, current);
	e3.noteHash = noteHash(current);
	// A note you edited follows "When an edited note gets an update" (default: your version kept as a copy).
	const mine = current.replace('Please fix the README', 'Please fix the README (my note)').replace(/## You/g, '## Human');
	files.set(md1, mine);
	s.redrawAll = '2026-12-08T12:00:00.000Z';
	const re = emptyCloudResult();
	await syncClaudeCloud(ctx(), re);
	const copy = [...files.keys()].find((p) => p.includes('(my edits') && files.get(p) === mine);
	expect('redraw: Claude Code cloud, an edited note is redrawn, your version kept as a "(my edits" copy', files.get(md1) === current && !!copy && re.edits.copies.length === 1, JSON.stringify({ copy, copies: re.edits.copies }));
	if (copy) files.delete(copy);
	// F-redraw-all (2026-12-08, parity): the redraw copies the session's files first, as Claude Code
	// local, Codex local and Hermes do: a saved file you deleted is put back and linked.
	const art = Object.values(e3.files ?? {})[0] ?? '';
	const artText = files.get(art);
	files.delete(art);
	s.redrawAll = '2026-12-08T13:00:00.000Z';
	requested.length = 0;
	const rf = emptyCloudResult();
	await syncClaudeCloud(ctx(), rf);
	const artName = art.split('/').pop() ?? '';
	expect('redraw: Claude Code cloud puts a deleted saved file back first and links it', !!art && files.get(art) === artText && rf.filesSaved === 1 && e3.files?.[Object.keys(e3.files)[0]!] === art && (files.get(md1) ?? '').includes(`[[${art}|${artName}]]`) && !requested.some((p) => p.includes('/events')), JSON.stringify({ art, back: files.has(art), filesSaved: rf.filesSaved, note: files.get(md1) }));
	if (artText !== undefined && !files.has(art)) files.set(art, artText);
	delete s.redrawAll;
}

// Deleted transcript: written again from the saved raw file, same name.
const latest = account.web.cloudIndex![CLOUD]!.md;
files.delete(latest);
requested.length = 0;
const r4 = emptyCloudResult();
await syncClaudeCloud(ctx(), r4);
expect('restore: deleted transcript written again without asking claude.ai', r4.restored.length === 1 && files.has(latest) && !requested.some((p) => p.includes('/events')));

// Renamed on claude.ai: note and raw file take the new title, nothing fetched again.
sessionList = [listEntry(CLOUD, 'anthropic_cloud', 'idle', '2026-11-11T09:00:00Z', 'README links fixed')];
requested.length = 0;
const rn = emptyCloudResult();
await syncClaudeCloud(ctx(), rn);
const en = account.web.cloudIndex![CLOUD]!;
const mdNew = `${code}/notes-app/2026-11-10 README links fixed.md`;
expect('rename: session renamed on claude.ai -> note and raw file renamed, no events fetched', en.md === mdNew && files.has(mdNew) && !files.has(latest) && en.json === `${s.rawRoot}/${code}/notes-app/2026-11-10 README links fixed.json` && files.has(en.json) && (rn.renamed ?? []).length === 1 && !requested.some((p) => p.includes('/events')), JSON.stringify({ md: en.md, json: en.json, rn: rn.renamed }));
expect('rename: earlier version renamed with it', (en.versions?.[0]?.files[0] ?? '').includes('README links fixed (version ') && files.has(en.versions![0]!.files[0]!));

// Moving the folder in Obsidian: the history follows, nothing is restored.
followRename(s, `${code}/notes-app`, `${code}/notes-app-moved`);
const moved = account.web.cloudIndex![CLOUD]!;
expect('follow: moved transcript and files are found', moved.md.startsWith(`${code}/notes-app-moved/`) && Object.values(moved.files ?? {}).every((p) => p.startsWith(`${code}/notes-app-moved/`)));

// Renamed on another device (no rename event here): found by session ID, relinked, not restored.
await syncClaudeCloud(ctx(), emptyCloudResult()); // settles the index after the index-only move above
const renamedFrom = account.web.cloudIndex![CLOUD]!.md;
const renamedTo = `${code}/Renamed on laptop.md`;
files.set(renamedTo, files.get(renamedFrom)!);
files.delete(renamedFrom);
const notesBefore = [...files.keys()].filter((p) => p.endsWith('.md')).length;
requested.length = 0;
const rRel = emptyCloudResult();
await syncClaudeCloud(ctx(), rRel);
expect('relink: a transcript renamed elsewhere is found by session ID, not restored', rRel.relinked === 1 && !rRel.restored.length && account.web.cloudIndex![CLOUD]!.md === renamedTo && !files.has(renamedFrom) && [...files.keys()].filter((p) => p.endsWith('.md')).length === notesBefore && !requested.some((p) => p.includes('/events')), JSON.stringify(rRel));

{
	// Adopt (adopt.ts): the notes are in the vault, the history is empty (a backup copied into a
	// vault, a new computer, a history file that did not travel): taken over by session ID.
	const keep = account.web.cloudIndex!;
	const known = Object.keys(keep).filter((id) => keep[id]!.md);
	account.web.cloudIndex = {};
	const before = new Map(files);
	requested.length = 0;
	const ad = emptyCloudResult();
	await syncClaudeCloud(ctx(), ad);
	const now = account.web.cloudIndex;
	expect('adopt: sessions the history does not know are found by session ID and taken over', ad.adopted === known.length && known.length > 0 && known.every((id) => now[id]?.md === keep[id]!.md && now[id]!.json === keep[id]!.json && now[id]!.updated === keep[id]!.updated), JSON.stringify({ adopted: ad.adopted, known, now }));
	expect('adopt: nothing is fetched, written or saved a second time', ad.newCount === 0 && ad.changedCount === 0 && !ad.restored.length && !requested.some((u) => u.includes('/events')) && files.size === before.size && [...before].every(([p, text]) => files.get(p) === text), JSON.stringify({ new: ad.newCount, changed: ad.changedCount, requested, files: [...files.keys()].filter((p) => !before.has(p)) }));
	account.web.cloudIndex = keep;
}

{
	// Claude Code projects (claude.ai/code/project/chan_…): the project's own conversation and each
	// thread are cloud sessions missing from the session list; they are found through the project.
	const CHAN = 'chan_01Waydoo';
	const MAIN = 'cse_01Main';
	const THREAD = 'cse_01Thread';
	const OTHER_CHAN = 'chan_01Empty';
	const detail = (id: string, title: string, kind: string) => ({ response_shape: { ...listEntry(id, kind, 'idle', '2026-12-04T13:21:16Z', title), config: { model: 'claude-opus-5-5', sources: [] }, hearth_binding: { channel_id: CHAN } } });
	channelList = { data: [
		{ id: CHAN, name: 'Waydoo Subnado Cases', channel_session_id: MAIN, archived_at: null, created_at: '2026-12-04T11:17:30Z' },
		{ id: OTHER_CHAN, name: 'Empty project', channel_session_id: null, archived_at: '2026-12-01T00:00:00Z' },
	] };
	threadRoots[CHAN] = { data: [{ id: 'cmsg_1', has_thread: true, bound_sessions: [{ id: THREAD, title: 'Verify the case design', status: 'active' }] }, { id: 'cmsg_2', has_thread: false, bound_sessions: [] }] };
	threadRoots[OTHER_CHAN] = { data: [] };
	sessionDetail[MAIN] = detail(MAIN, 'Project coordinator ("Waydoo Subnado Cases")', 'ccs');
	sessionDetail[THREAD] = detail(THREAD, 'Verify the case design', 'anthropic_cloud');
	const talk = (who: string) => [
		ev('user', { type: 'user', uuid: `${who}u`, message: { role: 'user', content: `Hello from ${who}` } }, '2026-12-04T11:25:00Z'),
		ev('assistant', { type: 'assistant', uuid: `${who}a`, timestamp: '2026-12-04T11:25:05Z', message: { role: 'assistant', content: [{ type: 'text', text: `Answer in ${who}` }] } }),
	];
	eventsOf[MAIN] = talk('main');
	eventsOf[THREAD] = talk('thread');
	requested.length = 0;
	const rp = emptyCloudResult();
	await syncClaudeCloud(ctx(), rp);
	const folder = `${code}/Waydoo Subnado Cases`;
	const inProject = [...files.keys()].filter((p) => p.startsWith(`${folder}/`) && p.endsWith('.md'));
	expect('project: its conversation and its thread saved in Code Cloud/<project name>', rp.newCount === 2 && inProject.length === 2 && inProject.some((p) => p.endsWith('Verify the case design.md')) && inProject.some((p) => p.endsWith('/2026-12-04 Waydoo Subnado Cases.md')), JSON.stringify({ rp: { ...rp, written: undefined }, inProject }));
	const threadNote = files.get(inProject.find((p) => p.endsWith('Verify the case design.md')) ?? '') ?? '';
	expect('project: the note names the project and links to it', threadNote.includes('project: "Waydoo Subnado Cases"') && threadNote.includes(`source: "https://claude.ai/code/project/${CHAN}"`) && threadNote.includes('Answer in thread'), threadNote.slice(0, 600));
	expect('project: both sessions counted as listed', rp.listed === 3, String(rp.listed));
	expect('project: the archived project is looked at too', requested.some((p) => p.includes(`channels/${OTHER_CHAN}/timeline`)));
	requested.length = 0;
	const rq = emptyCloudResult();
	await syncClaudeCloud(ctx(), rq);
	expect('project: unchanged project sessions are not fetched again', rq.newCount === 0 && rq.changedCount === 0 && !requested.some((p) => p.includes('/events')), JSON.stringify(requested));
	// The thread went on: the same note is rewritten.
	eventsOf[THREAD] = [...talk('thread'), ev('user', { type: 'user', uuid: 'tu2', timestamp: '2026-12-04T14:00:00Z', message: { role: 'user', content: 'Make the lid thinner' } }, '2026-12-04T14:00:00Z')];
	sessionDetail[THREAD] = { response_shape: { ...(sessionDetail[THREAD] as { response_shape: Record<string, unknown> }).response_shape, last_event_at: '2026-12-04T14:00:00Z' } };
	const rc = emptyCloudResult();
	await syncClaudeCloud(ctx(), rc);
	const again = [...files.keys()].filter((p) => p.startsWith(`${folder}/`) && p.endsWith('.md'));
	expect('project: a thread that goes on updates its one note', rc.changedCount === 1 && again.length === 2 && (files.get(again.find((p) => p.endsWith('Verify the case design.md')) ?? '') ?? '').includes('Make the lid thinner'), JSON.stringify(again));
	// Deleted note of a project session: restored from its raw file, still naming the project.
	const threadPath = again.find((p) => p.endsWith('Verify the case design.md'))!;
	files.delete(threadPath);
	requested.length = 0;
	const rr = emptyCloudResult();
	await syncClaudeCloud(ctx(), rr);
	expect('project: a deleted note comes back with its project', rr.restored.length === 1 && (files.get(threadPath) ?? '').includes('project: "Waydoo Subnado Cases"') && !requested.some((p) => p.includes('/events')), JSON.stringify(rr.restored));
	// An account without projects (any answer but 200 to the project list): the other sessions still sync.
	channelList = null;
	const rn2 = emptyCloudResult();
	let threw = '';
	try {
		await syncClaudeCloud(ctx(), rn2);
	} catch (e) {
		threw = String(e);
	}
	expect('project: no project list -> the session list still syncs', !threw && rn2.listed === 1, threw || String(rn2.listed));
	// Clean up for the tests after this block.
	channelList = { data: [] };
	for (const id of [MAIN, THREAD]) delete account.web.cloudIndex![id];
	for (const p of [...files.keys()]) if (p.includes('Waydoo Subnado Cases')) files.delete(p);
}

// Many saved sessions missing: stop instead of restoring them all.
for (let i = 0; i < 12; i++) account.web.cloudIndex![`cse_gone${i}`] = { updated: 'x', md: `gone/${i}.md`, json: `gone/${i}.json`, synced: 'x' };
let stopped = '';
try {
	await syncClaudeCloud(ctx(), emptyCloudResult());
} catch (e) {
	stopped = e instanceof MassMissingError && e.message.includes('not in this vault') && e.message.includes('still syncing') ? 'stop' : String(e);
}
expect('guard: mass missing stops the run, saying the chats are not in this vault', stopped === 'stop', stopped);

console.log(failures ? `\n${failures} FAILED` : '\nAll passed');
if (failures) process.exit(1);
})().catch((e) => {
	console.error(e);
	process.exit(1);
});
