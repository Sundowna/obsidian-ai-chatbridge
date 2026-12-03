// Offline test of the Gemini and AI Studio readers. The samples are made up, but shaped like
// the live replies seen on 2026-11-10 (positions only, no real chat content).
// Run: npm run test:gemini

import { batchPayload, buildChat, GeminiError, readChatPage, readListPage, readTurn } from '../src/gemini/wire';
import { chatPictures, generatedAsLinks, imagesAsLinks, renderGeminiTranscript, renderStudioTranscript, studioPictures } from '../src/gemini/transcript';
import { promptFileId, readPrompt, readPromptList, studioPictureBytes } from '../src/studio/wire';
import { normalizeSettings } from '../src/migrate';
import { ShapeError } from '../src/schema';
import { TFile } from 'obsidian';
import { emptyResult, fileGone, geminiFromRaw, googleAccountId, SAME_GOOGLE_LOGIN, sameGoogleLogin, saveChats, studioFromRaw, writeLog, type Saved } from '../src/gemini/save';
import type { GeminiChat, StudioPrompt } from '../src/gemini/types';
import { MassMissingError } from '../src/missing-guard';
import { tagAccount } from '../src/naming';
import type { IndexEntry, ListItem } from '../src/types';
import { noteHash } from '../src/versions';
import { lookupParts, readWrite } from './fake-vault';
import { TRAP_TEXT, trapChecks } from './note-text-cases';
import { pictureUrl } from '../src/gemini/api';
import { chatPictures, studioPictures } from '../src/gemini/transcript';
import { isLinkImage, isLinkTarget } from '../src/link/sites';
import { GeminiApi } from '../src/gemini/api';
import { StudioApi } from '../src/studio/api';
import { FULL_LIST_EVERY, listFailed, readList, type ListHolder } from '../src/quick-list';
import { errorEntries, initErrorLog } from '../src/error-log';

let failures = 0;
function expect(label: string, ok: boolean, detail = '') {
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
	if (!ok) failures++;
}
function throws(label: string, fn: () => unknown, kind: new (...a: never[]) => Error) {
	try {
		fn();
		expect(label, false, 'did not throw');
	} catch (e) {
		expect(label, e instanceof kind, e instanceof Error ? e.message : String(e));
	}
}

/** A batchexecute reply around one payload, the way Google frames it. */
function reply(rpcId: string, payload: unknown): string {
	const row = JSON.stringify([['wrb.fr', rpcId, JSON.stringify(payload), null, null, null, 'generic'], ['di', 109], ['af.httprm', 109, '1', 4]]);
	return `)]}'\n\n${row.length}\n${row}\n25\n[["e",4,null,null,740]]\n`;
}

const at = (sec: number) => [sec, 153005000];

function turn(rid: string, sec: number, prompt: string, answer: string, extra: { reasoning?: string; drafts?: number } = {}): unknown[] {
	const cand = (id: string, text: string) => {
		const c: unknown[] = [id, [text], [null, null, null, null, [null, null, 7]]];
		if (extra.reasoning) c[37] = [[extra.reasoning]];
		return c;
	};
	const cands = [cand('rc_aaa', answer), ...Array.from({ length: extra.drafts ?? 0 }, (_, i) => cand(`rc_x${i}`, 'other'))];
	const answers: unknown[] = [cands, null, null, 'rc_aaa'];
	answers[21] = '3.6 Flash';
	return [['c_421ec87547ddea3f', rid], null, [[prompt], 1, null, 1, 'cf41b0e0dd7d53e5', 0], answers, at(sec)];
}

/** A vault that is a Map of path -> text, with the calls the save loop makes. */
function fakeVault() {
	const files = new Map<string, string>();
	const folders = new Set<string>();
	const vault = {
		getAbstractFileByPath: (p: string) => (files.has(p) ? Object.assign(new TFile(p, { size: 0 }), { path: p }) : folders.has(p) ? {} : null),
		createFolder: async (p: string) => void folders.add(p),
		create: async (p: string, d: string) => {
			if (files.has(p)) throw new Error('exists');
			files.set(p, d);
		},
		process: async (f: { path: string }, fn: (d: string) => string) => void files.set(f.path, fn(files.get(f.path) ?? '')),
		...readWrite(files),
		getFiles: lookupParts(files).getFiles,
	};
	return { files, vault };
}

/** The save loop Gemini and AI Studio share, on a fake vault. */
async function saveLoop() {
	const { settings } = normalizeSettings({});
	settings.maxChatsPerRun = 2;
	const { files, vault } = fakeVault();
	let renameFails = false;
	const renameFile = async (f: { path: string }, to: string) => {
		if (renameFails) throw new Error('file is locked');
		if (files.has(to)) throw new Error('exists ' + to);
		files.set(to, files.get(f.path)!);
		files.delete(f.path);
	};
	const plugin = { app: { vault, metadataCache: lookupParts(files).metadataCache, fileManager: { processFrontMatter: async () => undefined, renameFile } }, settings, saveSettings: async () => undefined } as never;
	const index: Record<string, IndexEntry> = {};
	const day = (d: number) => `2026-03-${String(d).padStart(2, '0')}T10:00:00.000Z`;
	const chatOf = (item: ListItem, answer: string): GeminiChat => ({ id: item.uuid, title: item.name, createdAt: item.created_at, updatedAt: item.updated_at, turns: [{ rid: 'r1', createdAt: item.created_at, prompt: `Question of ${item.name}`, answer }], raw: [] } as unknown as GeminiChat);
	const items: ListItem[] = [1, 2, 3].map((n) => ({ uuid: `c_${n}`, name: `Chat ${n}`, created_at: day(n), updated_at: day(n) }));
	let reads: string[] = [];
	let answer = 'First answer.';
	const refuse = new Set<string>();
	const read = async (item: ListItem): Promise<Saved | null> => {
		reads.push(item.uuid);
		if (refuse.has(item.uuid)) return null;
		const chat = chatOf(item, answer);
		return { createdAt: chat.createdAt, json: JSON.stringify(chat, null, '\t'), md: (link) => tagAccount(renderGeminiTranscript(chat, link), 'Main') };
	};
	const run = async (list = items, idx = index) => {
		reads = [];
		const r = emptyResult();
		await saveChats(plugin, list, idx, 'G/Chat', 'Raw/G', read, () => undefined, r, { label: 'Gemini chats', fromRaw: geminiFromRaw('Main') });
		return r;
	};
	const notes = () => [...files.keys()].filter((p) => p.endsWith('.md'));

	// Max chats per run: the two newest first, the third left for the next run.
	const r1 = await run();
	expect('loop: two newest saved, one left for next run', r1.newCount === 2 && r1.leftForLater === 1 && reads.join() === 'c_3,c_2' && notes().length === 2, JSON.stringify({ ...r1, reads }));
	const three = index.c_3!;
	expect('loop: note and raw file where the settings say', three.md.startsWith('G/Chat/2026-03-03 Chat 3') && three.json.startsWith('Raw/G/') && files.has(three.md) && files.has(three.json), `${three.md} | ${three.json}`);
	expect('loop: note has the account, the raw link and the text', files.get(three.md)!.includes('account: "Main"') && files.get(three.md)!.includes(`raw: "[[${three.json}]]"`) && files.get(three.md)!.includes('First answer.'), files.get(three.md)!.slice(0, 200));
	const r2 = await run();
	expect('loop: the next run saves the one left over', r2.newCount === 1 && r2.unchanged === 2 && r2.leftForLater === 0 && reads.join() === 'c_1');
	const r3 = await run();
	expect('loop: unchanged chats are not read again', r3.unchanged === 3 && !reads.length && !r3.written.length);

	// A chat that goes on: same note, the earlier raw file kept as a version.
	const rawBefore = files.get(three.json)!;
	answer = 'Second answer.';
	const later = items.map((it) => (it.uuid === 'c_3' ? { ...it, updated_at: day(9) } : it));
	const r4 = await run(later);
	const kept = index.c_3!.versions?.[0]?.files[0] ?? '';
	expect('loop: changed chat keeps its one note', r4.changedCount === 1 && index.c_3!.md === three.md && notes().length === 3 && files.get(three.md)!.includes('Second answer.'), notes().join(', '));
	expect('loop: earlier raw file kept and named in the note', files.get(kept) === rawBefore && files.get(three.md)!.includes('earlier_versions: 1'), kept);

	// A deleted note is written again from its raw file: no request, same name, same text,
	// and it does not use up the per-run limit.
	const noteBefore = files.get(three.md)!;
	files.delete(three.md);
	settings.maxChatsPerRun = 1;
	const r5 = await run(later);
	expect('restore: deleted note rebuilt from the raw file without a request', r5.restored.length === 1 && !reads.length && files.get(three.md) === noteBefore && r5.unchanged === 2 && r5.leftForLater === 0, JSON.stringify({ ...r5, reads }));
	expect('restore: the rebuilt note counts as unedited', index.c_3!.noteHash === noteHash(noteBefore));
	const r5b = await run(later);
	expect('restore: nothing more to do on the next run', r5b.unchanged === 3 && !r5b.restored.length && !reads.length);

	// Raw file gone too, or not readable as this chat: fetched again under the same names.
	files.delete(three.md);
	files.delete(three.json);
	const r6 = await run(later);
	expect('restore: note and raw file gone -> fetched again under the same names', r6.restored.length === 1 && reads.join() === 'c_3' && files.has(three.md) && files.has(three.json));
	files.delete(three.md);
	files.set(three.json, '{"id":"another chat","turns":[]}');
	const r7 = await run(later);
	expect('restore: a raw file of another chat is not used, the chat is fetched', r7.restored.length === 1 && reads.join() === 'c_3' && files.get(three.md)!.includes('Second answer.'));
	files.delete(three.md);
	files.set(three.json, 'not json');
	const r8 = await run(later);
	expect('restore: a damaged raw file is not used, the chat is fetched', r8.restored.length === 1 && reads.join() === 'c_3' && files.get(three.json)!.includes('"turns"'));

	// A chat that cannot be read is named and tried again next run.
	refuse.add('c_4');
	const four: ListItem = { uuid: 'c_4', name: 'Chat 4', created_at: day(4), updated_at: day(4) };
	const r9 = await run([...later, four]);
	expect('loop: unreadable chat named, nothing saved for it', r9.failed.join() === 'Chat 4' && !index.c_4 && r9.newCount === 0);

	// AI Studio: the same loop, its own note text.
	const sIndex: Record<string, IndexEntry> = {};
	const sItem: ListItem = { uuid: 'prompts/abc', name: 'Prompt', created_at: day(5), updated_at: day(5) };
	const sRead = async (item: ListItem): Promise<Saved | null> => {
		reads.push(item.uuid);
		const p: StudioPrompt = { id: item.uuid, title: item.name, updatedAt: item.updated_at, messages: [{ role: 'user', text: 'Studio question' }, { role: 'model', text: 'Studio answer.' }], raw: null };
		return { createdAt: p.updatedAt, json: JSON.stringify(p, null, '\t'), md: (link) => tagAccount(renderStudioTranscript(p, link), 'Main') };
	};
	const sRun = async () => {
		reads = [];
		const r = emptyResult();
		await saveChats(plugin, [sItem], sIndex, 'G/AI Studio', 'Raw/S', sRead, () => undefined, r, { label: 'AI Studio prompts', fromRaw: studioFromRaw('Main') });
		return r;
	};
	const s1 = await sRun();
	const sPath = sIndex['prompts/abc']!.md;
	const sNote = files.get(sPath)!;
	files.delete(sPath);
	const s2 = await sRun();
	expect('AI Studio: saved, then a deleted note rebuilt from the raw file without a request', s1.newCount === 1 && s2.restored.length === 1 && !reads.length && files.get(sPath) === sNote && sNote.includes('Studio answer.'), JSON.stringify({ s1, s2, reads }));

	// Pinned at Google later, then unpinned: only that property changes in the note, no request.
	const pIndex: Record<string, IndexEntry> = {};
	const pins = new Set<string>();
	const pItem: ListItem = { uuid: 'c_pin', name: 'Pin me', created_at: day(6), updated_at: day(6) };
	const pRun = async () => {
		reads = [];
		const r = emptyResult();
		await saveChats(plugin, [pItem], pIndex, 'G/Chat', 'Raw/G', read, () => undefined, r, { label: 'Gemini chats', fromRaw: geminiFromRaw('Main'), flag: { key: 'pinned', of: (it) => pins.has(it.uuid) } });
		return r;
	};
	await pRun();
	const pMd = pIndex.c_pin!.md;
	const unpinned = files.get(pMd)!;
	pins.add('c_pin');
	const p1 = await pRun();
	expect('pinned: a later pin is written into the note without a request', p1.flagChanges === 1 && !reads.length && p1.unchanged === 1 && files.get(pMd)!.includes('\npinned: true\nraw:') && files.get(pMd)!.split('---').slice(2).join('---') === unpinned.split('---').slice(2).join('---'), files.get(pMd)!.slice(0, 200));
	const p2 = await pRun();
	expect('pinned: nothing more to do while it stays pinned', p2.flagChanges === 0 && !reads.length);
	pins.clear();
	const p3 = await pRun();
	expect('pinned: an unpin takes the property out again', p3.flagChanges === 1 && !reads.length && files.get(pMd) === unpinned, files.get(pMd)!.slice(0, 200));

	// A chat that goes on and was unpinned meanwhile must not keep the old property.
	pins.add('c_pin');
	await pRun();
	const laterPin = { ...pItem, updated_at: day(8) };
	pins.clear();
	reads = [];
	const pr = emptyResult();
	await saveChats(plugin, [laterPin], pIndex, 'G/Chat', 'Raw/G', read, () => undefined, pr, { label: 'Gemini chats', fromRaw: geminiFromRaw('Main'), flag: { key: 'pinned', of: (it) => pins.has(it.uuid) } });
	expect('pinned: a chat that changed and was unpinned loses the property', pr.changedCount === 1 && !files.get(pMd)!.split('---')[1]!.includes('pinned'), files.get(pMd)!.split('---')[1]);

	// Renamed at Google (Gemini and AI Studio share this loop): note and raw file take the new title,
	// with or without the chat changing; a note you renamed keeps your name; a failed rename never stops the sync.
	{
		settings.maxChatsPerRun = 0;
		const rIndex: Record<string, IndexEntry> = {};
		const one = (name: string, updated = day(20)): ListItem[] => [{ uuid: 'c_ren', name, created_at: day(20), updated_at: updated }];
		await run(one('Trip ideas'), rIndex);
		const e = () => rIndex.c_ren!;
		const first = e().md;
		expect('rename: first sync remembers the title', e().title === 'Trip ideas' && first === 'G/Chat/2026-03-20 Trip ideas.md', `${e().title} ${first}`);
		const a = await run(one('Trip to Lisbon'), rIndex);
		expect('rename: unchanged chat renamed at Google takes the new name, nothing fetched', !reads.length && e().md === 'G/Chat/2026-03-20 Trip to Lisbon.md' && e().json === 'Raw/G/2026-03-20 Trip to Lisbon.json' && files.has(e().md) && files.has(e().json) && !files.has(first) && (a.renamed ?? []).join() === '2026-03-20 Trip to Lisbon', JSON.stringify({ md: e().md, reads, a }));
		expect('rename: the note links its renamed raw file', files.get(e().md)!.includes('raw: "[[Raw/G/2026-03-20 Trip to Lisbon.json]]"'), files.get(e().md)!.slice(0, 300));
		const b = await run(one('Lisbon in May', day(21)), rIndex);
		expect('rename: a chat renamed and changed keeps one note under the new name', b.changedCount === 1 && e().md === 'G/Chat/2026-03-20 Lisbon in May.md' && files.get(e().md)!.includes('earlier_versions: 1') && (e().versions?.[0]?.files[0] ?? '').startsWith('Raw/G/2026-03-20 Lisbon in May (version '), JSON.stringify(e()));
		renameFails = true;
		const c = await run(one('Porto instead', day(21)), rIndex);
		expect('rename: a failed rename does not stop the sync, is reported and kept for next time', (c.renameFailed ?? []).length === 1 && e().md === 'G/Chat/2026-03-20 Lisbon in May.md' && e().title === 'Lisbon in May', JSON.stringify(c));
		renameFails = false;
		await run(one('Porto instead', day(21)), rIndex);
		expect('rename: tried again at the next sync', e().md === 'G/Chat/2026-03-20 Porto instead.md' && files.has(e().md));
		// You renamed the note yourself: it keeps your name.
		const mine = 'G/Chat/Porto (mine).md';
		files.set(mine, files.get(e().md)!);
		files.delete(e().md);
		e().md = mine;
		const d = await run(one('Faro after all', day(21)), rIndex);
		expect('rename: a note you renamed keeps your name', !(d.renamed ?? []).length && e().md === mine && files.has(mine) && e().title === 'Faro after all');
		for (const p of [...files.keys()].filter((k) => k.includes('Porto') || k.includes('Lisbon'))) files.delete(p);
	}

	// Renamed or moved without a vault rename event (Obsidian Sync shows a rename on another device
	// as a delete plus a new file): found by chat ID before anything is restored, never saved twice.
	settings.maxChatsPerRun = 0;
	const relItems: ListItem[] = Array.from({ length: 12 }, (_, i) => ({ uuid: `m_rel${i}`, name: `Moved ${i}`, created_at: day(i + 1), updated_at: day(i + 1) }));
	const rIndex: Record<string, IndexEntry> = {};
	await run(relItems, rIndex);
	const moveNote = (e: IndexEntry, to: string) => {
		files.set(to, files.get(e.md)!);
		files.delete(e.md);
	};
	const vaultSize = () => [...files.keys()].filter((p) => p !== settings.logPath).length;
	const settled = vaultSize();
	const renamed = Object.values(rIndex).slice(0, 3);
	const oldPaths = renamed.map((e) => e.md);
	renamed.forEach((e, i) => moveNote(e, `G/Chat/Renamed ${i}.md`));
	const rr = await run(relItems, rIndex);
	expect('relink: three notes renamed elsewhere are found by chat ID and relinked, not restored or read', rr.relinked === 3 && !rr.restored.length && !reads.length && vaultSize() === settled && renamed.every((e, i) => e.md === `G/Chat/Renamed ${i}.md`) && oldPaths.every((p) => !files.has(p)), JSON.stringify({ ...rr, reads }));
	await writeLog(plugin, 'Gemini', settings.gemini[0]!, rr);
	const logText = files.get(settings.logPath) ?? '';
	expect('relink: the sync log line counts them', logText.includes('3 found in a new place'), logText.slice(-300));
	const rAgain = await run(relItems, rIndex);
	expect('relink: the next sync has nothing to look for', rAgain.relinked === 0 && !rAgain.restored.length && !reads.length && vaultSize() === settled);
	// Your edited version saved as a copy carries the chat ID too: a deleted note is restored, never relinked to it.
	const edited = Object.values(rIndex)[0]!;
	const editedMd = edited.md;
	const copyPath = editedMd.replace(/\.md$/, ' (my edits 2026-03-20 1000).md');
	files.set(copyPath, files.get(editedMd)!);
	files.delete(editedMd);
	const re = await run(relItems, rIndex);
	expect('relink: a deleted note is restored, never relinked to your "my edits" copy', re.relinked === 0 && re.restored.length === 1 && edited.md === editedMd && files.has(editedMd), JSON.stringify(re));
	files.delete(copyPath);
	const movedAway = Object.values(rIndex).slice(2);
	movedAway.forEach((e) => moveNote(e, `Elsewhere/${e.md.split('/').pop()!}`));
	let movedStop = '';
	let rm = emptyResult();
	try {
		rm = await run(relItems, rIndex);
	} catch (e) {
		movedStop = String(e);
	}
	expect('relink: ten of twelve moved to another folder are all found, the guard does not stop, nothing saved twice', !movedStop && rm.relinked === 10 && !rm.restored.length && !reads.length && vaultSize() === settled && movedAway.every((e) => e.md.startsWith('Elsewhere/')), movedStop || JSON.stringify(rm));

	// Safety stop: many saved chats missing stops before anything is read or written.
	const many: ListItem[] = Array.from({ length: 12 }, (_, i) => ({ uuid: `m_${i}`, name: `Many ${i}`, created_at: day(i + 1), updated_at: day(i + 1) }));
	const mIndex: Record<string, IndexEntry> = {};
	await run(many, mIndex);
	for (const e of Object.values(mIndex).slice(0, 9)) files.delete(e.md);
	const few = await run(many, mIndex);
	expect('guard: nine missing notes are still restored', few.restored.length === 9);
	for (const e of Object.values(mIndex).slice(0, 10)) files.delete(e.md);
	const count = files.size;
	let stop = '';
	try {
		await run(many, mIndex);
	} catch (e) {
		stop = e instanceof MassMissingError ? e.message : `other: ${String(e)}`;
	}
	expect('guard: ten of twelve missing stops the sync, nothing read or written', stop.startsWith('10 of 12 saved Gemini chats are not in this vault') && stop.includes('looked for by chat ID') && stop.includes('still syncing') && !reads.length && files.size === count, stop);
}

// --- quick list for Gemini and AI Studio (quick-list.ts) ---------------------------------

type GeminiCalls = { call: (rpcId: string, args: unknown[]) => Promise<unknown> };
type StudioCalls = { call: (method: string, body: unknown[]) => Promise<unknown> };
type Bare<T> = new (page: unknown, source: unknown) => T;

async function quickLists() {
	const none = async () => undefined;
	const sec = (dayNo: number) => 1767225600 + dayNo * 86400; // 2026-01-01 plus days
	const gid = (n: number) => `c_${n.toString(16).padStart(8, '0')}`;
	const sid = (n: number) => `prompts/quick-list-${String(n).padStart(4, '0')}`;

	// Gemini as Google hands it out: two pinned chats in a list of their own, 120 others, newest activity first, 50 a page.
	let pinned = [{ id: gid(901), at: 20 }, { id: gid(902), at: 10 }];
	let rest = Array.from({ length: 120 }, (_, i) => ({ id: gid(120 - i), at: 120 - i }));
	let gCalls: string[] = [];
	const gemini = new (GeminiApi as unknown as Bare<GeminiApi>)(null, null);
	(gemini as unknown as GeminiCalls).call = async (_rpc, args) => {
		const isPinned = (args[2] as number[])[0] === 1;
		const from = args[1] ? Number(args[1]) : 0;
		const rows = isPinned ? pinned : rest;
		gCalls.push(`${isPinned ? 'pinned' : 'rest'}@${from}`);
		return [null, from + 50 < rows.length ? String(from + 50) : null, rows.slice(from, from + 50).map((r) => [r.id, `Chat ${r.id}`, null, null, null, [sec(r.at), 0]])];
	};
	const g: ListHolder = {};
	const readG = async (fileGone = false, now = 1_000_000) => {
		gCalls = [];
		const r = await readList(g, { scope: 'chats', fileGone, now, wholeSecond: true }, (settled) => gemini.listChats(none, () => undefined, settled));
		return { ...r, items: r.rows.map((row) => ({ ...row.item, pinned: row.archived !== false })) };
	};
	const g1 = await readG();
	expect('Gemini quick list: the first read takes every page of both lists and remembers them', gCalls.join() === 'pinned@0,rest@0,rest@50,rest@100' && !g1.quick && g1.changed && g1.items.length === 122 && g.listCatalog!.ordered && g.listCatalog!.fullAt === 1_000_000, gCalls.join());
	expect('Gemini quick list: pinned chats are still marked', g1.items.filter((it) => it.pinned).map((it) => it.uuid).join() === `${gid(901)},${gid(902)}`);
	const g2 = await readG();
	expect('Gemini quick list: nothing new, one page of each list, every chat still there', gCalls.join() === 'pinned@0,rest@0' && g2.quick && !g2.changed && g2.items.length === 122 && g2.items.filter((it) => it.pinned).length === 2, gCalls.join());

	// An old chat (third page) goes on: Google moves it to the top.
	const old = rest.splice(110, 1)[0]!;
	rest.unshift({ id: old.id, at: 200 });
	const g3 = await readG();
	expect('Gemini quick list: an old chat that goes on is found; reading stops one page later', gCalls.join() === 'pinned@0,rest@0,rest@50' && g3.changed && g3.items.length === 122 && g3.items[2]!.uuid === old.id && g3.items[2]!.updated_at === new Date(sec(200) * 1000).toISOString(), gCalls.join());

	// Unpinned on gemini.google.com: the chat leaves the short pinned list. That shows at once.
	pinned = pinned.filter((p) => p.id !== gid(902));
	rest.splice(115, 0, { id: gid(902), at: 10 });
	const g4 = await readG();
	expect('Gemini quick list: an unpinned chat is known at the same sync, without a full read', gCalls.join() === 'pinned@0,rest@0' && g4.changed && g4.items.length === 122 && g4.items.find((it) => it.uuid === gid(902))!.pinned === false && g4.items.find((it) => it.uuid === gid(901))!.pinned === true, gCalls.join());
	// Pinned on gemini.google.com: the chat shows up in the pinned list.
	pinned.push({ id: gid(5), at: 5 });
	rest = rest.filter((r) => r.id !== gid(5));
	const g5 = await readG();
	expect('Gemini quick list: a newly pinned chat is marked at the same sync', g5.items.find((it) => it.uuid === gid(5))!.pinned === true && g5.items.length === 122 && g5.changed, gCalls.join());

	const g6 = await readG(true);
	expect('Gemini quick list: a missing note or raw file means a full read', gCalls.length === 4 && !g6.quick, gCalls.join());
	expect('Gemini quick list: a failed run means a full read next time, a second failure changes nothing more', listFailed(g) && !listFailed(g) && g.listCatalog!.stale === true);
	await readG();
	expect('Gemini quick list: that full read clears the mark', gCalls.length === 4 && g.listCatalog!.stale === undefined);
	await readG(false, 1_000_000 + FULL_LIST_EVERY);
	expect('Gemini quick list: after a week the whole list is read again', gCalls.length === 4 && g.listCatalog!.fullAt === 1_000_000 + FULL_LIST_EVERY);
	expect('Gemini quick list: nothing remembered, nothing to mark', !listFailed({}));

	// A list that is not newest first is read whole every time.
	const swap = rest[60]!;
	rest[60] = rest[61]!;
	rest[61] = swap;
	g.listCatalog!.fullAt = 0;
	await readG();
	await readG();
	expect('Gemini quick list: a list in another order is never cut short', gCalls.length === 4 && !g.listCatalog!.ordered);

	// AI Studio: one list, 100 prompts a page.
	const prompts = Array.from({ length: 230 }, (_, i) => ({ id: sid(230 - i), at: 230 - i }));
	let sCalls: string[] = [];
	const studio = new (StudioApi as unknown as Bare<StudioApi>)(null, null);
	(studio as unknown as StudioCalls).call = async (_method, body) => {
		const from = body[1] ? Number(body[1]) : 0;
		sCalls.push(String(from));
		const rows = prompts.slice(from, from + 100).map((p) => [p.id, null, null, null, [`Prompt ${p.at}`, null, null, null, [[String(sec(p.at)), 0]]]]);
		return from + 100 < prompts.length ? [rows, String(from + 100)] : [rows];
	};
	const st: ListHolder = {};
	const readS = async (fileGone = false) => {
		sCalls = [];
		return readList(st, { scope: 'prompts', fileGone, now: 1_000_000 }, (settled) => studio.listPrompts(none, () => undefined, (page) => settled(page, false)));
	};
	const s1 = await readS();
	expect('AI Studio quick list: the first read takes every page', sCalls.join() === '0,100,200' && !s1.quick && s1.rows.length === 230 && st.listCatalog!.ordered, sCalls.join());
	const s2 = await readS();
	expect('AI Studio quick list: nothing new, one page, every prompt still there', sCalls.join() === '0' && s2.quick && s2.rows.length === 230 && !s2.changed, sCalls.join());
	prompts.unshift({ id: sid(999), at: 300 });
	const s3 = await readS();
	expect('AI Studio quick list: a new prompt is found and the list is one longer', sCalls.join() === '0,100' && s3.rows.length === 231 && s3.rows[0]!.item.uuid === sid(999) && s3.rows[0]!.item.name === 'Prompt 300', sCalls.join());
	await readS(true);
	expect('AI Studio quick list: a missing note or raw file means a full read', sCalls.join() === '0,100,200');

	// What counts as a missing file.
	const { files, vault } = fakeVault();
	const app = { vault } as never;
	const entry = { updated_at: 'x', json: 'Raw/a.json', md: 'G/a.md', synced: 'x' } as IndexEntry;
	files.set('Raw/a.json', '{}');
	files.set('G/a.md', 'note');
	expect('file gone: both files there', !fileGone(app, { a: entry }) && !fileGone(app, {}));
	files.delete('G/a.md');
	expect('file gone: a deleted note', fileGone(app, { a: entry }));
	files.set('G/a.md', 'note');
	files.delete('Raw/a.json');
	expect('file gone: a deleted raw file', fileGone(app, { a: entry }));
}

/** Text shown as written (note-text.ts), with Gemini's picture tags still turned into links. */
function textAsWritten() {
	const turn = { rid: 'r1', createdAt: '2026-03-01T10:00:00.000Z', prompt: TRAP_TEXT, answer: `${TRAP_TEXT}\n\n<Image alt="A red car" src="image_agent_tag_1"/>\n\nhttp://googleusercontent.com/image_generation_content/0`, reasoning: 'Weigh <div> and $5', images: [], generated: [] };
	const chat = { id: 'c_1', title: 'T', createdAt: '2026-03-01T10:00:00.000Z', updatedAt: '2026-03-01T10:00:00.000Z', turns: [turn] } as unknown as GeminiChat;
	const md = renderGeminiTranscript(chat, 'x.json');
	for (const part of md.split(/\n## (?:You|Gemini)/).slice(1)) for (const [label, ok] of trapChecks(part)) expect(`gemini text as written: ${label}`, ok, ok ? '' : part);
	expect('gemini text as written: picture tags still become links', md.includes('*(Image: A red car, not saved)*') && !md.includes('<Image') && md.includes('*(Generated image, not saved)*'), md);
	expect('gemini text as written: reasoning too', md.includes('> Weigh \\<div> and \\$5'), md);
	const prompt = { id: 'prompts/x', updatedAt: '2026-03-01T10:00:00.000Z', messages: [
		{ role: 'user', text: TRAP_TEXT },
		{ role: 'model', text: 'Think <b> $1', thought: true },
		{ role: 'model', text: TRAP_TEXT },
		{ role: 'model', text: '', code: { language: 'python', text: 'print("<x> $5")' } },
	] } as unknown as StudioPrompt;
	const smd = renderStudioTranscript(prompt, 'x.json');
	for (const part of smd.split(/\n## (?:You|Model)/).slice(1)) for (const [label, ok] of trapChecks(part)) expect(`ai studio text as written: ${label}`, ok, ok ? '' : part);
	expect('ai studio text as written: thinking too, the code it ran untouched', smd.includes('> Think \\<b> \\$1') && smd.includes('print("<x> $5")'), smd);
}

function reasoningSwitch() {
	const turn = { rid: 'r1', createdAt: '2026-03-01T10:00:00.000Z', prompt: 'Q', answer: 'A', reasoning: 'Deep thoughts.', images: [], generated: [] };
	const chat = { id: 'c_1', title: 'T', createdAt: '2026-03-01T10:00:00.000Z', updatedAt: '2026-03-01T10:00:00.000Z', turns: [turn] } as unknown as GeminiChat;
	expect('reasoning switch: Gemini shows reasoning by default', renderGeminiTranscript(chat, 'x.json').includes('Deep thoughts.'));
	expect('reasoning switch: Gemini off leaves it out, the answer stays', !renderGeminiTranscript(chat, 'x.json', false).includes('Deep thoughts.') && renderGeminiTranscript(chat, 'x.json', false).includes('\nA'));
	const prompt = { id: 'prompts/x', updatedAt: '2026-03-01T10:00:00.000Z', messages: [{ role: 'model', text: 'Hmm, thinking.', thought: true }, { role: 'model', text: 'Answer.' }] } as unknown as StudioPrompt;
	expect('reasoning switch: AI Studio thinking shown by default, left out when off', renderStudioTranscript(prompt, 'x.json').includes('Hmm, thinking.') && !renderStudioTranscript(prompt, 'x.json', false).includes('Hmm, thinking.') && renderStudioTranscript(prompt, 'x.json', false).includes('Answer.'));
	expect('reasoning switch: missing setting means on', normalizeSettings({}).settings.gemini[0]!.web.showReasoning !== false && normalizeSettings({}).settings.lumo[0]!.web.showReasoning !== false);
}

/**
 * #130: Google refuses a later page of the chat list ("Couldn't load conversation. Try again. (1096)",
 * seen around page 20). The real listChats and call(), on a fake page that answers like Google.
 */
async function listRefused() {
	await initErrorLog({} as never, undefined, 'test');
	const none = async () => undefined;
	const gid = (n: number) => `c_${n.toString(16).padStart(8, '0')}`;
	const refusal = `)]}'\n\n1\n${JSON.stringify([['wrb.fr', 'MaZiqc', null, null, null, [5, null, [['type.googleapis.com/assistant.boq.bard.application.BardErrorInfo', [1096, null, "Couldn't load conversation. Try again. (1096)"]]]], 'generic']])}\n`;
	const pinnedRows = Array.from({ length: 60 }, (_, i) => gid(900 + i));
	const restRows = Array.from({ length: 120 }, (_, i) => gid(120 - i));
	let refuse = (_pinned: boolean, _from: number): boolean => false;
	const page = {
		close: () => undefined,
		call: async (req: { body: string }) => {
			const args = JSON.parse((JSON.parse(new URLSearchParams(req.body).get('f.req')!) as string[][][])[0]![0]![1]!) as unknown[];
			const pinned = (args[2] as number[])[0] === 1;
			const from = args[1] ? Number(args[1]) : 0;
			if (refuse(pinned, from)) return { status: 200, text: refusal, headers: {} };
			const rows = pinned ? pinnedRows : restRows;
			const next = from + 50 < rows.length ? String(from + 50) : null;
			return { status: 200, text: reply('MaZiqc', [null, next, rows.slice(from, from + 50).map((id, i) => [id, `Chat ${id}`, null, null, null, at(1767225600 + 100_000 - from - i)])]), headers: {} };
		},
	};
	const source = { provider: 'gemini', accountId: 'list-refused' } as const;
	const api = new (GeminiApi as unknown as new (page: unknown, source: unknown) => GeminiApi)(page, source);

	refuse = (pinned, from) => !pinned && from === 100;
	const items = await api.listChats(none, () => undefined);
	expect('list refused (#130): a later page of the list refused keeps the chats read so far and says where it stopped', items.length === 160 && api.listCut?.page === 5 && api.listCut.message.includes('(1096)'), JSON.stringify(api.listCut));
	expect('list refused (#130): Google\'s refusal is in the Error logs tab, with its code', errorEntries(source).some((e) => e.message.includes('MaZiqc') && e.message.includes('code 1096') && e.status === 200));

	refuse = () => false;
	const whole = await api.listChats(none, () => undefined);
	expect('list refused (#130): the next whole read forgets the earlier cut', whole.length === 180 && api.listCut === null);

	for (const [what, rule] of [['the first page of the list', (p: boolean, f: number) => !p && f === 0], ['a later page of the pinned list', (p: boolean, f: number) => p && f === 50]] as const) {
		refuse = rule;
		let stopped: unknown = null;
		try { await api.listChats(none, () => undefined); } catch (e) { stopped = e; }
		expect(`list refused (#130): ${what} refused still stops, naming the page`, stopped instanceof GeminiError && stopped.code === 1096 && /chat list page \d+$/.test(stopped.message), stopped instanceof Error ? stopped.message : String(stopped));
	}
}

/** Pictures Gemini made: saved beside the chat, shown in the note (pictureUrl, chatPictures, saveChats). */
async function geminiPictures() {
	const G = 'https://lh3.googleusercontent.com';
	expect('pictures: a Gemini picture address becomes its full size', pictureUrl(`${G}/gg/AbC-d_9=s1408-rw?alr=yes`) === `${G}/gg/AbC-d_9=s0` && pictureUrl(`${G}/rd-gg/XyZ`) === `${G}/rd-gg/XyZ=s0`);
	expect('pictures: any other address is refused', [`${G}/a/AbC`, 'https://evil.example/gg/AbC', 'http://lh3.googleusercontent.com/gg/AbC', `${G}/gg/a/b`, 'not a url'].every((u) => pictureUrl(u) === null));
	expect('pictures: the Browser link allows only those addresses, as pictures', isLinkImage(`${G}/gg/AbC=s0`) && isLinkImage(`${G}/rd-gg/AbC`) && !isLinkImage(`${G}/a/AbC`) && !isLinkImage('https://gemini.google.com/app') && !isLinkTarget(`${G}/gg/AbC`));
	const chat = { id: 'c_9', title: 'Brains', createdAt: '2026-03-01T10:00:00.000Z', updatedAt: '2026-03-01T10:00:00.000Z', turns: [
		{ rid: 'r1', createdAt: '2026-03-01T10:00:00.000Z', prompt: 'Draw', answer: 'Here: http://googleusercontent.com/image_generation_content/0', generated: [{ placeholder: 'http://googleusercontent.com/image_generation_content/0', url: `${G}/gg/One=s1408` }] },
		{ rid: 'r2', createdAt: '2026-03-01T10:01:00.000Z', prompt: 'Again', answer: 'http://googleusercontent.com/image_generation_content/1', generated: [{ placeholder: 'http://googleusercontent.com/image_generation_content/1', url: `${G}/rd-gg/Two=s1408` }] },
	] } as unknown as GeminiChat;
	expect('pictures: one name per picture, by turn', chatPictures(chat).map((p) => p.name).join() === 'Gemini picture 1-1,Gemini picture 2-1');
	const { settings } = normalizeSettings({});
	const { files, vault } = fakeVault();
	const plugin = { app: { vault, metadataCache: lookupParts(files).metadataCache, fileManager: { processFrontMatter: async () => undefined } }, settings, saveSettings: async () => undefined } as never;
	const index: Record<string, IndexEntry> = {};
	const item: ListItem = { uuid: 'c_9', name: 'Brains', created_at: chat.createdAt, updated_at: chat.updatedAt };
	const read = async (): Promise<Saved> => ({ createdAt: chat.createdAt, json: '{}', md: (link, pics) => renderGeminiTranscript(chat, link, true, pics), pictures: chatPictures(chat) });
	const asked: string[] = [];
	let refuse = false;
	const fetchPic = async (url: string) => (asked.push(url), refuse && url.includes('Two') ? null : { bytes: new Uint8Array([1, 2, 3]).buffer, type: url.includes('Two') ? 'image/jpeg' : 'image/png' });
	refuse = true;
	const r1 = emptyResult();
	await saveChats(plugin, [item], index, 'G/Chat', 'Raw/G', read, () => undefined, r1, { label: 'Gemini chats', fromRaw: geminiFromRaw('Main'), pictures: fetchPic });
	const note = files.get(index.c_9!.md) ?? '';
	const dir = 'G/Chat/Attachments/2026-03-01 Brains';
	expect('pictures: a picture is saved beside the chat and shown in the note', files.has(`${dir}/Gemini picture 1-1.png`) && note.includes(`![[${dir}/Gemini picture 1-1.png]]`) && r1.picturesSaved === 1, [...files.keys()].join(' | '));
	expect('pictures: one that cannot be fetched keeps its link and is counted', note.includes(`[view](<${G}/rd-gg/Two=s1408>)`) && r1.picturesSkipped === 1);
	refuse = false;
	asked.length = 0;
	const later = { ...item, updated_at: '2026-03-02T10:00:00.000Z' };
	const r2 = emptyResult();
	await saveChats(plugin, [later], index, 'G/Chat', 'Raw/G', read, () => undefined, r2, { label: 'Gemini chats', fromRaw: geminiFromRaw('Main'), pictures: fetchPic });
	expect('pictures: next time a saved one is not fetched again, the missing one is', asked.join() === `${G}/rd-gg/Two=s1408` && files.has(`${dir}/Gemini picture 2-1.jpg`) && r2.picturesSaved === 1, asked.join());
	asked.length = 0;
	const r3 = emptyResult();
	await saveChats(plugin, [{ ...later, updated_at: '2026-03-03T10:00:00.000Z' }], index, 'G/Chat', 'Raw/G', read, () => undefined, r3, { label: 'Gemini chats', fromRaw: geminiFromRaw('Main') });
	expect('pictures: with the switch off nothing is fetched and the links stay', !asked.length && (files.get(index.c_9!.md) ?? '').includes(`[view](<${G}/gg/One=s1408>)`));
	expect('pictures: the switch is on unless turned off', normalizeSettings({}).settings.gemini[0]!.web.downloadFiles !== false);
}

/** AI Studio code execution: the code, its output and the pictures it drew (made-up prompt in the live shape of 2026-11-27). */
function studioCode() {
	const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]).toString('base64');
	const chunk = (fields: Record<number, unknown>) => { const c: unknown[] = new Array(33).fill(null); for (const [k, v] of Object.entries(fields)) c[Number(k)] = v; return c; };
	const meta = ['Cars', null, null, null, [['1788164186', 0]]];
	const rows = [
		chunk({ 0: 'Compare the cars', 8: 'user' }),
		chunk({ 0: 'Thinking it over', 8: 'model', 19: 1 }),
		chunk({ 8: 'model', 10: [1, 'print("hi")\nplot()'] }),
		chunk({ 8: 'model', 11: [1, 'hi\n'] }),
		chunk({ 8: 'model', 12: ['image/png', png] }),
		chunk({ 8: 'model', 12: ['image/png', png] }),
		chunk({ 8: 'model', 11: [1] }),
		chunk({ 0: 'Here is the answer.', 8: 'model' }),
	];
	const payload = [['prompts/code-test-0001', null, null, [null, null, 'gemini-4'], meta, null, null, null, null, null, null, null, null, [rows]]];
	const p = readPrompt(payload, 'prompts/code-test-0001');
	expect('AI Studio code: the code, its output and the picture are read', p.messages[2]!.code?.text === 'print("hi")\nplot()' && p.messages[2]!.code?.language === 'python' && p.messages[3]!.codeResult === 'hi\n' && p.messages[4]!.picture?.type === 'image/png' && p.messages[6]!.codeResult === '');
	const pics = studioPictures(p);
	expect('AI Studio code: a picture sent twice in a row is one picture', pics.length === 1 && pics[0]!.name === 'AI Studio picture 1' && pics[0]!.url === 'studio:prompts/code-test-0001#4');
	const bytes = studioPictureBytes(p.raw, 4);
	expect('AI Studio code: the picture\'s bytes come from the prompt itself', !!bytes && bytes[0] === 0x89 && bytes.length === 11 && studioPictureBytes(p.raw, 2) === null);
	const md = renderStudioTranscript(p, 'x.json', true, new Map([[pics[0]!.url, 'S/Attachments/Cars/AI Studio picture 1.png']]));
	expect('AI Studio code: the model turn keeps one heading for its code, output, picture and answer', (md.match(/^## Model/gm) ?? []).length === 1 && (md.match(/^## You/gm) ?? []).length === 1, md);
	expect('AI Studio code: code and output folded, the picture shown once, empty output left out', md.includes('> [!note]- Code (python)') && md.includes('```python') && md.includes('> [!note]- Code output') && (md.match(/!\[\[S\/Attachments\/Cars\/AI Studio picture 1\.png\]\]/g) ?? []).length === 1 && !md.includes('(no text)') && md.includes('Here is the answer.'), md);
	expect('AI Studio code: a picture not saved says so', renderStudioTranscript(p, 'x.json').includes('*(Picture, not saved)*'));
}

async function main() {
	// --- batchexecute framing --------------------------------------------------
	const list = [null, 'next-token', [['c_238ce75d1feb162e', 'Website review', null, null, null, at(1788451602)], ['c_421ec87547ddea3f', '', null, null, null, at(1788426966)]]];
	const payload = batchPayload(reply('MaZiqc', list), 'MaZiqc');
	expect('payload found in reply', JSON.stringify(payload) === JSON.stringify(list));
	throws('other rpc missing', () => batchPayload(reply('MaZiqc', list), 'hNvQHb'), ShapeError);
	throws('odd start refused', () => batchPayload('<html>', 'MaZiqc'), ShapeError);
	const err = `)]}'\n\n1\n${JSON.stringify([['wrb.fr', 'hNvQHb', null, null, null, [5, null, [['type.googleapis.com/assistant.boq.bard.application.BardErrorInfo', [1167, null, "Couldn't load conversation. (1167)"]]]], 'generic']])}\n`;
	try {
		batchPayload(err, 'hNvQHb');
		expect('error reply throws', false);
	} catch (e) {
		expect('error reply is a GeminiError with its code', e instanceof GeminiError && e.code === 1167);
	}

	// --- chat list ---------------------------------------------------------------
	const page = readListPage(payload, false);
	expect('list items', page.items.length === 2 && page.next === 'next-token');
	expect('list time from seconds', page.items[0]!.updated_at === new Date(1788451602153).toISOString());
	expect('empty title becomes Untitled', page.items[1]!.name === 'Untitled');
	expect('last page has no cursor', readListPage([null, null, []], true).next === null);
	throws('odd chat ID refused', () => readListPage([null, null, [['../x', 't', null, null, null, at(1)]]], false), ShapeError);

	// --- a chat -------------------------------------------------------------------
	const newestFirst = [turn('r_3', 300, 'third', 'C', { reasoning: 'thinking it over', drafts: 2 }), turn('r_2', 200, 'second', 'B'), turn('r_1', 100, 'first', 'A')];
	const chatPage = readChatPage([newestFirst, 'older']);
	expect('chat page', chatPage.turns.length === 3 && chatPage.next === 'older');
	const t = readTurn(newestFirst[0]!, 0);
	{
		// The pages an answer is based on (issue #119): candidate [2][1][i][2][0] = [url, title, …].
		const src = structuredClone(newestFirst[0]!) as unknown[];
		const cand = ((src[3] as unknown[])[0] as unknown[][]).find((c) => c[0] === (src[3] as unknown[])[3]) ?? ((src[3] as unknown[])[0] as unknown[][])[0]!;
		const row = (url: string, title: string) => [['x'], [1], [[url, title, 'thumb', 'snippet']], 's'];
		cand[2] = [null, [row('https://a.example/1', 'Page A'), row('https://a.example/1', 'Again'), row('javascript:1', 'Bad')]];
		const st = readTurn(src as never, 0);
		expect('sources read from the answer, each once', JSON.stringify(st.sources) === JSON.stringify([{ title: 'Page A', url: 'https://a.example/1' }]), JSON.stringify(st.sources));
		const sn = renderGeminiTranscript({ ...buildChat({ ...page.items[1]!, pinned: true }, newestFirst), turns: [st] }, 'x.json');
		expect('sources listed folded in the note', sn.includes('> [!info]- Sources (1)\n> - [Page A](<https://a.example/1>)'), sn);
		// Canvas files, pictures named by their tag, code-made files and drawings (seen 2026-12-02).
		const rich = structuredClone(newestFirst[0]!) as unknown[];
		const rc = ((rich[3] as unknown[])[0] as unknown[][]).find((c) => c[0] === (rich[3] as unknown[])[3]) ?? ((rich[3] as unknown[])[0] as unknown[][])[0]!;
		const svg = '<svg width="40" height="10" viewBox="0 0 40 10" xmlns="[http://www.w3.org/2000/svg](http://www.w3.org/2000/svg)"><rect width="4" height="4"/></svg>';
		rc[1] = [`Canvas:\n\nhttp://googleusercontent.com/immersive_entry_chip/0\n\n${svg}\n\n<Image alt="a" caption="Circle" src="image_generation_content/77"/>\n\n\`\`\`xml\n<svg>code</svg>\n\`\`\`\n\n* [sample.csv](file-tag:code-generated-file-1)`];
		rc[30] = [['c_1_index.html', null, 'Slider', null, '```html\n<b>hi</b>\n```', null, null, null, null, 'index.html']];
		const extra: unknown[] = [];
		extra[8] = [[[[null, null, null, [null, 1, 'x.jpg', 'https://lh3.googleusercontent.com/gg/abc']], ['http://googleusercontent.com/image_generation_content/77']]]];
		extra[57] = [[['http://googleusercontent.com/immersive_entry_chip/0'], 'c_1_index.html', null, 'Slider']];
		rc[12] = [null, null, null, extra];
		const rt = readTurn(rich as never, 0);
		const richChat = { ...buildChat({ ...page.items[1]!, pinned: true }, newestFirst), turns: [rt] };
		const pics = chatPictures(richChat);
		expect('canvas file, drawing and picture are to be saved', JSON.stringify(pics.map((p) => p.name)) === JSON.stringify(['Gemini picture 1-1', 'index.html', 'Drawing 1.svg']) && pics[1]!.text === '<b>hi</b>' && pics[2]!.text!.includes('xmlns="http://www.w3.org/2000/svg"') && !pics[2]!.text!.includes('[http'), JSON.stringify(pics));
		const rn = renderGeminiTranscript(richChat, 'x.json', true, new Map(pics.map((p) => [p.url, `A/${p.name}${p.text === undefined ? '.jpg' : ''}`])));
		expect('canvas file linked, drawing and picture shown, code left alone', rn.includes('📎 [[A/index.html|index.html]]') && rn.includes('![[A/Drawing 1.svg]]') && rn.includes('![[A/Gemini picture 1-1.jpg]]') && rn.includes('<svg>code</svg>') && rn.includes('📎 sample.csv *(not saved)*'), rn);
		const bare = renderGeminiTranscript(richChat, 'x.json');
		expect('not saved: canvas file and drawing named', bare.includes('📎 index.html *(not saved)*') && bare.includes('*(Drawing, not saved)*') && !bare.includes('immersive_entry_chip'), bare);
		const drawn = { id: 'prompts/x', title: 'T', updatedAt: '2026-11-10T10:00:00Z', messages: [{ role: 'user' as const, text: 'Q' }, { role: 'model' as const, text: 'Hmm', thought: true }, { role: 'model' as const, text: `Here ${svg}` }], raw: [] };
		const dp = studioPictures(drawn);
		const ds = renderStudioTranscript(drawn, 'x.json', true, new Map(dp.map((p) => [p.url, `A/${p.name}`])));
		expect('studio drawing saved and shown', dp.length === 1 && dp[0]!.name === 'Drawing 1.svg' && ds.includes('![[A/Drawing 1.svg]]'), ds);
		expect('studio thinking sits under the model, not under your message', ds.indexOf('## Model') < ds.indexOf('[!note]- Thinking'), ds);
		const studio = renderStudioTranscript({ id: 'prompts/x', title: 'T', updatedAt: '2026-11-10T10:00:00Z', messages: [{ role: 'model', text: 'Answer', sources: [{ title: 'S', url: 'https://s.example/' }] }], raw: [] }, 'x.json');
		expect('studio sources listed folded in the note', studio.includes('Answer\n\n> [!info]- Sources (1)\n> - [S](<https://s.example/>)'), studio);
	}
	expect('turn fields', t.id === 'r_3' && t.prompt === 'third' && t.answer === 'C' && t.model === '3.6 Flash');
	expect('turn reasoning and drafts', t.reasoning === 'thinking it over' && t.otherDrafts === 2);
	throws('turn without prompt refused', () => readTurn([['c_1', 'r_1'], null, [[null]], [[]], at(1)], 0), ShapeError);
	const item = { ...page.items[1]!, pinned: true };
	const chat = buildChat(item, newestFirst);
	expect('chat oldest first', chat.turns.map((x) => x.prompt).join(',') === 'first,second,third');
	expect('chat created from first turn', chat.createdAt === new Date(100153).toISOString());
	expect('raw rows kept', chat.raw.length === 3);
	const md = renderGeminiTranscript(chat, 'x.json');
	expect('transcript front matter', md.includes('pinned: true') && md.includes('raw: "[[x.json]]"'));
	expect('transcript order', md.indexOf('first') < md.indexOf('second') && md.indexOf('second') < md.indexOf('third'));
	expect('transcript reasoning callout', md.includes('> [!note]- Reasoning') && md.includes('2 other drafts'));

	// --- pictures in answers ------------------------------------------------------------
	const pic: unknown[] = ['rc_aaa', ['See <Image alt="Tabs" caption="Tabs at the bottom" src="image_agent_tag_123"/> and <Image src="image_agent_tag_999"/>.']];
	pic[12] = [null, [[[['https://example.com/a.png'], null, 979, 667], [['https://example.com/page'], 'Title', 7, null, null, 'MageComp'], null, [['https://thumb']], null, null, null, ['http://googleusercontent.com/image_agent_tag_123']]]];
	const withPic = turn('r_9', 900, 'q', 'x');
	(withPic[3] as unknown[][])[0] = [pic];
	const pt = readTurn(withPic, 0);
	expect('picture read', pt.images?.length === 1 && pt.images[0]!.url === 'https://example.com/a.png' && pt.images[0]!.site === 'MageComp');
	const shown = imagesAsLinks(pt.answer, pt.images);
	expect('picture becomes a link', shown.includes('*(Image: Tabs at the bottom, [view](<https://example.com/a.png>), from [MageComp](<https://example.com/page>))*'), shown);
	expect('unknown picture marked not saved', shown.includes('*(Image: picture, not saved)*') && !shown.includes('<Image'));

	// --- pictures Gemini made (seen 2026-11-26) ------------------------------------------
	const P1 = 'http://googleusercontent.com/image_generation_content/0_1083';
	const LH3 = 'https://lh3.googleusercontent.com/gg/AAAA-generated';
	const made: unknown[] = ['rc_bbb', [`Here is the apple:\n\n${P1}\n\nand http://googleusercontent.com/image_generation_content/7\n`]];
	made[12] = [];
	(made[12] as unknown[])[7] = [[
		[[null, null, null, [null, 1, 'name.jpeg', LH3, null, 'x', null, null, null, [1, 2]]], [P1], null, [24]],
		[[null, null, null, [null, 1, 'bad', 'javascript:alert(1)']], ['http://googleusercontent.com/image_generation_content/9']],
		[[null], ['not a placeholder']],
	]];
	const withMade = turn('r_8', 800, 'draw', 'x');
	(withMade[3] as unknown[][])[0] = [made];
	const mt = readTurn(withMade, 0);
	expect('made picture read', mt.generated?.length === 2 && mt.generated[0]!.url === LH3 && mt.generated[1]!.url === undefined, JSON.stringify(mt.generated));
	const madeShown = generatedAsLinks(mt.answer, mt.generated);
	expect('made picture becomes a link', madeShown.includes(`*(Generated image, [view](<${LH3}>), opens while signed in to Google)*`) && !madeShown.includes(P1), madeShown);
	expect('made picture without address marked not saved', madeShown.includes('*(Generated image, not saved)*') && !madeShown.includes('image_generation_content'), madeShown);
	const madeMd = renderGeminiTranscript({ ...chat, turns: [mt] }, 'x.json');
	expect('transcript shows the made picture', madeMd.includes(`[view](<${LH3}>)`) && !madeMd.includes('image_generation_content'));

	// --- AI Studio ------------------------------------------------------------------
	const meta = ['AI Optimization for Agriland', null, ['Owner', 1, 'photo'], null, [['1788164186', 894000000], ['Owner', 1, 'photo']], [1, 1, 1]];
	const plist = readPromptList([[['prompts/18msBc92magVZWdNSZgB8qJA4JIS3ExgK', null, null, null, meta]]]);
	expect('prompt list', plist.items.length === 1 && plist.next === null && plist.items[0]!.name === 'AI Optimization for Agriland');
	expect('prompt time', plist.items[0]!.updated_at === new Date(1788164186894).toISOString());
	expect('prompt file ID', promptFileId('prompts/18msBc92magVZWdNSZgB8qJA4JIS3ExgK') === '18msBc92magVZWdNSZgB8qJA4JIS3ExgK');
	throws('odd prompt ID refused', () => promptFileId('prompts/../../x'), ShapeError);
	const chunk = (text: string, role: string, thought = false) => {
		const c: unknown[] = [text];
		c[8] = role;
		c[18] = 24;
		if (thought) c[19] = 1;
		c[32] = ['1788163821', 851000000];
		return c;
	};
	const p: unknown[] = ['prompts/18msBc92magVZWdNSZgB8qJA4JIS3ExgK', null, null, [1, null, 'models/gemini-3-pro'], meta];
	p[12] = ['Be brief.'];
	p[13] = [[chunk('Question?', 'user'), chunk('Let me think', 'model', true), chunk('Answer.', 'model')]];
	const prompt = readPrompt([p], 'prompts/18msBc92magVZWdNSZgB8qJA4JIS3ExgK');
	expect('prompt messages', prompt.messages.length === 3 && prompt.messages[1]!.thought === true && prompt.messages[2]!.text === 'Answer.');
	expect('prompt model and system', prompt.model === 'models/gemini-3-pro' && prompt.systemInstruction === 'Be brief.');
	throws('different prompt refused', () => readPrompt([p], 'prompts/otherotherother'), ShapeError);
	const smd = renderStudioTranscript(prompt, 'p.json');
	expect('studio transcript', smd.includes('> [!note]- System instructions') && smd.includes('> [!note]- Thinking') && smd.includes('## Model'));

	// --- settings ---------------------------------------------------------------------
	const fresh = normalizeSettings({ claude: [{ id: 'default', label: 'Main', web: { chatFolder: '30 Sources/AI Chats/Claude Desktop/Chat' } }] }).settings;
	expect('vault without Gemini gets it beside the others', fresh.gemini[0]!.web.folder === '30 Sources/AI Chats/Gemini/Chat' && fresh.gemini[0]!.studio.folder === '30 Sources/AI Chats/Gemini/AI Studio');
	const kept = normalizeSettings({ claude: [{ id: 'default', label: 'Main', web: {} }], gemini: [{ id: 'default', label: 'Main', web: { folder: 'G', index: { c_1: { updated_at: 'x', json: 'a', md: 'b', synced: 'y' } } } }] }).settings;
	expect('saved Gemini settings kept, AI Studio filled in', kept.gemini[0]!.web.folder === 'G' && !!kept.gemini[0]!.web.index.c_1 && kept.gemini[0]!.studio.enabled);

	// --- the same Google login under two accounts -------------------------------------
	{
		const two = normalizeSettings({ claude: [{ id: 'default', label: 'Main', web: {} }], gemini: [{ id: 'a', label: 'Private', web: { folder: 'G', userId: '123456789012345678901' } }, { id: 'b', label: 'Work', web: { folder: 'G' } }] }).settings.gemini;
		expect('same login: the Google account number is kept, anything else is not one', googleAccountId('123456789012345678901') === '123456789012345678901' && googleAccountId('me@example.com') === '' && googleAccountId(undefined) === '' && googleAccountId('12') === '');
		expect('same login: a second account on the same Google login is found', sameGoogleLogin(two, two[1]!, '123456789012345678901') === two[0]);
		expect('same login: the account itself, another login and an unknown login match nobody', !sameGoogleLogin(two, two[0]!, '123456789012345678901') && !sameGoogleLogin(two, two[1]!, '999999999999999999999') && !sameGoogleLogin(two, two[1]!, '') && !sameGoogleLogin(two, two[1]!, undefined));
		expect('same login: the stop message names the other account', SAME_GOOGLE_LOGIN('Private') === 'This login is the same Google account as "Private". Log in with a different account, or remove this one.');
	}

	// --- the save loop of Gemini and AI Studio, on a fake vault ---------------------------
	await saveLoop();
	await quickLists();
	await listRefused();
	reasoningSwitch();
	textAsWritten();
	await geminiPictures();
	studioCode();

	console.log(failures ? `\n${failures} FAILED` : '\nall passed');
	if (failures) process.exit(1);
}

void main();
