// Offline test of earlier versions that hold nothing of their own (src/raw-items.ts,
// src/trim-versions.ts, versions.ts `keepVersion`): user decision 2026-12-08, option "drop only
// covered". Run: npm run test:trim-versions

import { TFile } from 'obsidian';
import { normalizeSettings } from '../src/migrate';
import { covers, itemsOf, itemsOfAll } from '../src/raw-items';
import { addAccount } from '../src/accounts';
import { chatsOf, everyChat, trimAll, trimCovered, trimLogLine, type ChatRaws } from '../src/trim-versions';
import { keepVersion, noteHash, withVersionInfo } from '../src/versions';
import { readWrite } from './fake-vault';

let failures = 0;
function expect(label: string, ok: boolean, detail = '') {
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
	if (!ok) failures++;
}

function fakeVault() {
	const files = new Map<string, string>();
	const trashed: string[] = [];
	let reads = 0;
	let mtime = 1;
	const mtimes = new Map<string, number>();
	const rw = readWrite(files);
	const vault = {
		getAbstractFileByPath: (p: string) => (files.has(p) ? Object.assign(new TFile(p, { size: files.get(p)!.length }), { path: p, stat: { size: files.get(p)!.length, mtime: mtimes.get(p) ?? 0 } }) : null),
		createFolder: async () => undefined,
		create: async (p: string, d: string) => {
			if (files.has(p)) throw new Error('exists ' + p);
			files.set(p, d);
			mtimes.set(p, mtime++);
		},
		...rw,
		read: async (f: { path: string }) => {
			reads++;
			return rw.read(f);
		},
		modify: async (f: { path: string }, d: string) => {
			files.set(f.path, d);
			mtimes.set(f.path, mtime++);
		},
	};
	const fileManager = {
		trashFile: async (f: { path: string }) => {
			trashed.push(f.path);
			files.delete(f.path);
		},
	};
	const app = { vault, fileManager } as never;
	return { files, trashed, app, reads: () => reads, touch: (p: string) => mtimes.set(p, mtime++) };
}

const claude = (...texts: string[]) => JSON.stringify({ uuid: 'c', name: 'Chat', chat_messages: texts.map((text, i) => ({ uuid: `m${i}`, text, sender: i % 2 ? 'assistant' : 'human' })) }, null, '\t');
const note = (extra: string) => `---\nuuid: c\nraw: "[[Raw/Chat.json]]"\n${extra}unread: true\n---\n## You\n\nHello\n`;

(async () => {
	// --- what counts as a message -----------------------------------------------------------------
	{
		expect('items: claude.ai chat_messages, one each', itemsOf(claude('a', 'b'), 'x.json')?.length === 2);
		expect('items: the same message with its keys in another order reads the same', itemsOf('{"messages":[{"a":1,"b":{"c":2,"d":3}}]}', 'x.json')![0] === itemsOf('{"messages":[{"b":{"d":3,"c":2},"a":1}]}', 'x.json')![0]);
		expect('items: ChatGPT/Lumo/Hermes/AI Studio messages, Gemini/Codex cloud turns, Claude Code cloud events', ['messages', 'turns', 'events'].every((k) => itemsOf(JSON.stringify({ [k]: [{ id: 1 }] }), 'x.json')?.length === 1));
		expect('items: a .jsonl file is its non-empty lines', JSON.stringify(itemsOf('{"a":1}\r\n\n{"b":2}\n', 'x.jsonl')) === JSON.stringify(['{"a":1}', '{"b":2}']));
		expect('items: an unknown shape (an old note kept as text, broken JSON) is not compared', itemsOf(JSON.stringify({ format: 'ai-chatbridge-note', markdown: 'x' }), 'x.json') === null && itemsOf('{oops', 'x.json') === null && itemsOf('[1,2]', 'x.json') === null);
		expect('items: several files together (ChatGPT parts)', itemsOfAll([claude('a'), new TextEncoder().encode(claude('b')).buffer], 'x.json')?.length === 2 && itemsOfAll([claude('a'), '{}'], 'x.json') === null);
		expect('covers: a chat that grew covers the one before', covers(['a', 'b', 'c'], ['a', 'b']));
		expect('covers: an edited, regenerated or removed message is not covered', !covers(['a', 'b2', 'c'], ['a', 'b']) && !covers(['a'], ['a', 'b']));
		expect('covers: a message twice before needs to be there twice now', !covers(['a', 'b'], ['a', 'a']) && covers(['a', 'a', 'b'], ['a', 'a']));
	}

	// --- keepVersion keeps nothing the new raw file already holds --------------------------------
	{
		const v = fakeVault();
		v.files.set('Raw/Chat.json', claude('q1', 'a1'));
		const grown = await keepVersion(v.app, ['Raw/Chat.json'], '2026-12-01T10:00:00Z', claude('q1', 'a1', 'q2', 'a2'));
		expect('keep: a chat that only grew keeps no earlier version, no file written', grown === null && v.files.size === 1, [...v.files.keys()].join(' | '));
		const edited = await keepVersion(v.app, ['Raw/Chat.json'], '2026-12-01T10:00:00Z', claude('q1', 'a1, regenerated', 'q2'));
		expect('keep: a chat whose answer changed keeps the one before, byte for byte', !!edited && v.files.get(edited.files[0]!) === claude('q1', 'a1'), JSON.stringify(edited));
		const odd = fakeVault();
		odd.files.set('Raw/Old.json', JSON.stringify({ id: 'x', text: 'first' }));
		expect('keep: a raw file of unknown shape is kept as before', !!(await keepVersion(odd.app, ['Raw/Old.json'], '2026-12-01T10:00:00Z', JSON.stringify({ id: 'x', text: 'first second' }))));

		// ChatGPT: the main file and its older parts are compared together.
		const g = fakeVault();
		const page = (...ids: string[]) => JSON.stringify({ messages: ids.map((id) => ({ id, text: id })) });
		g.files.set('Raw/G.json', page('m3', 'm4'));
		g.files.set('Raw/G (older 1).json', page('m1', 'm2'));
		const gGrown = await keepVersion(g.app, ['Raw/G.json', 'Raw/G (older 1).json'], '2026-12-01T10:00:00Z', [page('m4', 'm5'), page('m2', 'm3'), page('m1')]);
		expect('keep: ChatGPT, the new pages hold every message of the old ones: nothing kept', gGrown === null && g.files.size === 2);
		const gOne = await keepVersion(g.app, ['Raw/G.json', 'Raw/G (older 1).json'], '2026-12-01T10:00:00Z', [page('m3', 'm4', 'm5')]);
		expect('keep: ChatGPT, a message of an old page missing now: main file and part kept together', gOne?.files.length === 2 && g.files.size === 4, JSON.stringify(gOne));
		const same = await keepVersion(g.app, ['Raw/G.json', 'Raw/G (older 1).json'], '2026-12-02T10:00:00Z', [page('m3', 'm4')]);
		expect('keep: the same content again still keeps nothing', same === null);
	}

	// --- the pass after a sync ---------------------------------------------------------------------
	{
		const v = fakeVault();
		const md = 'Chats/Chat.md';
		const v1 = { at: '2026-12-01T09:00:00Z', files: ['Raw/Chat (version 2026-12-01 1000).json'] };
		const v2 = { at: '2026-12-02T09:00:00Z', files: ['Raw/Chat (version 2026-12-02 1000).json'] };
		const v3 = { at: '2026-12-03T09:00:00Z', files: ['Raw/Chat (version 2026-12-03 1000).json'] };
		const v4 = { at: '2026-12-04T09:00:00Z', files: ['Raw/Chat (version 2026-12-04 1000).json'] };
		v.files.set('Raw/Chat.json', claude('q1', 'a1, regenerated', 'q2', 'a2'));
		v.files.set(v1.files[0]!, claude('q1')); // covered
		v.files.set(v2.files[0]!, claude('q1', 'a1')); // the answer before it was regenerated: unique
		v.files.set(v3.files[0]!, JSON.stringify({ format: 'ai-chatbridge-note', markdown: 'old' })); // unknown shape
		const withInfo = withVersionInfo(note(''), [v1, v2, v3, v4], 'Chats');
		v.files.set(md, withInfo); // v4's file is missing
		const state = { md, json: 'Raw/Chat.json', synced: '2026-12-04T09:00:00Z', versions: [v1, v2, v3, v4], noteHash: noteHash(withInfo) };
		const chat: ChatRaws = { state, raws: ['Raw/Chat.json'] };
		const now = new Date('2026-12-08T18:00:00Z');
		const n = await trimCovered(v.app, chat, now);
		expect('trim: a covered version goes to Obsidian\'s trash, the others stay', n === 1 && JSON.stringify(v.trashed) === JSON.stringify(v1.files) && v.files.has(v2.files[0]!) && v.files.has(v3.files[0]!), v.trashed.join(' | '));
		expect('trim: kept: the unique one, the unknown shape, the one whose file is missing', JSON.stringify(state.versions) === JSON.stringify([v2, v3, v4]));
		const after = v.files.get(md)!;
		expect('trim: the note\'s version properties follow, its text is untouched', after.includes('earlier_versions: 3') && !after.includes(v1.files[0]!) && after.includes(v2.files[0]!) && noteHash(after) === state.noteHash, after);
		expect('trim: the entry counts as written now (another computer\'s older list does not win)', state.synced === now.toISOString());
		const reads = v.reads();
		expect('trim: nothing changed since the last look: no file read again', (await trimCovered(v.app, chat, now)) === 0 && v.reads() === reads);
		v.files.set('Raw/Chat.json', claude('q1', 'a1, regenerated', 'q2', 'a2', 'q3'));
		v.touch('Raw/Chat.json');
		expect('trim: the raw file changed: looked at again', (await trimCovered(v.app, chat, now)) === 0 && v.reads() > reads);

		// Every version covered: the version properties go, nothing else in the note changes.
		const w = fakeVault();
		w.files.set('Raw/Chat.json', claude('q1', 'a1', 'q2'));
		w.files.set(v1.files[0]!, claude('q1'));
		w.files.set(md, withVersionInfo(note('tags: [mine]\n'), [v1], 'Chats'));
		const all = { md, json: 'Raw/Chat.json', versions: [v1] } as ChatRaws['state'];
		await trimCovered(w.app, { state: all, raws: ['Raw/Chat.json'] }, now);
		expect('trim: the last version gone, its properties go too; yours stay', all.versions === undefined && w.files.get(md) === note('tags: [mine]\n'), w.files.get(md));
		expect('trim: a note that never had version properties is left exactly as it is', withVersionInfo(note(''), undefined, 'Chats') === note('') && withVersionInfo('no properties', [], 'Chats') === 'no properties');

		// No raw file now: nothing is compared.
		const x = fakeVault();
		x.files.set(v1.files[0]!, claude('q1'));
		const none = { md, json: 'Raw/Gone.json', versions: [v1] } as ChatRaws['state'];
		expect('trim: without a current raw file nothing goes', (await trimCovered(x.app, { state: none, raws: ['Raw/Gone.json'] }, now)) === 0 && x.files.has(v1.files[0]!));

		// ChatGPT parts and a .jsonl session.
		const y = fakeVault();
		const page = (...ids: string[]) => JSON.stringify({ messages: ids.map((id) => ({ id })) });
		y.files.set('Raw/G.json', page('m3'));
		y.files.set('Raw/G (older 1).json', page('m1', 'm2'));
		y.files.set('Raw/G (version 1).json', page('m2'));
		y.files.set('Raw/G (version 1) (older 1).json', page('m1'));
		y.files.set('Raw/S.jsonl', '{"a":1}\n{"b":2}\n');
		y.files.set('Raw/S (version 1).jsonl', '{"a":1}\n');
		y.files.set('Raw/T.jsonl', '{"a":1}\n');
		y.files.set('Raw/T (version 1).jsonl', '{"a":0}\n');
		const g = { md: 'G.md', versions: [{ at: 'x', files: ['Raw/G (version 1).json', 'Raw/G (version 1) (older 1).json'] }] } as ChatRaws['state'];
		const s = { md: 'S.md', versions: [{ at: 'x', files: ['Raw/S (version 1).jsonl'] }] } as ChatRaws['state'];
		const t = { md: 'T.md', versions: [{ at: 'x', files: ['Raw/T (version 1).jsonl'] }] } as ChatRaws['state'];
		const r = await trimAll(y.app, [{ state: g, raws: ['Raw/G.json', 'Raw/G (older 1).json'] }, { state: s, raws: ['Raw/S.jsonl'] }, { state: t, raws: ['Raw/T.jsonl'] }], now);
		expect('trim: ChatGPT, a version and its part go together', !y.files.has('Raw/G (version 1).json') && !y.files.has('Raw/G (version 1) (older 1).json') && g.versions === undefined);
		expect('trim: a session file (.jsonl) that only grew: its version goes; a rewritten one stays', !y.files.has('Raw/S (version 1).jsonl') && y.files.has('Raw/T (version 1).jsonl'));
		expect('trim: the count and the notes for the log', r.versions === 2 && JSON.stringify(r.notes) === JSON.stringify(['G.md', 'S.md']) && r.looked === 3, JSON.stringify(r));
		const line = trimLogLine('claude.ai (A)', r, now) ?? '';
		expect('trim: log line names the count and the notes', line.includes('**claude.ai (A):** 2 earlier versions moved to the trash, already all in the newest raw file: [[G]], [[S]]'), line);
		// Stop between two chats; a chat that cannot be read never stops the others.
		const z = fakeVault();
		z.files.set('Raw/A.json', claude('q1', 'a1'));
		z.files.set('Raw/A (version 1).json', claude('q1'));
		z.files.set('Raw/B.json', claude('q1', 'a1'));
		z.files.set('Raw/B (version 1).json', claude('q1'));
		const a = { md: 'A.md', versions: [{ at: 'x', files: ['Raw/A (version 1).json'] }] } as ChatRaws['state'];
		const b = { md: 'B.md', versions: [{ at: 'x', files: ['Raw/B (version 1).json'] }] } as ChatRaws['state'];
		let asked = 0;
		const stopped = await trimAll(z.app, [{ state: a, raws: ['Raw/A.json'] }, { state: b, raws: ['Raw/B.json'] }], now, () => asked++ > 0);
		expect('trim: your Stop ends the pass between two chats', stopped.versions === 1 && !z.files.has('Raw/A (version 1).json') && z.files.has('Raw/B (version 1).json'));
		z.files.set('Raw/C (version 1).json', claude('q1'));
		const broken = { md: 'X.md', versions: [{ at: 'x', files: ['Raw/C (version 1).json'] }] } as ChatRaws['state'];
		Object.defineProperty(broken, 'versionsChecked', { get: () => undefined, set: () => { throw new Error('locked'); } });
		const goesOn = await trimAll(z.app, [{ state: broken, raws: ['Raw/B.json'] }, { state: b, raws: ['Raw/B.json'] }], now);
		expect('trim: a chat that fails is skipped, the next one still gets its turn', goesOn.versions >= 1 && !z.files.has('Raw/B (version 1).json'), JSON.stringify(goesOn));
		expect('trim: no log line when nothing went', trimLogLine('x', { versions: 0, notes: [] }, now) === null);
	}

	// --- which chats a sync part looks at ----------------------------------------------------------
	{
		const s = normalizeSettings({}).settings;
		const e = (md: string) => ({ updated_at: 'x', json: `${md}.json`, md: `${md}.md`, synced: 'x' });
		s.claude[0]!.web.index = { a: e('claude') };
		s.claude[0]!.web.cloudIndex = { b: { ...e('cloud'), updated: 'x' } };
		s.chatgpt[0]!.web.index = { c: { ...e('gpt'), older: ['gpt (older 1).json'] } };
		s.claude[0]!.desktop.index = { d: { md: 'desk.md', raw: 'desk.jsonl', updated: 'x', synced: 'x' } as never, n: { md: 'noraw.md', updated: 'x', synced: 'x' } as never };
		const raws = (list: ChatRaws[]) => list.map((c) => c.raws.join('+')).join(', ');
		expect('chats: claude.ai part = its chats and its Claude Code cloud sessions', raws(chatsOf(s, 'claude', s.claude[0]!.id)) === 'claude.json, cloud.json');
		expect('chats: another account\'s part leaves them out', chatsOf(s, 'claude', 'other').length === 0);
		expect('chats: ChatGPT with its older parts', raws(chatsOf(s, 'chatgpt', s.chatgpt[0]!.id)) === 'gpt.json+gpt (older 1).json');
		expect('chats: desktop apps, only sessions with a raw copy', raws(chatsOf(s, 'desktop')) === 'desk.jsonl');
		// After Sync all, every account's chats, also one that did not sync (not logged in, say).
		const second = addAccount(s, 'claude', 'B - Yearly') as typeof s.claude[0];
		second.web.index = { z: e('second') };
		s.gemini[0]!.studio.index = { y: e('studio') };
		s.hermes.profiles = [{ id: 'p', label: 'default', index: { h: { md: 'h.md', json: 'h.json', updated: 'x', synced: 'x' } } } as never];
		const every = raws(everyChat(s)).split(', ');
		expect('chats: every account and app after Sync all, also one not synced this time', ['claude.json', 'cloud.json', 'second.json', 'gpt.json+gpt (older 1).json', 'studio.json', 'desk.jsonl', 'h.json'].every((x) => every.includes(x)) && every.length === 7, every.join(', '));
	}

	console.log(failures ? `\n${failures} FAILED` : '\nAll earlier-version trim tests passed.');
	process.exit(failures ? 1 : 0);
})().catch((e: unknown) => {
	console.error(e);
	process.exit(1);
});
