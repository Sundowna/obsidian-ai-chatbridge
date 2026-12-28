// Offline test of the Gemini and AI Studio readers. The samples are made up, but shaped like
// the live replies seen on 2026-11-10 (positions only, no real chat content).
// Run: npm run test:gemini

import { batchPayload, buildChat, GeminiError, readChatPage, readListPage, readTurn } from '../src/gemini/wire';
import { chatPictures, generatedAsLinks, imagesAsLinks, renderGeminiTranscript, renderStudioTranscript, studioPictures } from '../src/gemini/transcript';
import { promptFileId, readPrompt, readPromptList, studioPictureBytes } from '../src/studio/wire';
import { normalizeSettings } from '../src/migrate';
import { ShapeError } from '../src/schema';
import { fakeEl, Setting, TextComponent, TFile } from 'obsidian';
import { emptyResult, fileGone, geminiFromRaw, googleAccountId, SAME_GOOGLE_LOGIN, sameGoogleLogin, savedPictures, saveChats, studioFromRaw, writeLog, type Saved } from '../src/gemini/save';
import { savedChat } from '../src/restore';
import { rawJson } from '../src/raw-json';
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
import { chatIdFromLink, GeminiApi, geminiChatUrl } from '../src/gemini/api';
import { cutLog, linkedItem, noteBlocks } from '../src/gemini/list-block';
import type { ListCut } from '../src/gemini/api';
import { runGeminiSync } from '../src/gemini/sync';
import { runStudioSync } from '../src/studio/sync';
import { dirOf } from '../src/raw-folders';
import type AIChatBridge from '../src/main';
import { addLinkedChat, ChatLinkModal, geminiBlockRows, geminiLinkRow } from '../src/ui/gemini-link';
import type { PanelContext } from '../src/ui/fields';
import { StudioApi } from '../src/studio/api';
import { FULL_LIST_EVERY, listFailed, readList, type ListHolder } from '../src/quick-list';
import { errorEntries, initErrorLog } from '../src/error-log';
import { BrowserLinkUnavailable } from '../src/link/errors';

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

	{
		// Adopt (adopt.ts): the same twelve chats are in the vault, but the history is empty (a backup
		// copied into a vault, a new computer, a history file that did not travel with the vault).
		const fresh: Record<string, IndexEntry> = {};
		const before = new Map(files);
		const ad = await run(relItems, fresh);
		expect('adopt: chats the history does not know are found by chat ID and taken over, none read or saved again', ad.adopted === 12 && ad.newCount === 0 && ad.changedCount === 0 && !ad.restored.length && !reads.length && vaultSize() === settled && Object.keys(fresh).length === 12 && relItems.every((it) => fresh[it.uuid]!.md === rIndex[it.uuid]!.md && fresh[it.uuid]!.json === rIndex[it.uuid]!.json && fresh[it.uuid]!.updated_at === it.updated_at) && [...before].every(([p, text]) => p === settings.logPath || files.get(p) === text), JSON.stringify({ ...ad, reads }));
		await writeLog(plugin, 'Gemini', settings.gemini[0]!, ad);
		expect('adopt: the sync log line counts them', (files.get(settings.logPath) ?? '').includes('12 already in this vault (taken over, not saved again)'), (files.get(settings.logPath) ?? '').slice(-300));
		const again = await run(relItems, fresh);
		expect('adopt: the next sync has nothing to adopt', !again.adopted && again.unchanged === 12 && !reads.length);
		// "Redraw all notes" was asked before these notes were adopted: adopting writes nothing, the ask counts as done.
		const fresh3: Record<string, IndexEntry> = {};
		settings.redrawAll = '2026-12-08T10:00:00.000Z';
		const rd = await run(relItems, fresh3);
		const rd2 = await run(relItems, fresh3);
		expect('adopt: a pending "Redraw all notes" does not redraw adopted notes', rd.adopted === 12 && !rd.redrawnAll?.length && !rd2.redrawnAll?.length && Object.values(fresh3).every((e) => e.redrawn === settings.redrawAll) && [...before].every(([p, text]) => p === settings.logPath || files.get(p) === text) && !rd.edits.copies.length, JSON.stringify({ adopted: rd.adopted, redrawn: rd.redrawnAll, copies: rd.edits.copies }));
		delete settings.redrawAll;
		expect('adopt: a note that reads as this version draws it gets its fingerprint', Object.values(fresh).every((e) => !!e.noteHash && e.noteHash === noteHash(files.get(e.md) ?? '')), JSON.stringify(Object.values(fresh).map((e) => e.noteHash)));
		// One of them went on at Google since: its own note is updated, no second note.
		const fresh2: Record<string, IndexEntry> = {};
		const changed = relItems.map((it, k) => (k === 0 ? { ...it, updated_at: day(28) } : it));
		const ch = await run(changed, fresh2);
		expect('adopt: a chat that changed since is fetched and written into its own note', ch.adopted === 12 && ch.changedCount === 1 && ch.newCount === 0 && reads.length === 1 && fresh2[relItems[0]!.uuid]!.md === rIndex[relItems[0]!.uuid]!.md && [...files.keys()].filter((p) => p.endsWith('.md') && p !== settings.logPath && (files.get(p) ?? '').includes(`uuid: ${relItems[0]!.uuid}`)).length === 1, JSON.stringify({ ...ch, reads }));
		// Second look, audit 2026-12-11: a note another Gemini account's history holds is that account's.
		// It is not taken over here (the claude.ai check of this never reached the adopt step).
		for (const [p, text] of before) files.set(p, text);
		for (const p of [...files.keys()]) if (!before.has(p)) files.delete(p);
		{
			const theirs = relItems[2]!.uuid;
			const otherAccount = structuredClone(settings.gemini[0]!);
			otherAccount.id = 'g-other';
			otherAccount.web.index = { [theirs]: { ...rIndex[theirs]! } };
			settings.gemini.push(otherAccount);
			const fresh5: Record<string, IndexEntry> = {};
			const hr = await run(relItems, fresh5);
			expect('adopt: a note another account\'s history holds is not taken over, the other eleven are', hr.adopted === 11 && fresh5[theirs]?.md !== rIndex[theirs]!.md && relItems.filter((it) => it.uuid !== theirs).every((it) => fresh5[it.uuid]?.md === rIndex[it.uuid]!.md) && files.get(rIndex[theirs]!.md) === before.get(rIndex[theirs]!.md), JSON.stringify({ adopted: hr.adopted, new: hr.newCount, md: fresh5[theirs]?.md, held: rIndex[theirs]!.md }));
			settings.gemini.pop();
		}
		// Added by audit 2026-12-11: a note without its raw file is not enough to go on.
		for (const [p, text] of before) files.set(p, text);
		for (const p of [...files.keys()]) if (!before.has(p)) files.delete(p);
		reads.length = 0;
		const fresh4: Record<string, IndexEntry> = {};
		files.delete(rIndex[relItems[1]!.uuid]!.json);
		const nr = await run(relItems, fresh4);
		expect('adopt: a note without its raw file is not adopted, that chat is read and saved again, the others are taken over', nr.adopted === 11 && nr.newCount + nr.changedCount + nr.restored.length === 1 && reads.length === 1, JSON.stringify({ ...nr, reads }));
		reads.length = 0;
		for (const [p, text] of before) files.set(p, text);
		for (const p of [...files.keys()]) if (!before.has(p)) files.delete(p);
	}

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
 * #130, #135: Google will not list one chat ("Couldn't load conversation. Try again. (1096)"), so
 * any page that holds it is refused. The real listChats and call(), on a fake page that answers like
 * Google: the same place is asked for in smaller pages, the refused chat is found, and the chats
 * read up to it are kept.
 */
async function listRefused() {
	await initErrorLog({} as never, undefined, 'test');
	const none = async () => undefined;
	const gid = (n: number) => `c_${n.toString(16).padStart(8, '0')}`;
	const refusal = `)]}'\n\n1\n${JSON.stringify([['wrb.fr', 'MaZiqc', null, null, null, [5, null, [['type.googleapis.com/assistant.boq.bard.application.BardErrorInfo', [1096, null, "Couldn't load conversation. Try again. (1096)"]]]], 'generic']])}\n`;
	const pinnedRows = Array.from({ length: 60 }, (_, i) => gid(900 + i));
	const restRows = Array.from({ length: 120 }, (_, i) => gid(120 - i));
	// The chat Google will not list: [pinned list?, its place]. `flaky`: refuse the next N calls whatever they ask.
	let blocked: [boolean, number] | null = null;
	let flaky = 0;
	// A full page of the unpinned list starting here is refused once (audit 2026-12-04).
	let flakyFrom: number | null = null;
	const asked: number[] = [];
	const page = {
		close: () => undefined,
		call: async (req: { body: string }) => {
			const args = JSON.parse((JSON.parse(new URLSearchParams(req.body).get('f.req')!) as string[][][])[0]![0]![1]!) as unknown[];
			const size = args[0] as number;
			const pinned = (args[2] as number[])[0] === 1;
			const from = args[1] ? Number(args[1]) : 0;
			asked.push(size);
			if (flakyFrom !== null && !pinned && from === flakyFrom && size === 50) {
				flakyFrom = null;
				return { status: 200, text: refusal, headers: {} };
			}
			if (flaky > 0) {
				flaky--;
				return { status: 200, text: refusal, headers: {} };
			}
			if (blocked && blocked[0] === pinned && blocked[1] >= from && blocked[1] < from + size) return { status: 200, text: refusal, headers: {} };
			const rows = pinned ? pinnedRows : restRows;
			const next = from + size < rows.length ? String(from + size) : null;
			return { status: 200, text: reply('MaZiqc', [null, next, rows.slice(from, from + size).map((id, i) => [id, `Chat ${id}`, null, null, null, at(1767225600 + 100_000 - from - i)])]), headers: {} };
		},
	};
	const source = { provider: 'gemini', accountId: 'list-refused' } as const;
	const api = new (GeminiApi as unknown as new (page: unknown, source: unknown) => GeminiApi)(page, source);
	const entries = () => errorEntries(source).filter((e) => e.message.includes('MaZiqc'));
	// The entries added since `before` entries were there (the tab lists the newest first).
	const since = (before: number) => entries().slice(0, entries().length - before);

	blocked = [false, 103];
	asked.length = 0;
	let before = entries().length;
	const items = await api.listChats(none, () => undefined);
	const cut = api.listCuts[0];
	expect('list refused (#135): the chats up to the one Google will not list are kept, the pinned ones too', items.length === 60 + 103 && api.listCuts.length === 1, `${items.length} ${JSON.stringify(api.listCuts)}`);
	expect('list refused (#135): the refused chat is found, after the chat just above it', cut?.pinned === false && cut.after?.uuid === restRows[102] && cut.message.includes('(1096)'), JSON.stringify(cut));
	expect('list refused (#135): the place is asked for in pages of 10, then one at a time', asked.join(',') === '50,50,50,50,50,10,1,1,1,1', asked.join(','));
	const logged = since(before);
	expect('list refused (#135): one Error logs entry, with the code and the link of the chat above it', logged.length === 1 && logged[0]!.message.includes('code 1096') && logged[0]!.message.includes(`https://gemini.google.com/app/${restRows[102]!.slice(2)}`) && logged[0]!.status === 200, JSON.stringify(logged.map((e) => e.message)));

	blocked = null;
	flaky = 1;
	asked.length = 0;
	before = entries().length;
	const flakyRead = await api.listChats(none, () => undefined);
	expect('list refused (#135): a page refused once and sent in smaller pages reads the whole list, no cut', flakyRead.length === 180 && api.listCuts.length === 0 && asked.slice(0, 3).join(',') === '50,10,50', asked.join(','));
	expect('list refused (#135): that refusal is in the Error logs tab once, as read on in smaller pages', since(before).length === 1 && since(before)[0]!.message.includes('read on in smaller pages'));

	blocked = [true, 55];
	const pinnedCut = await api.listChats(none, () => undefined);
	expect('list refused (#135): a pinned chat Google will not list cuts the pinned chats there; the rest of the list is read whole', pinnedCut.length === 55 + 120 && api.listCuts.length === 1 && api.listCuts[0]!.pinned && api.listCuts[0]!.after?.uuid === pinnedRows[54], JSON.stringify(api.listCuts));

	blocked = [true, 0];
	const firstPinned = await api.listChats(none, () => undefined);
	expect('list refused (#135): the first pinned chat refused: no pinned chats, the rest read whole', firstPinned.length === 120 && api.listCuts[0]?.pinned === true && api.listCuts[0].after === null, JSON.stringify(api.listCuts));

	blocked = null;
	const whole = await api.listChats(none, () => undefined);
	expect('list refused (#130): the next whole read forgets the earlier cut', whole.length === 180 && api.listCuts.length === 0);

	blocked = [false, 0];
	let stopped: unknown = null;
	try { await api.listChats(none, () => undefined); } catch (e) { stopped = e; }
	expect('list refused (#130): the first chat below the pinned ones refused still stops, naming the page', stopped instanceof GeminiError && stopped.code === 1096 && /chat list page \d+$/.test(stopped.message), stopped instanceof Error ? stopped.message : String(stopped));
	expect('list refused (#135): that stop still says where (the newest chat that is not pinned)', api.listCuts.length === 1 && !api.listCuts[0]!.pinned && api.listCuts[0]!.after === null, JSON.stringify(api.listCuts));

	// Audit 2026-12-04: the refused chat deeper in its page of 50 (not among its first ten). The
	// ledger promises one Error logs entry per refused place; a "read on in smaller pages" entry
	// for the same place before the real one would be a second.
	blocked = [false, 115];
	asked.length = 0;
	before = entries().length;
	const deep = await api.listChats(none, () => undefined);
	expect('list refused (#135, audit): a refused chat deep in its page is still found', deep.length === 60 + 115 && api.listCuts[0]?.after?.uuid === restRows[114], `${deep.length} ${JSON.stringify(api.listCuts)}`);
	expect('list refused (#135, audit): a refused place deep in its page is in the Error logs tab once', since(before).length === 1, JSON.stringify(since(before).map((e) => e.message)));

	// Audit 2026-12-04: a page refused once, then a chat Google will not list further down the same
	// list: two places, two entries (the first as read on, as soon as a full page went through).
	flakyFrom = 0;
	blocked = [false, 115];
	before = entries().length;
	await api.listChats(none, () => undefined);
	const two = since(before).map((e) => e.message);
	expect('list refused (#135, audit): a page refused once and a refused chat further down are two entries', two.length === 2 && two.some((m) => m.includes('read on in smaller pages')) && two.some((m) => m.includes('it will not list the chat')), JSON.stringify(two));

	// Audit 2026-12-04: a pinned chat Google will not list, met in a quick read (the catalog is
	// fresh). The pinned chats below it are not in this read; they must not be taken as unpinned
	// (the Gemini pinned line: a flag flips only when the list says so).
	blocked = null;
	const holder: ListHolder = {};
	const t0 = Date.parse('2026-12-04T09:00:00.000Z');
	await readList(holder, { scope: 'chats', fileGone: false, now: t0, wholeSecond: true }, (settled) => api.listChats(none, () => undefined, settled));
	blocked = [true, 55];
	const quickCut = await readList(holder, { scope: 'chats', fileGone: false, now: t0 + 60_000, wholeSecond: true, secondCut: () => api.listCuts.some((c) => c.pinned) }, (settled) => api.listChats(none, () => undefined, settled));
	const notRead = quickCut.rows.filter((r) => pinnedRows.slice(55).includes(r.item.uuid));
	expect('pinned (#135, audit): pinned chats below a refused pinned chat in a quick read stay pinned', quickCut.quick && notRead.length === 5 && notRead.every((r) => r.archived !== false), `quick=${quickCut.quick} ${JSON.stringify(notRead.map((r) => r.archived))}`);

	// Audit 2026-12-04: a chat Google refuses inside a 200 answer is in the Error logs tab with its
	// call and code (the list's own refusals are recorded by listChats instead).
	const chatSource = { provider: 'gemini', accountId: 'chat-refused' } as const;
	const chatRefusal = `)]}'\n\n1\n${JSON.stringify([['wrb.fr', 'hNvQHb', null, null, null, [5, null, [['type.googleapis.com/assistant.boq.bard.application.BardErrorInfo', [1167, null, "Couldn't load conversation. (1167)"]]]], 'generic']])}\n`;
	const chatApi = new (GeminiApi as unknown as new (page: unknown, source: unknown) => GeminiApi)({ close: () => undefined, call: async () => ({ status: 200, text: chatRefusal, headers: {} }) }, chatSource);
	let chatError: unknown = null;
	try { await chatApi.chatTurns('c_1a2b3c4d5e6f7a8b', none); } catch (e) { chatError = e; }
	expect('chat refused (#130, audit): a chat Google refuses inside a 200 answer is in the Error logs tab with its call and code', chatError instanceof GeminiError && errorEntries(chatSource).some((e) => e.message.includes('hNvQHb') && e.message.includes('code 1167') && e.status === 200), JSON.stringify(errorEntries(chatSource).map((e) => e.message)));
}

/** #135: a chat saved by its link, the log's words for a cut, and what the settings remember. */
function chatLinks() {
	const id = 'c_1a2b3c4d5e6f7a8b';
	for (const link of ['https://gemini.google.com/app/1a2b3c4d5e6f7a8b', 'gemini.google.com/app/1a2b3c4d5e6f7a8b?hl=en', '  https://gemini.google.com/u/1/app/1a2b3c4d5e6f7a8b  ', 'https://gemini.google.com/gem/coding-partner/1a2b3c4d5e6f7a8b', '1a2b3c4d5e6f7a8b', id]) {
		expect(`chat link (#135): ${link.trim()} names the chat`, chatIdFromLink(link) === id, String(chatIdFromLink(link)));
	}
	for (const link of ['https://gemini.google.com/app', 'https://evil.example/app/1a2b3c4d5e6f7a8b', 'https://gemini.google.com/app/NOT-HEX', 'https://gemini.google.com/share/1a2b3c4d5e6f', 'hello', '']) {
		expect(`chat link (#135): "${link}" is not a chat link`, chatIdFromLink(link) === null, String(chatIdFromLink(link)));
	}
	expect('chat link (#135): a chat\'s page, also for the second Google account in the browser', geminiChatUrl(id) === 'https://gemini.google.com/app/1a2b3c4d5e6f7a8b' && geminiChatUrl(id, 1) === 'https://gemini.google.com/u/1/app/1a2b3c4d5e6f7a8b');

	const above = { uuid: 'c_00000aaa', name: 'Plan [draft]\nnotes', created_at: '2026-11-01T10:00:00.000Z', updated_at: '2026-11-30T10:00:00.000Z', pinned: false };
	const log = cutLog({ pinned: false, after: above, message: "Couldn't load conversation. Try again. (1096)" });
	expect('cut log (#135): names the chat above it as a link, with its date, and says what to do', log.includes('[Plan (draft) notes](https://gemini.google.com/app/00000aaa)') && log.includes('last active 2026-11-30') && log.includes('Pin that chat in Gemini') && log.includes('Save a chat by its link') && log.includes('(1096)'), log);
	expect('cut log (#135): a pinned chat says unpin, and which list', cutLog({ pinned: true, after: above, message: 'x' }).includes('Unpin that chat') && cutLog({ pinned: true, after: null, message: 'x' }).includes('the first of your pinned chats'));
	expect('cut log (#135): the newest chat that is not pinned', cutLog({ pinned: false, after: null, message: 'x' }).includes("the newest chat in Gemini's chat list that is not pinned"));

	const g = normalizeSettings({}).settings.gemini[0]!.web;
	const now = new Date('2026-12-04T09:00:00.000Z');
	expect('blocked chat (#135): a cut is remembered for the settings, with the chat above it', noteBlocks(g, [{ pinned: false, after: above, message: 'm' }], false, now) && g.listBlocks?.[0]?.afterId === 'c_00000aaa' && g.listBlocks[0].afterTitle === above.name && g.listBlocks[0].seen === now.toISOString(), JSON.stringify(g.listBlocks));
	expect('blocked chat (#135): a quick read (which stops before it) keeps it', !noteBlocks(g, [], true) && g.listBlocks?.length === 1);
	expect('blocked chat (#135): a whole read without a cut forgets it', noteBlocks(g, [], false) && g.listBlocks === undefined && !noteBlocks(g, [], false));

	const turnAt = (prompt: string, createdAt: string) => ({ id: 'r', createdAt, prompt, answer: 'a' }) as unknown as GeminiChat['turns'][number];
	const item = linkedItem(id, [turnAt('\n  How do tides work?\nmore', '2026-10-01T08:00:00.000Z'), turnAt('and?', '2026-10-02T08:00:00.000Z')]);
	expect('linked chat (#135): named after its first message, dated by its first and last turn', item?.name === 'How do tides work?' && item.created_at === '2026-10-01T08:00:00.000Z' && item.updated_at === '2026-10-02T08:00:00.000Z' && item.uuid === id && !item.pinned, JSON.stringify(item));
	expect('linked chat (#135): a long first message is shortened, no turns gives nothing', linkedItem(id, [turnAt('x'.repeat(80), '2026-10-01T08:00:00.000Z')])?.name === `${'x'.repeat(59)}…` && linkedItem(id, []) === null);
}

/**
 * #135 through the real runGeminiSync on a fake vault: where Google stopped the list is in the
 * log (the chat above it as a link) and remembered for the settings; a chat saved by its link is
 * read and saved while the list leaves it out, and dropped from the links once the list has it.
 */
async function blockedSync() {
	const { settings } = normalizeSettings({ gemini: [{ id: 'g1', label: 'Home', web: { folder: 'G/Chat' } }] });
	settings.delaySeconds = 0;
	const account = settings.gemini[0]!;
	const g = account.web;
	const { files, vault } = fakeVault();
	const plugin = { app: { vault, secretStorage: { getSecret: () => null }, metadataCache: lookupParts(files).metadataCache, fileManager: { processFrontMatter: async () => undefined, renameFile: async () => undefined } }, settings, saveSettings: async () => undefined } as unknown as AIChatBridge;
	const listed = { uuid: 'c_0000aaaa', name: 'Above it', created_at: '2026-11-01T10:00:00.000Z', updated_at: '2026-11-30T10:00:00.000Z', pinned: false };
	const linkedId = 'c_1a2b3c4d5e6f7a8b';
	let chats = [listed];
	let cuts: ListCut[] = [];
	let stopList = false;
	let refuseLinked = false;
	const reads: string[] = [];
	const connect = GeminiApi.connect;
	GeminiApi.connect = async () => ({
		accountId: async () => '',
		get listCuts() { return cuts; },
		listChats: async (_w: unknown, _p: unknown, settled?: (page: unknown[], pinned: boolean) => boolean) => {
			if (stopList) throw new GeminiError(1096, "Couldn't load conversation. Try again. (1096), chat list page 3");
			settled?.([], true);
			settled?.(chats, false);
			return chats;
		},
		chatTurns: async (id: string) => {
			reads.push(id);
			if (id === linkedId && refuseLinked) throw new GeminiError(1167, "Couldn't load conversation. (1167)");
			return id === linkedId ? [turn('r2', 1767225700, 'and the moon?', 'Yes.'), turn('r1', 1767225600, 'How do tides work?', 'The moon.')] : [turn('r1', 1767225600, 'Hi', 'Hello.')];
		},
		picture: async () => null,
		close: () => undefined,
	} as unknown as GeminiApi);
	const log = () => files.get(settings.logPath) ?? '';
	try {
		cuts = [{ pinned: false, after: listed, message: "Couldn't load conversation. Try again. (1096)" }];
		g.linkedChats = [linkedId];
		const r1 = await runGeminiSync(plugin, account);
		expect('blocked sync (#135): the sync goes on with the chats read so far', !r1.stopped && g.index[listed.uuid] !== undefined, r1.stopped);
		expect('blocked sync (#135): the log names the chat above the refused one as a link and says what to do', log().includes('[Above it](https://gemini.google.com/app/0000aaaa)') && log().includes('Pin that chat in Gemini'), log());
		expect('blocked sync (#135): the place is remembered for the settings; the whole list is read next run', g.listBlocks?.[0]?.afterId === listed.uuid && g.listBlocks[0].afterTitle === 'Above it' && g.listCatalog?.stale === true, JSON.stringify(g.listBlocks));
		const linkedEntry = g.index[linkedId];
		expect('chat by link (#135): a chat left out of the list is saved from its link, named after its first message', !!linkedEntry && linkedEntry.md.includes('How do tides work') && files.has(linkedEntry.md) && (files.get(linkedEntry.md) ?? '').includes('The moon.') && reads.filter((id) => id === linkedId).length === 1, `${linkedEntry?.md} reads=${reads.join()}`);
		expect('chat by link (#135): it stays a linked chat while the list leaves it out', g.linkedChats?.join() === linkedId);

		refuseLinked = true;
		cuts = [];
		const r2 = await runGeminiSync(plugin, account);
		expect('chat by link (#135): a linked chat Google will not open is named in the log, the sync goes on', !r2.stopped && r2.failed.some((f) => f.includes('https://gemini.google.com/app/1a2b3c4d5e6f7a8b') && f.includes('saved by its link')), r2.failed.join() + (r2.stopped ?? ''));
		expect('blocked sync (#135): a whole read without a stop forgets the place', g.listBlocks === undefined, JSON.stringify(g.listBlocks));

		refuseLinked = false;
		chats = [listed, { uuid: linkedId, name: 'Tides', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:01:40.000Z', pinned: false }];
		await runGeminiSync(plugin, account);
		expect('chat by link (#135): once the list has the chat again, its link is no longer kept', (g.linkedChats ?? []).length === 0, JSON.stringify(g.linkedChats));

		stopList = true;
		cuts = [{ pinned: false, after: null, message: "Couldn't load conversation. Try again. (1096)" }];
		const r4 = await runGeminiSync(plugin, account);
		expect('blocked sync (#135): the newest chat below the pinned ones refused stops the sync and says which chat', (r4.stopped ?? '').includes("the newest chat in Gemini's chat list that is not pinned") && (r4.stopped ?? '').includes('chat list page 3') && g.listBlocks?.[0]?.afterId === undefined && g.listBlocks?.[0]?.pinned === false, r4.stopped);

		// Audit 2026-12-04: that stop after a pinned chat Google would not list in the same run. The
		// settings show one box per place, so the pinned one is kept beside the stop.
		cuts = [{ pinned: true, after: listed, message: 'p' }, { pinned: false, after: null, message: "Couldn't load conversation. Try again. (1096)" }];
		await runGeminiSync(plugin, account);
		expect('blocked sync (#135, audit): a stop at the newest chat keeps the pinned place found in the same run', g.listBlocks?.length === 2 && g.listBlocks.some((b) => b.pinned && b.afterId === listed.uuid), JSON.stringify(g.listBlocks));
	} finally {
		GeminiApi.connect = connect;
	}
}

/**
 * #135 fix (audit 2026-12-04), through the real runGeminiSync: Google will not list a pinned chat
 * during a quick read. The pinned chats below it are not read this time; their notes keep
 * `pinned: true` (before the fix they were taken as unpinned and lost it).
 */
async function pinnedCutSync() {
	const { settings } = normalizeSettings({ claude: [], gemini: [{ id: 'g1', label: 'Home', web: { folder: 'P/Chat' } }] });
	settings.delaySeconds = 0;
	const account = settings.gemini[0]!;
	const g = account.web;
	const { files, vault } = fakeVault();
	const plugin = { app: { vault, secretStorage: { getSecret: () => null }, metadataCache: lookupParts(files).metadataCache, fileManager: { processFrontMatter: async () => undefined, renameFile: async () => undefined } }, settings, saveSettings: async () => undefined } as unknown as AIChatBridge;
	const row = (n: number, day: number, pinned: boolean) => ({ uuid: `c_0000000${n}`, name: `Chat ${n}`, created_at: `2026-11-0${day}T10:00:00.000Z`, updated_at: `2026-11-0${day}T10:00:00.000Z`, pinned });
	const pinned = [row(1, 9, true), row(2, 8, true), row(3, 7, true)];
	const rest = [row(4, 6, false)];
	let cuts: ListCut[] = [];
	let pinnedRead = pinned;
	const connect = GeminiApi.connect;
	GeminiApi.connect = async () => ({
		accountId: async () => '',
		get listCuts() { return cuts; },
		listChats: async (_w: unknown, _p: unknown, settled?: (page: unknown[], pinned: boolean) => boolean) => {
			settled?.(pinnedRead, true);
			settled?.(rest, false);
			return [...pinnedRead, ...rest];
		},
		chatTurns: async () => [turn('r1', 1767225600, 'Hi', 'Hello.')],
		picture: async () => null,
		close: () => undefined,
	} as unknown as GeminiApi);
	try {
		await runGeminiSync(plugin, account);
		const before = g.index['c_00000002'];
		expect('pinned cut sync (#135): set up: a pinned chat is saved as pinned', before?.flagged === true && (files.get(before.md) ?? '').includes('pinned: true'), JSON.stringify(before));
		pinnedRead = [pinned[0]!];
		cuts = [{ pinned: true, after: pinned[0]!, message: "Couldn't load conversation. Try again. (1096)" }];
		const r = await runGeminiSync(plugin, account);
		const below = ['c_00000002', 'c_00000003'].map((id) => g.index[id]!);
		expect('pinned cut sync (#135): in a quick read, the pinned chats below a pinned chat Google will not list keep pinned: true', r.quickList === true && below.every((e) => e.flagged === true && (files.get(e.md) ?? '').includes('pinned: true')) && !r.stopped, `quick=${r.quickList} ${JSON.stringify(below.map((e) => e.flagged))} ${r.stopped ?? ''}`);
	} finally {
		GeminiApi.connect = connect;
	}
}

/** #135 in the account's settings: the box naming the chat Google leaves out, and "Save a chat by its link". */
function blockedSettings() {
	const { settings } = normalizeSettings({ gemini: [{ id: 'g1', label: 'Home', web: { folder: 'G' } }] });
	const account = settings.gemini[0]!;
	const ctx = { app: {}, plugin: { settings }, refresh: () => undefined } as unknown as PanelContext;
	const texts = (row: Setting) => (row.descEl.children as { getText: () => string }[]).map((c) => c.getText());
	const draw = (fn: () => void): Setting[] => {
		const from = Setting.made.length;
		fn();
		return Setting.made.slice(from);
	};

	expect('settings (#135): no box while Google lists every chat', draw(() => geminiBlockRows(ctx, fakeEl() as never, account)).length === 0);
	account.web.googleUser = 1;
	account.web.listBlocks = [{ pinned: false, afterId: 'c_0000aaaa', afterTitle: 'Above it', afterActive: '2026-11-30T10:00:00.000Z', message: "Couldn't load conversation. Try again. (1096)", seen: '2026-12-04T09:00:00.000Z' }];
	const [box] = draw(() => geminiBlockRows(ctx, fakeEl() as never, account));
	const shown = box ? texts(box).join(' | ') : '';
	expect('settings (#135): the box names the chat above the refused one and says what to do', !!box && box.name === 'Google leaves one chat out of the list' && shown.includes('right below "Above it"') && shown.includes('pin it there') && shown.includes('(1096)') && (box.settingEl.hasClass as (c: string) => boolean)('ccs-list-block'), `${box?.name} | ${shown}`);
	const opened: string[] = [];
	const realWindow = (globalThis as { window?: unknown }).window;
	(globalThis as { window?: unknown }).window = { open: (u: string) => void opened.push(u) };
	try {
		box?.buttons.find((b) => b.text === 'Open the chat above it')?.click?.();
	} finally {
		(globalThis as { window?: unknown }).window = realWindow;
	}
	expect('settings (#135): "Open the chat above it" opens it in Gemini, for this Google account', opened.join() === 'https://gemini.google.com/u/1/app/0000aaaa', opened.join());
	expect('settings (#135): the box offers to save a chat by its link, as its main button', box?.buttons.some((b) => b.text === 'Add…' && b.cta) === true, JSON.stringify(box?.buttons));
	account.web.listBlocks = [{ pinned: false, message: 'm', seen: '2026-12-04T09:00:00.000Z' }, { pinned: true, afterId: 'c_0000bbbb', afterTitle: 'Pinned one', message: 'm', seen: '2026-12-04T09:00:00.000Z' }];
	const [top, pinned] = draw(() => geminiBlockRows(ctx, fakeEl() as never, account));
	expect('settings (#135): the newest chat that is not pinned: no chat above it to open', !!top && texts(top).join().includes('newest chat') && !top.buttons.some((b) => b.text === 'Open the chat above it'), top ? texts(top).join(' | ') : '');
	expect('settings (#135): a pinned chat says so', pinned?.name === 'Google leaves one pinned chat out of the list' && texts(pinned).join().includes('"Pinned one"'), pinned ? `${pinned.name} | ${texts(pinned).join()}` : '');

	const [plain] = draw(() => geminiLinkRow(ctx, fakeEl() as never, account));
	expect('settings (#135): "Save a chat by its link" is always there', plain?.name === 'Save a chat by its link' && plain.buttons.some((b) => b.text === 'Add…') && !plain.desc.includes('saved by'), plain?.desc);
	expect('link dialog (#135): an address that is not a Gemini chat is refused with a hint', addLinkedChat(account, 'https://example.com/x')?.includes('https://gemini.google.com/app/') === true && account.web.linkedChats === undefined);
	expect('link dialog (#135): the address of a chat is added', addLinkedChat(account, 'https://gemini.google.com/app/1a2b3c4d5e6f7a8b') === null && account.web.linkedChats?.join() === 'c_1a2b3c4d5e6f7a8b');
	expect('link dialog (#135): the same chat twice is refused', addLinkedChat(account, 'gemini.google.com/app/1a2b3c4d5e6f7a8b') === 'This chat is already saved by its link.' && account.web.linkedChats?.length === 1);
	const [counted] = draw(() => geminiLinkRow(ctx, fakeEl() as never, account));
	expect('settings (#135): the row says how many chats are saved by their link', counted?.desc.endsWith('1 chat is saved by its link.') === true, counted?.desc);
}

/**
 * Audit 2026-12-04: the link dialog used for real (the command's and an account's): the account
 * picked in it gets the chat and is synced at once. Before this, dropping the sync or the account
 * choice from the dialog passed every suite. (The panel rows: test-login-row.ts.)
 */
async function blockedPanelAndDialog() {
	const { settings } = normalizeSettings({ claude: [], gemini: [{ id: 'g1', label: 'Home', web: { folder: 'G' } }, { id: 'g2', label: 'Work', web: { folder: 'W' } }] });
	const [home, work] = settings.gemini as [typeof settings.gemini[0], typeof settings.gemini[0]];
	const synced: string[] = [];
	const busy = new Set<string>();
	let saves = 0;
	const plugin = {
		settings,
		syncing: false,
		stopping: false,
		saveSettings: async () => void saves++,
		isSyncing: (_p: string, id: string) => busy.has(id),
		onBusyChange: () => () => undefined,
		syncAccount: async (p: string, a: { id: string }, surface: string) => void synced.push(`${p}:${a.id}:${surface}`),
		requestStop: () => undefined,
	} as unknown as AIChatBridge;
	const tick = () => new Promise((r) => setTimeout(r, 0));

	// The command's dialog: no account given, two Gemini accounts, so it asks which one.
	const open = (account: typeof home | null) => {
		const before = Setting.made.length;
		const texts = TextComponent.made.length;
		const modal = new ChatLinkModal({} as never, plugin, account);
		modal.open();
		const rows = Setting.made.slice(before);
		const save = rows.flatMap((r) => r.buttons).find((b) => b.text === 'Save chat');
		return { modal, rows, input: TextComponent.made[texts]!, save };
	};
	const d1 = open(null);
	const picker = d1.rows.find((r) => r.dropdown)?.dropdown;
	expect('link dialog (#135, audit): with several Gemini accounts the command asks which one', !!picker && Object.keys(picker.options).join() === 'g1,g2' && picker.value === 'g1', JSON.stringify(picker));
	picker?.choose('g2');
	d1.input.setValue('not a link');
	d1.save?.click?.();
	await tick();
	expect('link dialog (#135, audit): a wrong address keeps the dialog open, nothing saved or synced', (d1.modal as unknown as { opened: boolean }).opened && work.web.linkedChats === undefined && synced.length === 0 && saves === 0);
	d1.input.setValue('https://gemini.google.com/app/1a2b3c4d5e6f7a8b');
	d1.save?.click?.();
	await tick();
	expect('link dialog (#135, audit): the chat goes to the account picked, is kept, and that account is synced at once', work.web.linkedChats?.join() === 'c_1a2b3c4d5e6f7a8b' && home.web.linkedChats === undefined && saves === 1 && synced.join() === 'gemini:g2:web' && !(d1.modal as unknown as { opened: boolean }).opened, `${synced.join()} saves=${saves}`);

	// From an account's settings while that account syncs: added, saved by the sync running now (or the next).
	busy.add('g1');
	const d2 = open(home);
	expect('link dialog (#135, audit): opened from an account, the picker starts on that account', d2.rows.find((r) => r.dropdown)?.dropdown?.value === 'g1');
	d2.input.setValue('1a2b3c4d5e6f7a8c');
	d2.save?.click?.();
	await tick();
	expect('link dialog (#135, audit): while that account syncs, the chat is added but no second sync starts', home.web.linkedChats?.join() === 'c_1a2b3c4d5e6f7a8c' && synced.length === 1, synced.join());
}

/**
 * #170: through the Browser link a picture tab that would not open (or that Google sent to a
 * sign-in page) used to stop the whole Gemini sync with "The browser could not open the site",
 * before a single chat was saved. The real GeminiApi.picture and saveChats, on a fake browser.
 */
async function pictureTabFails() {
	await initErrorLog({} as never, undefined, 'test');
	const G = 'https://lh3.googleusercontent.com';
	const turn = (n: number) => ({ rid: `r${n}`, createdAt: '2026-03-01T10:00:00.000Z', prompt: 'Draw', answer: `http://googleusercontent.com/image_generation_content/${n}`, generated: [{ placeholder: `http://googleusercontent.com/image_generation_content/${n}`, url: `${G}/gg/Pic${n}=s1408` }] });
	const chatOf = (id: string, title: string, n: number) => ({ id, title, createdAt: '2026-03-01T10:00:00.000Z', updatedAt: '2026-03-01T10:00:00.000Z', turns: [turn(n)] } as unknown as GeminiChat);
	const chats = [chatOf('c_a1', 'First', 1), chatOf('c_b2', 'Second', 2)];
	for (const reason of ['tab-failed', 'not-logged-in'] as const) {
		const source = { provider: 'gemini' as const, accountId: `pic-${reason}` };
		let asked = 0;
		const transport = { canFetchInBrowser: () => true, fetchInBrowser: async () => { asked++; throw new BrowserLinkUnavailable(reason); } };
		const api = new (GeminiApi as unknown as new (page: unknown, source: unknown, transport: unknown) => GeminiApi)(null, source, transport);
		const { settings } = normalizeSettings({});
		const { files, vault } = fakeVault();
		const plugin = { app: { vault, metadataCache: lookupParts(files).metadataCache, fileManager: { processFrontMatter: async () => undefined } }, settings, saveSettings: async () => undefined } as never;
		const index: Record<string, IndexEntry> = {};
		const items: ListItem[] = chats.map((c) => ({ uuid: c.id, name: c.title, created_at: c.createdAt, updated_at: c.updatedAt }));
		const read = async (item: ListItem): Promise<Saved> => {
			const chat = chats.find((c) => c.id === item.uuid)!;
			return { createdAt: chat.createdAt, json: '{}', md: (link, pics) => renderGeminiTranscript(chat, link, true, pics), pictures: chatPictures(chat) };
		};
		const r = emptyResult();
		let thrown: unknown = null;
		try {
			await saveChats(plugin, items, index, 'G/Chat', 'Raw/G', read, () => undefined, r, { label: 'Gemini chats', fromRaw: geminiFromRaw('Main'), pictures: (url) => api.picture(url) });
		} catch (e) {
			thrown = e;
		}
		const notes = chats.map((c) => files.get(index[c.id]?.md ?? '') ?? '');
		expect(`#170 picture tab (${reason}): the sync goes on and every chat is saved`, !thrown && notes.every((n) => n.includes('Draw')), String(thrown));
		expect(`#170 picture tab (${reason}): the pictures keep their links and are counted as not saved`, notes[0]!.includes(`${G}/gg/Pic1=s1408`) && notes[1]!.includes(`${G}/gg/Pic2=s1408`) && r.picturesSkipped === 2 && !r.picturesSaved, `${r.picturesSkipped}`);
		expect(`#170 picture tab (${reason}): after one failed tab the rest of the run's pictures are not asked for`, asked === 1, `asked ${asked}`);
		expect(`#170 picture tab (${reason}): the Error logs say why, without the picture's address`, errorEntries(source).some((e) => e.message.includes('could not open it') && !e.message.includes('Pic1')), JSON.stringify(errorEntries(source).map((e) => e.message)));
	}
	// The browser closed or not paired: still the whole sync waits for it, as before.
	const closed = new (GeminiApi as unknown as new (page: unknown, source: unknown, transport: unknown) => GeminiApi)(null, { provider: 'gemini', accountId: 'pic-closed' }, { canFetchInBrowser: () => true, fetchInBrowser: async () => { throw new BrowserLinkUnavailable('browser-closed'); } });
	const err = await closed.picture(`${G}/gg/Pic1=s1408`).then(() => null, (e: unknown) => e);
	expect('#170 picture tab: a closed browser still stops the sync (skipped, as before)', err instanceof BrowserLinkUnavailable && err.reason === 'browser-closed');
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
	{
		// F-redraw-all: an unchanged chat's note drawn again from its raw file keeps the pictures saved beside it.
		const e = index.c_9!;
		files.set(e.json, JSON.stringify(chat));
		const drawn = files.get(e.md)!;
		const older = drawn.replace(/!\[\[[^\]]*\]\]/g, '(picture)');
		files.set(e.md, older);
		e.noteHash = noteHash(older);
		const redraw = (raw: string, link: string, uuid: string, picDir: string) => {
			const c = savedChat<GeminiChat>(raw, uuid, 'turns');
			return tagAccount(renderGeminiTranscript(c, link, true, savedPictures(plugin.app, chatPictures(c), picDir)), 'Main');
		};
		settings.redrawAll = '2026-12-08T10:00:00.000Z';
		asked.length = 0;
		const rr = emptyResult();
		await saveChats(plugin, [later], index, 'G/Chat', 'Raw/G', read, () => undefined, rr, { label: 'Gemini chats', fromRaw: geminiFromRaw('Main'), redraw, pictures: fetchPic });
		const now = files.get(e.md) ?? '';
		expect('redraw: Gemini note drawn again from its raw file, its saved pictures still shown, nothing fetched', !asked.length && rr.redrawnAll?.length === 1 && now.includes(`![[${dir}/Gemini picture 1-1.png]]`) && now.includes(`![[${dir}/Gemini picture 2-1.jpg]]`) && e.redrawn === settings.redrawAll, JSON.stringify({ asked, redrawn: rr.redrawnAll }));
		const again = emptyResult();
		await saveChats(plugin, [later], index, 'G/Chat', 'Raw/G', read, () => undefined, again, { label: 'Gemini chats', fromRaw: geminiFromRaw('Main'), redraw, pictures: fetchPic });
		expect('redraw: Gemini, once per ask', !again.redrawnAll);
		delete settings.redrawAll;
		// F-file-rules: pictures left out are not fetched; the note keeps their links.
		settings.fileRules = { skipGroups: ['pictures'] };
		files.delete(`${dir}/Gemini picture 2-1.jpg`);
		asked.length = 0;
		const ruled = emptyResult();
		await saveChats(plugin, [{ ...later, updated_at: '2026-03-02T12:00:00.000Z' }], index, 'G/Chat', 'Raw/G', read, () => undefined, ruled, { label: 'Gemini chats', fromRaw: geminiFromRaw('Main'), redraw, pictures: async (url: string) => (asked.push(url), null) });
		expect('file rules: Gemini pictures left out are not fetched, the note keeps the link', !asked.length && ruled.filesRuledOut === 1 && (files.get(e.md) ?? '').includes(`[view](<${G}/rd-gg/Two=s1408>)`), JSON.stringify({ asked, ruled: ruled.filesRuledOut }));
		delete settings.fileRules;
	}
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

/**
 * F-redraw-all and F-file-rules (audit 2026-12-08) through the real runGeminiSync and runStudioSync
 * on a fake vault, so the `redraw` and `pictures` options those two pass to saveChats are what is
 * tested, not a copy of them.
 */
async function redrawRulesSync() {
	const { settings } = normalizeSettings({ claude: [], gemini: [{ id: 'g1', label: 'Home', web: { folder: 'R/Chat' }, studio: { folder: 'R/Studio' } }] });
	settings.delaySeconds = 0;
	const account = settings.gemini[0]!;
	const g = account.web;
	const st = account.studio;
	const { files, vault } = fakeVault();
	const plugin = { app: { vault, secretStorage: { getSecret: () => null }, metadataCache: lookupParts(files).metadataCache, fileManager: { processFrontMatter: async () => undefined, renameFile: async () => undefined } }, settings, saveSettings: async () => undefined } as unknown as AIChatBridge;
	const G = 'https://lh3.googleusercontent.com';
	const P0 = 'http://googleusercontent.com/image_generation_content/0';
	const drawTurn = (rid: string, sec: number, url: string) => {
		const t = turn(rid, sec, 'Draw', 'x');
		const made: unknown[] = ['rc_aaa', [`Here: ${P0}`]];
		made[12] = [];
		(made[12] as unknown[])[7] = [[[[null, null, null, [null, 1, 'n.png', url]], [P0]]]];
		(t[3] as unknown[][])[0] = [made];
		return t;
	};
	const pngBytes = () => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]).buffer;
	const row = (uuid: string, name: string) => ({ uuid, name, created_at: '2026-11-01T10:00:00.000Z', updated_at: '2026-11-01T10:00:00.000Z', pinned: false });
	let chats = [row('c_0000redraw', 'Redraw me')];
	const picOf: Record<string, string> = { c_0000redraw: `${G}/gg/Redraw=s0`, c_00000large: `${G}/gg/Large=s0`, c_000000ends: `${G}/gg/Ends=s0` };
	const reads: string[] = [];
	const asked: string[] = [];
	const connect = GeminiApi.connect;
	GeminiApi.connect = async () => ({
		accountId: async () => '',
		get listCuts() { return []; },
		listChats: async (_w: unknown, _p: unknown, settled?: (page: unknown[], pinned: boolean) => boolean) => {
			settled?.([], true);
			settled?.(chats, false);
			return chats;
		},
		chatTurns: async (id: string) => (reads.push(id), [drawTurn('r1', 1767225600, picOf[id]!)]),
		picture: async (url: string) => (asked.push(url), { bytes: pngBytes(), type: 'image/png' }),
		close: () => undefined,
	} as unknown as GeminiApi);
	const log = () => files.get(settings.logPath) ?? '';
	try {
		// F-redraw-all (audit 2026-12-08): Gemini, through the redraw function gemini/sync.ts passes.
		const r0 = await runGeminiSync(plugin, account);
		const e = g.index.c_0000redraw!;
		const dir = `${dirOf(e.md)}/Attachments/${e.md.split('/').pop()!.replace(/\.md$/, '')}`;
		const embed = `![[${dir}/Gemini picture 1-1.png]]`;
		expect('redraw (real sync): set up: Gemini chat saved with its picture', !r0.stopped && r0.newCount === 1 && files.has(`${dir}/Gemini picture 1-1.png`) && (files.get(e.md) ?? '').includes(embed), `${r0.stopped ?? ''} ${[...files.keys()].join(' | ')}`);
		const older = (files.get(e.md) ?? '').split(embed).join('(picture)');
		files.set(e.md, older);
		e.noteHash = noteHash(older);
		settings.redrawAll = '2026-12-08T10:00:00.000Z';
		reads.length = 0;
		asked.length = 0;
		const r1 = await runGeminiSync(plugin, account);
		expect('redraw: Gemini (real sync) note drawn again from its raw file, saved picture embedded, nothing fetched', !r1.stopped && !reads.length && !asked.length && r1.redrawnAll?.length === 1 && (files.get(e.md) ?? '').includes(embed) && e.redrawn === settings.redrawAll, JSON.stringify({ reads, asked, redrawn: r1.redrawnAll, stopped: r1.stopped }));
		const r2 = await runGeminiSync(plugin, account);
		expect('redraw: Gemini (real sync), once per ask', !r2.redrawnAll && !reads.length && !asked.length);
		delete settings.redrawAll;

		// F-file-rules (audit 2026-12-08): a picture larger than the largest size is fetched (its size is only known then), then not saved.
		settings.fileRules = { maxMb: 0.000001 };
		chats = [...chats, row('c_00000large', 'Large picture')];
		asked.length = 0;
		const r3 = await runGeminiSync(plugin, account);
		const big = g.index.c_00000large;
		const bigNote = big ? files.get(big.md) ?? '' : '';
		const bigSaved = [...files.keys()].filter((p) => p.includes('Large picture') && p.includes('/Attachments/'));
		expect('file rules: Gemini largest size: the picture is fetched, then not saved; the note keeps its web link', asked.join() === picOf.c_00000large && !bigSaved.length && r3.filesRuledOut === 1 && bigNote.includes(`[view](<${picOf.c_00000large}>)`), JSON.stringify({ asked, bigSaved, ruled: r3.filesRuledOut }));
		expect('file rules: Gemini largest size: the log says how many pictures the rules left out', log().includes('1 picture left out by your file rules'), log().split('\n').slice(-2).join(' / '));

		// F-file-rules (audit 2026-12-08): an extra ending ("png") leaves a picture saved as .png out.
		// The picture is judged by its name without ending, so the ending must come from its type or bytes.
		settings.fileRules = { skipEndings: 'png' };
		chats = [...chats, row('c_000000ends', 'Ends picture')];
		asked.length = 0;
		const r4 = await runGeminiSync(plugin, account);
		const endsSaved = [...files.keys()].filter((p) => p.includes('Ends picture') && p.endsWith('.png'));
		// The "Large picture" chat, left out under the rules before, is judged again under the new ones (parity, 2026-12-08): left out by "png" too.
		expect('file rules: Gemini extra endings: a picture that would be saved as .png is left out by "png"', !endsSaved.length && r4.filesRuledOut === 2 && asked.includes(picOf.c_00000large!), JSON.stringify({ endsSaved, ruled: r4.filesRuledOut, asked }));

		// F-file-rules (2026-12-08, parity): a picture left out by the rules is fetched at the next
		// sync once the rules change, although the chat did not change; no chat request for it.
		settings.fileRules = { skipGroups: ['pictures'] };
		picOf.c_000000ruled = `${G}/gg/Ruled=s0`;
		chats = [...chats, row('c_000000ruled', 'Ruled picture')];
		asked.length = 0;
		const r5 = await runGeminiSync(plugin, account);
		const ruled = g.index.c_000000ruled!;
		const rDir = `${dirOf(ruled.md)}/Attachments/${ruled.md.split('/').pop()!.replace(/\.md$/, '')}`;
		const rEmbed = `![[${rDir}/Gemini picture 1-1.png]]`;
		expect('file rules: Gemini set up: picture left out by the pictures group, not fetched, chat marked', !r5.stopped && !asked.length && !files.has(`${rDir}/Gemini picture 1-1.png`) && !!ruled.ruledUnder && !g.index.c_0000redraw!.ruledUnder, JSON.stringify({ asked, ruledUnder: ruled.ruledUnder, stopped: r5.stopped }));
		delete settings.fileRules;
		reads.length = 0;
		asked.length = 0;
		const r6 = await runGeminiSync(plugin, account);
		expect('file rules: Gemini rules removed: the picture left out is saved at the next sync and the note embeds it, without a chat request', !r6.stopped && !reads.length && asked.includes(picOf.c_000000ruled) && files.has(`${rDir}/Gemini picture 1-1.png`) && (files.get(ruled.md) ?? '').includes(rEmbed) && !ruled.ruledUnder && r6.unchanged === chats.length, JSON.stringify({ reads, asked, unchanged: r6.unchanged, stopped: r6.stopped }));
		asked.length = 0;
		const r7 = await runGeminiSync(plugin, account);
		expect('file rules: Gemini then quiet: nothing fetched again at the next sync', !r7.stopped && !reads.length && !asked.length && !r7.picturesSaved, JSON.stringify({ reads, asked, saved: r7.picturesSaved }));
	} finally {
		GeminiApi.connect = connect;
		delete settings.redrawAll;
		delete settings.fileRules;
	}

	// AI Studio, through runStudioSync: a prompt whose code drew a picture (its bytes are in the prompt).
	const png = Buffer.from(new Uint8Array(pngBytes())).toString('base64');
	const chunk = (fields: Record<number, unknown>) => { const c: unknown[] = new Array(33).fill(null); for (const [k, v] of Object.entries(fields)) c[Number(k)] = v; return c; };
	const promptOf = (id: string, title: string) => {
		const rows = [chunk({ 0: 'Plot it', 8: 'user' }), chunk({ 8: 'model', 12: ['image/png', png] }), chunk({ 0: 'Done.', 8: 'model' })];
		return readPrompt([[id, null, null, [null, null, 'gemini-4'], [title, null, null, null, [['1788164186', 0]]], null, null, null, null, null, null, null, null, [rows]]], id);
	};
	let prompts = [{ uuid: 'prompts/redraw-studio-0001', name: 'Studio plot', created_at: '2026-11-02T10:00:00.000Z', updated_at: '2026-11-02T10:00:00.000Z' }];
	const sReads: string[] = [];
	const sConnect = StudioApi.connect;
	StudioApi.connect = async () => ({
		listPrompts: async (_w: unknown, _p: unknown, settled?: (page: ListItem[]) => boolean) => (settled?.(prompts), prompts),
		prompt: async (id: string) => (sReads.push(id), promptOf(id, prompts.find((p) => p.uuid === id)!.name)),
		close: () => undefined,
	} as unknown as StudioApi);
	try {
		const s0 = await runStudioSync(plugin, account);
		const e = st.index['prompts/redraw-studio-0001']!;
		const dir = `${dirOf(e.md)}/Attachments/${e.md.split('/').pop()!.replace(/\.md$/, '')}`;
		const embed = `![[${dir}/AI Studio picture 1.png]]`;
		expect('redraw (real sync): set up: AI Studio prompt saved with its picture', !s0.stopped && s0.newCount === 1 && files.has(`${dir}/AI Studio picture 1.png`) && (files.get(e.md) ?? '').includes(embed), `${s0.stopped ?? ''} ${[...files.keys()].filter((p) => p.startsWith('R/Studio')).join(' | ')}`);
		// F-redraw-all (audit 2026-12-08): AI Studio, through the redraw function studio/sync.ts passes.
		const older = (files.get(e.md) ?? '').split(embed).join('(picture)');
		files.set(e.md, older);
		e.noteHash = noteHash(older);
		settings.redrawAll = '2026-12-08T11:00:00.000Z';
		sReads.length = 0;
		const s1 = await runStudioSync(plugin, account);
		expect('redraw: AI Studio note drawn again from its raw file, saved picture embedded, nothing fetched', !s1.stopped && !sReads.length && s1.redrawnAll?.length === 1 && (files.get(e.md) ?? '').includes(embed) && e.redrawn === settings.redrawAll, JSON.stringify({ sReads, redrawn: s1.redrawnAll, stopped: s1.stopped }));
		const s2 = await runStudioSync(plugin, account);
		expect('redraw: AI Studio, once per ask', !s2.redrawnAll && !sReads.length);
		delete settings.redrawAll;

		// F-file-rules (audit 2026-12-08): AI Studio pictures left out by the "pictures" group.
		settings.fileRules = { skipGroups: ['pictures'] };
		prompts = [...prompts, { uuid: 'prompts/ruled-studio-0002', name: 'Studio ruled', created_at: '2026-11-03T10:00:00.000Z', updated_at: '2026-11-03T10:00:00.000Z' }];
		const s3 = await runStudioSync(plugin, account);
		const ruled = st.index['prompts/ruled-studio-0002'];
		const ruledNote = ruled ? files.get(ruled.md) ?? '' : '';
		const ruledSaved = [...files.keys()].filter((p) => p.includes('Studio ruled') && p.includes('/Attachments/'));
		expect('file rules: AI Studio picture left out by the pictures group is not saved, the note says so', !!ruled && !ruledSaved.length && s3.filesRuledOut === 1 && ruledNote.includes('*(Picture, not saved)*'), JSON.stringify({ ruledSaved, ruled: s3.filesRuledOut }));

		// F-file-rules (2026-12-08, parity): rules removed, the prompt unchanged: its picture is saved
		// from the raw file at the next sync (its bytes are in the prompt), no prompt request.
		delete settings.fileRules;
		sReads.length = 0;
		const s4 = await runStudioSync(plugin, account);
		const rDir = `${dirOf(ruled!.md)}/Attachments/${ruled!.md.split('/').pop()!.replace(/\.md$/, '')}`;
		expect('file rules: AI Studio rules removed: the picture left out is saved at the next sync and the note embeds it, without a prompt request', !s4.stopped && !sReads.length && files.has(`${rDir}/AI Studio picture 1.png`) && (files.get(ruled!.md) ?? '').includes(`![[${rDir}/AI Studio picture 1.png]]`) && !ruled!.ruledUnder && s4.picturesSaved === 1, JSON.stringify({ sReads, saved: s4.picturesSaved, stopped: s4.stopped }));
		const s5 = await runStudioSync(plugin, account);
		expect('file rules: AI Studio then quiet: nothing saved again at the next sync', !s5.stopped && !sReads.length && !s5.picturesSaved && !e.ruledUnder, JSON.stringify({ sReads, saved: s5.picturesSaved }));
	} finally {
		StudioApi.connect = sConnect;
		delete settings.redrawAll;
		delete settings.fileRules;
	}
}

/** #180: a chat whose indented raw file is longer than JavaScript allows for one text. */
async function hugeChats() {
	const small = { id: 'c_1', turns: [{ a: [1, 2] }] };
	expect('#180 raw file: a normal chat is indented as before', rawJson(small) === JSON.stringify(small, null, '\t'));
	// Really too long: 270,000 rows 2,000 levels deep are 0.5 MB, but over 540 million characters with tabs.
	let rows: unknown = new Array(270_000).fill(0);
	for (let i = 0; i < 2000; i++) rows = [rows];
	const deep = { id: 'c_2', raw: rows };
	let error: unknown = null;
	try {
		JSON.stringify(deep, null, '\t');
	} catch (e) {
		error = e;
	}
	expect('#180 raw file: set up: the indented text is too long', error instanceof RangeError, String(error));
	expect('#180 raw file: a huge chat is saved without indentation, whole', rawJson(deep) === JSON.stringify(deep));
	let other: unknown = null;
	try {
		rawJson({ toJSON: () => { throw new TypeError('x'); } });
	} catch (e) {
		other = e;
	}
	expect('#180 raw file: any other error is not hidden', other instanceof TypeError);

	// The real syncs: "Huge" is too long with indentation, "Endless" without it too, "After" is normal.
	const { settings } = normalizeSettings({ claude: [], gemini: [{ id: 'g1', label: 'Home', web: { folder: 'H/Chat' }, studio: { folder: 'H/Studio' } }] });
	settings.delaySeconds = 0;
	const account = settings.gemini[0]!;
	const { files, vault } = fakeVault();
	const plugin = { app: { vault, secretStorage: { getSecret: () => null }, metadataCache: lookupParts(files).metadataCache, fileManager: { processFrontMatter: async () => undefined, renameFile: async () => undefined } }, settings, saveSettings: async () => undefined } as unknown as AIChatBridge;
	const row = (uuid: string, name: string, day: number) => ({ uuid, name, created_at: `2026-11-0${day}T10:00:00.000Z`, updated_at: `2026-11-0${day}T10:00:00.000Z`, pinned: false });
	const chats = [row('c_00000huge', 'Huge', 3), row('c_00endless', 'Endless', 2), row('c_0000after', 'After', 1)];
	const prompts = [row('prompts/huge-studio-0001', 'Huge', 3), row('prompts/endless-studio-02', 'Endless', 2), row('prompts/after-studio-0003', 'After', 1)];
	const reads: string[] = [];
	const chunk = (text: string, role: string) => { const c: unknown[] = new Array(33).fill(null); c[0] = text; c[8] = role; return c; };
	const connect = GeminiApi.connect;
	const sConnect = StudioApi.connect;
	const stringify = JSON.stringify;
	GeminiApi.connect = async () => ({
		accountId: async () => '',
		get listCuts() { return []; },
		listChats: async (_w: unknown, _p: unknown, settled?: (page: unknown[], pinned: boolean) => boolean) => (settled?.([], true), settled?.(chats, false), chats),
		chatTurns: async (id: string) => (reads.push(id), [turn('r1', 1767225600, 'Question', 'Answer')]),
		close: () => undefined,
	} as unknown as GeminiApi);
	StudioApi.connect = async () => ({
		listPrompts: async (_w: unknown, _p: unknown, settled?: (page: ListItem[]) => boolean) => (settled?.(prompts), prompts),
		prompt: async (id: string) => (reads.push(id), readPrompt([[id, null, null, [null, null, 'gemini-4'], [prompts.find((p) => p.uuid === id)!.name, null, null, null, [['1788164186', 0]]], null, null, null, null, null, null, null, null, [[chunk('Question', 'user'), chunk('Answer', 'model')]]]], id)),
		close: () => undefined,
	} as unknown as StudioApi);
	JSON.stringify = ((v: unknown, r?: null, indent?: string) => {
		const title = (v as { raw?: unknown; title?: string } | null)?.raw !== undefined ? (v as { title?: string }).title : undefined;
		if (title === 'Endless' || (title === 'Huge' && indent)) throw new RangeError('Invalid string length');
		return stringify(v, r, indent);
	}) as typeof JSON.stringify;
	try {
		for (const [name, index, run] of [['Gemini', account.web.index, runGeminiSync], ['AI Studio', account.studio.index, runStudioSync]] as const) {
			reads.length = 0;
			const r = await run(plugin, account);
			const of = (title: string) => Object.values(index).find((e) => e.title === title);
			const huge = files.get(of('Huge')?.json ?? '') ?? '';
			expect(`#180 ${name}: the sync goes on past a huge chat and saves the ones after it`, !r.stopped && r.newCount === 2 && !!of('Huge') && !!of('After'), `${r.stopped ?? ''} new ${r.newCount}`);
			expect(`#180 ${name}: the huge chat's raw file has no indentation, the normal one does`, huge.startsWith('{"') && !huge.includes('\n') && (files.get(of('After')?.json ?? '') ?? '').startsWith('{\n\t"'));
			expect(`#180 ${name}: one too long even so is skipped and named`, r.failed.join() === 'Endless' && !of('Endless'), r.failed.join());
			files.delete(of('Huge')!.md);
			reads.length = 0;
			const again = await run(plugin, account);
			expect(`#180 ${name}: its deleted note comes back from that raw file, without fetching it`, !again.stopped && (files.get(of('Huge')!.md) ?? '').includes('Answer') && !reads.some((id) => /huge/.test(id)), `${again.stopped ?? ''} ${reads.join()}`);
		}
	} finally {
		JSON.stringify = stringify;
		GeminiApi.connect = connect;
		StudioApi.connect = sConnect;
	}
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
	chatLinks();
	await blockedSync();
	await pinnedCutSync();
	blockedSettings();
	await blockedPanelAndDialog();
	reasoningSwitch();
	textAsWritten();
	await geminiPictures();
	await pictureTabFails();
	studioCode();
	await redrawRulesSync();
	await hugeChats();

	console.log(failures ? `\n${failures} FAILED` : '\nall passed');
	if (failures) process.exit(1);
}

void main();
