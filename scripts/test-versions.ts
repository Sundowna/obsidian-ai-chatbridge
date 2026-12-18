// Offline test of the one-note-per-chat rule (src/versions.ts) and of the shared save used by
// Gemini and AI Studio. Run: npm run test:versions

import { Platform, TFile, TFolder } from 'obsidian';
import { emptyResult, geminiFromRaw, saveChats, type Saved } from '../src/gemini/save';
import { followRename } from '../src/follow';
import { normalizeSettings } from '../src/migrate';
import { localStamp, modelProperty } from '../src/naming';
import { renderGptTranscript } from '../src/chatgpt/transcript';
import { renderTranscript } from '../src/transcript';
import { hermesRawMoves, googleRawMoves } from '../src/raw-move';
import { allEntries, refreshEntries, relinkMissing, webEntries } from '../src/reindex';
import type { IndexEntry, ListItem } from '../src/types';
import { addVersion, bodyOf, carryProperties, continues, holdsAllWords, withFlag, keepNoteAsVersion, keepVersion, noteHash, splitNote, versionPath, wasEdited, withVersionInfo, writeNote } from '../src/versions';
import { findFile, freeFileName } from '../src/vaultio';
import { retrofitPromptBoxes } from '../src/prompt-box-retrofit';
import { boxPrompts, FOLD_TITLE, isBoxedYouHeading, LONG_CHARS, LONG_LINES, setPromptBox, unboxPrompts } from '../src/prompt-box';
import { followTitle, renamedStem } from '../src/title-follow';
import { lookupParts, readWrite } from './fake-vault';

let failures = 0;
function expect(label: string, ok: boolean, detail = '') {
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
	if (!ok) failures++;
}

function fakeVault() {
	const files = new Map<string, string>();
	const mtimes = new Map<string, number>();
	const vault = {
		getAbstractFileByPath: (p: string) => (files.has(p) ? Object.assign(new TFile(p, { size: files.get(p)!.length }), { stat: { size: files.get(p)!.length, mtime: mtimes.get(p) } }) : null),
		createFolder: async () => undefined,
		create: async (p: string, d: string) => {
			if (files.has(p)) throw new Error('exists ' + p);
			files.set(p, d);
		},
		...readWrite(files),
		getFiles: lookupParts(files).getFiles,
	};
	const app = { vault, metadataCache: lookupParts(files).metadataCache } as never;
	return { files, mtimes, app };
}

const note = (body: string, extra = '') => `---\nuuid: abc\nupdated: 2026-11-07T10:00:00Z\nraw: "[[x.json]]"\n${extra}unread: true\n---\n${body}`;

// --- text ------------------------------------------------------------------------------------
{
	const parts = splitNote(note('## You\n\nHi\n'));
	expect('split: properties and body', parts?.fm.length === 4 && parts.body === '## You\n\nHi\n');
	expect('split: no properties -> null', splitNote('just text') === null && splitNote('---\nopen only') === null);
	expect('body: line ends and trailing space do not count', bodyOf(note('A\r\nB\n\n')) === 'A\nB' && noteHash(note('A\nB')) === noteHash(note('A\r\nB\n   \n')));
	expect('hash: properties do not count, text does', noteHash(note('A')) === noteHash(note('A', 'tags: [x]\n').replace('unread: true', 'unread: false')) && noteHash(note('A')) !== noteHash(note('B')));

	const old = note('old text', 'tags:\n  - mine\n  - keep\naliases: [Short]\nearlier_versions: 1\nearlier_raw:\n  - "[[gone.json]]"\n').replace('unread: true', 'unread: false');
	const carried = carryProperties(old, note('new text').replace('2026-11-07T10', '2026-11-08T09'));
	expect('carry: your properties stay, with their list lines', carried.includes('tags:\n  - mine\n  - keep\naliases: [Short]\n'), carried);
	expect('carry: the plugin\'s properties take the new value', carried.includes('updated: 2026-11-08T09:00:00Z') && carried.includes('unread: true') && carried.endsWith('---\nnew text'));
	expect('carry: old version info is not carried', !carried.includes('gone.json') && !carried.includes('earlier_versions'));
	expect('carry: "unread" kept when asked', carryProperties(old, note('new text'), ['unread']).includes('unread: false'));
	expect('carry: a note without properties is left to the new text', carryProperties('plain', note('x')) === note('x'));

	const v = [{ at: '2026-11-07T10:00:00Z', files: ['Raw/C/x (version 2026-11-07 1100).json'] }, { at: '2026-11-08T10:00:00Z', files: ['Raw/C/x (version 2026-11-08 1100).json', 'Raw/C/x (version 2026-11-08 1100) (older 1).json'] }];
	const info = withVersionInfo(note('t'), v, 'C');
	expect('info: count and one link per version, before "unread"', info.includes('earlier_versions: 2\nearlier_raw:\n  - "[[Raw/C/x (version 2026-11-07 1100).json]]"\n  - "[[Raw/C/x (version 2026-11-08 1100).json]]"\nunread: true\n---\nt'), info);
	expect('info: raw file next to the note is linked by name', withVersionInfo(note('t'), [{ at: 'x', files: ['C/x (version a).json'] }], 'C').includes('  - "[[x (version a).json]]"'));
	expect('info: none -> note unchanged', withVersionInfo(note('t'), [], 'C') === note('t') && withVersionInfo(note('t'), undefined, 'C') === note('t'));
	expect('info: written again, not twice', withVersionInfo(info, v.slice(0, 1), 'C').split('earlier_versions').length === 2 && withVersionInfo(info, v.slice(0, 1), 'C').includes('earlier_versions: 1\n'));

	const at = '2026-11-07T10:05:00Z';
	const s = localStamp(at);
	expect('path: main file', versionPath('Raw/C/2026-11-07 Title.json', '2026-11-07 Title', at) === `Raw/C/2026-11-07 Title (version ${s}).json`);
	expect('path: ChatGPT older part keeps its ending', versionPath('Raw/C/T (older 2).json', 'T', at) === `Raw/C/T (version ${s}) (older 2).json`);
	expect('path: desktop .jsonl, second of the same minute', versionPath('R/T.jsonl', 'T', at, 2) === `R/T (version ${s} 2).jsonl`);
	expect('path: a stamp that is no date is made file-safe', versionPath('R/T.json', 'T', '12:7') === 'R/T (version 12-7).json');

	expect('edited: by fingerprint', wasEdited(note('mine'), undefined, { lastHash: noteHash(note('theirs')) }) && !wasEdited(note('same', 'tags: [a]\n'), undefined, { lastHash: noteHash(note('same')) }));
	{
		// The plugin's own prompt box must not count as your edit when its fingerprint was lost (seen 2026-12-02: 82 notes).
		const plain = '---\nuuid: x\n---\n## You · 2026-11-06 10:00\n\nHello there\n\n## ChatGPT\n\nHi\n';
		const boxed = boxPrompts(plain);
		expect('edited: a note only boxed or unboxed by the plugin is not', boxed !== plain && !wasEdited(boxed, undefined, { lastHash: noteHash(plain) }) && !wasEdited(plain, undefined, { lastHash: noteHash(boxed) }));
		expect('edited: a boxed note with your words in it is', wasEdited(`${boxed}mine`, undefined, { lastHash: noteHash(plain) }));
	}
	expect('edited: no fingerprint -> by time, two minutes of slack', wasEdited('x', Date.parse('2026-11-07T10:03:00Z'), { lastSynced: '2026-11-07T10:00:00Z' }) && !wasEdited('x', Date.parse('2026-11-07T10:01:00Z'), { lastSynced: '2026-11-07T10:00:00Z' }));
	const t1 = '## You · 10:00\n\nHi\n\n## Claude · 10:01\n\nHello\n';
	const t2 = `${t1}\n## You · 11:00\n\nMore\n`;
	const late = Date.parse('2026-11-08T08:00:00Z');
	const legacy = { lastSynced: '2026-11-07T10:00:00Z' };
	expect('continues: a chat that went on holds every old turn', continues(note(t1), note(t2)) && continues(note(`${t1}\n## Files\n\n📎 [[a.png]]\n`), note(t2)) && !continues(note(t2), note(t1)));
	expect('continues: a changed word in an old turn is noticed', !continues(note(t1.replace('Hello', 'Hello, my remark')), note(t2)));
	expect('edited, no fingerprint: file changed later but the text is all still there -> not edited', !wasEdited(note(t1), late, legacy, note(t2)));
	expect('edited, no fingerprint: file changed later and the text differs -> edited', wasEdited(note(t1.replace('Hello', 'Hello, my remark')), late, legacy, note(t2)));
	expect('edited, no fingerprint: text differs but the file was never touched -> not edited (rendered differently now)', !wasEdited(note(t1.replace('Hello', 'Hallo')), Date.parse('2026-11-07T10:01:00Z'), legacy, note(t2)));
	{
		// Notes from before fingerprints, drawn the way the plugin drew them then, against today's drawing.
		const oldDraw = '## Human · 2026-11-05 12:40\n\nPlease look at [[30 Sources/x/Pasted text.txt|Pasted text.txt]]\n\n*Attachment: 1_image.png*\n\n## Claude · 2026-11-05 12:41\n\n*(2 tool steps)*\n\n## What I found\n\nIt works, see [the page](https://example.com/a).\n\n*[image – see raw JSON]*\n\n## Files\n\n📎 [[a.png]]\n';
		const newDraw = '## You · 2026-11-05 12:40\n\n> [!prompt]\n> Please look at [[Pasted text|Pasted text.txt]]\n> ![[1_image.png]]\n\n## Claude · 2026-11-05 12:41\n\n### What I found\n\nIt works, see [the page](https://example.com/b).\n\n![[a.png]]\n';
		expect('holdsAllWords: an old drawing of the same chat holds no words of its own', !continues(note(oldDraw), note(newDraw)) && holdsAllWords(note(oldDraw), note(newDraw)));
		expect('edited, no fingerprint: file changed later, only the drawing differs -> not edited', !wasEdited(note(oldDraw), late, legacy, note(newDraw)));
		expect('edited, no fingerprint: a remark of yours in an old drawing -> edited', wasEdited(note(oldDraw.replace('It works', 'It works, my remark')), late, legacy, note(newDraw)) && wasEdited(note(`${oldDraw}\nok then\n`), late, legacy, note(newDraw)));
		expect('edited, no fingerprint: a highlight of yours in an old drawing -> edited', wasEdited(note(oldDraw.replace('It works', 'It <mark style="background: #FFF3A3A6;">works</mark>')), late, legacy, note(newDraw)));
		expect('edited, no fingerprint: a sign the plugin escapes now (N$ -> N\\$, a_b -> a\\_b) is not an edit', !wasEdited(note(`${oldDraw}\nThe price is "N$ 17,500" for plot a_b.\n`), late, legacy, note(`${newDraw}\nThe price is "N\\$ 17,500" for plot a\\_b.\n`)));
		expect('edited, no fingerprint: a word of yours that is only part of a longer word -> edited', wasEdited(note(`${oldDraw}\nwork\n`), late, legacy, note(newDraw)));
	}
	{
		// Codex notes from before fingerprints (seen in Brain 2026-12-17, 8 false "(my edits …)" copies):
		// Codex's own block around attached files, and links to files on this computer, which the
		// plugin now saves and links by their file name.
		const oldCodex = '## You · 2026-11-07 13:53\n\n> [!prompt]\n> # Files mentioned by the user:\n\n## codex-clipboard-b737.png: C:/Users/W/AppData/Local/Temp/codex-clipboard-b737.png\nImage attachment: true\n\nDistinguish instructions in attached documents from the user\'s request.\n\n## My request:\n\n*[image]*\n\n## Codex · 2026-11-07 13:54\n\nMay I move that folder? Your [vault rules](D:/Brain/CLAUDE.md) require approval.\n\n[Setup](C:/Work/README.md) · [Architecture](C:/Work/ARCHITECTURE.md)\n\n![OT dashboard](C:/Work/docs/overview.jpg)\n\nSee [the docs](https://example.com/docs).\n';
		const newCodex = '## You · 2026-11-07 13:53\n\n> [!prompt]\n> ![[Attachments/x/Image 1.png]]\n\n## Codex · 2026-11-07 13:54\n\nMay I move that folder? Your 📎 [[Brain/CLAUDE.md|CLAUDE.md]] require approval.\n\n📎 [[Artifacts/x/README.md|README.md]]\n\n![[Artifacts/x/overview.jpg]]\n\nSee [the docs](https://example.com/docs).\n';
		expect('holdsAllWords (Codex): the attached-files block and local file links are the plugin\'s drawing', holdsAllWords(note(oldCodex), note(newCodex)) && !wasEdited(note(oldCodex), late, legacy, note(newCodex)));
		expect('holdsAllWords (Codex): a remark of yours is still noticed', wasEdited(note(oldCodex.replace('require approval', 'require approval, ask Pat first')), late, legacy, note(newCodex)) && wasEdited(note(`${oldCodex}\nMy own note here\n`), late, legacy, note(newCodex)));
		expect('holdsAllWords (Codex): a web link\'s words still count', wasEdited(note(oldCodex.replace('[the docs]', '[the old docs]')), late, legacy, note(newCodex)));
		expect('holdsAllWords (Codex): words next to a local link still count', wasEdited(note(oldCodex.replace('Your [vault rules]', 'Your strict [vault rules]')), late, legacy, note(newCodex)));
	}
	expect('edited: nothing known -> not edited', !wasEdited('x', undefined, {}) && !wasEdited('x', 9e15, { lastSynced: '2026-11-07T10:00:00Z', unedited: true }));
	expect('versions list: the same version is listed once', addVersion({ versions: v.slice(0, 1) }, v[0]!)!.length === 1 && addVersion({ versions: v.slice(0, 1) }, v[1]!)!.length === 2 && addVersion(undefined, null) === undefined);
}

(async () => {
	// --- keeping the earlier raw file ---------------------------------------------------------
	{
		const { files, app } = fakeVault();
		const at = '2026-11-07T10:05:00Z';
		const s = localStamp(at);
		expect('keep: no file -> nothing', (await keepVersion(app, ['R/T.json'], at)) === null);
		files.set('R/T.json', 'v1');
		files.set('R/T (older 1).json', 'v1-older');
		const kept = await keepVersion(app, ['R/T.json', 'R/T (older 1).json', 'R/T (older 2).json'], at, 'v2');
		expect('keep: main and its parts copied, a missing part skipped', JSON.stringify(kept?.files) === JSON.stringify([`R/T (version ${s}).json`, `R/T (version ${s}) (older 1).json`]) && files.get(kept!.files[0]!) === 'v1' && files.get(kept!.files[1]!) === 'v1-older');
		expect('keep: the main file is not touched', files.get('R/T.json') === 'v1');
		const again = await keepVersion(app, ['R/T.json', 'R/T (older 1).json'], at, 'v2');
		expect('keep: run twice -> same copies, nothing new', JSON.stringify(again) === JSON.stringify(kept) && files.size === 4);
		files.set('R/T.json', 'v2'); // the run was stopped right after writing the new content
		const resumed = await keepVersion(app, ['R/T.json', 'R/T (older 1).json'], at, 'v2');
		expect('keep: stopped after the new content was written -> the copy from before is the version', resumed?.files[0] === kept!.files[0] && files.size === 4);
		files.set('R/U.json', 'same');
		expect('keep: the same content again -> no version', (await keepVersion(app, ['R/U.json'], at, 'same')) === null && files.size === 5);
		files.set(`R/U (version ${s}).json`, 'someone else');
		files.set('R/U.json', 'u1');
		const numbered = await keepVersion(app, ['R/U.json'], at, 'u2');
		expect('keep: name taken by other content -> numbered', numbered?.files[0] === `R/U (version ${s} 2).json` && files.get(`R/U (version ${s}).json`) === 'someone else');

		files.set('N/Old.md', note('hermes text'));
		const asJson = await keepNoteAsVersion(app, 'N/Old.md', 'R/N/Old.json', at);
		const parsed = JSON.parse(files.get(asJson!.files[0]!)!) as { format: string; markdown: string };
		expect('keep note: old note text wrapped as JSON where the raw versions go', asJson?.files[0] === `R/N/Old (version ${s}).json` && parsed.format === 'ai-chatbridge-note' && parsed.markdown === note('hermes text'));
		expect('keep note: twice -> one file', (await keepNoteAsVersion(app, 'N/Old.md', 'R/N/Old.json', at))?.files[0] === asJson!.files[0]);
	}

	// --- writing the note -------------------------------------------------------------------------
	{
		const { files, mtimes, app } = fakeVault();
		const now = new Date('2026-11-09T12:00:00Z');
		const first = await writeNote(app, 'C/T.md', note('v1'), { policy: 'copy' });
		expect('note: created', first.outcome === 'created' && first.hash === noteHash(note('v1')) && files.get('C/T.md') === note('v1'));
		const second = await writeNote(app, 'C/T.md', note('v2'), { policy: 'copy', lastHash: first.hash });
		expect('note: updated in place, no copy', second.outcome === 'updated' && !second.copy && files.get('C/T.md') === note('v2') && files.size === 1);
		const mtimeSame = mtimes.get('C/T.md');
		const sameWrite = await writeNote(app, 'C/T.md', note('v2'), { policy: 'copy', lastHash: second.hash });
		expect('note: already reads so, nothing written, outcome "same"', sameWrite.outcome === 'same' && sameWrite.hash === second.hash && !sameWrite.copy && files.get('C/T.md') === note('v2') && mtimes.get('C/T.md') === mtimeSame);

		files.set('C/T.md', note('v2 and my remark', 'tags: [mine]\n'));
		const third = await writeNote(app, 'C/T.md', note('v3'), { policy: 'copy', lastHash: second.hash, now });
		const copyName = `C/T (my edits ${localStamp(now.toISOString())}).md`;
		expect('edited, copy: your version saved first, then updated', third.copy === copyName && files.get(copyName) === note('v2 and my remark', 'tags: [mine]\n') && bodyOf(files.get('C/T.md')!) === 'v3' && files.get('C/T.md')!.includes('tags: [mine]'));

		files.set('C/T.md', note('v3 edited again'));
		const kept = await writeNote(app, 'C/T.md', note('v4'), { policy: 'keep', lastHash: third.hash, now });
		expect('edited, keep: note untouched, old fingerprint stays', kept.outcome === 'kept' && kept.hash === third.hash && files.get('C/T.md') === note('v3 edited again') && files.size === 2);
		const over = await writeNote(app, 'C/T.md', note('v4'), { policy: 'overwrite', lastHash: third.hash, now });
		expect('edited, overwrite: replaced, no copy', over.outcome === 'updated' && !over.copy && files.get('C/T.md') === note('v4') && files.size === 2);

		// Saved before fingerprints existed: the file's time decides.
		files.set('C/L.md', note('legacy'));
		mtimes.set('C/L.md', Date.parse('2026-11-07T10:00:30Z'));
		const clean = await writeNote(app, 'C/L.md', note('legacy 2'), { policy: 'copy', lastSynced: '2026-11-07T10:00:00Z', now });
		expect('legacy, untouched since its sync: updated, no copy', clean.outcome === 'updated' && !clean.copy);
		mtimes.set('C/L.md', Date.parse('2026-11-08T08:00:00Z'));
		const touched = await writeNote(app, 'C/L.md', note('legacy 3'), { policy: 'copy', lastSynced: '2026-11-07T10:00:00Z', now });
		expect('legacy, changed later and its text is not in the new one: your version kept as a copy', !!touched.copy && files.get(touched.copy!) === note('legacy 2'));
		files.set('C/M.md', note('## You\n\nHi\n').replace('unread: true', 'unread: false'));
		mtimes.set('C/M.md', Date.parse('2026-11-08T08:00:00Z'));
		const grown = await writeNote(app, 'C/M.md', note('## You\n\nHi\n\n## Claude\n\nHello\n'), { policy: 'copy', lastSynced: '2026-11-07T10:00:00Z', now });
		expect('legacy, changed later (unread ticked) but the chat only went on: updated, no copy', grown.outcome === 'updated' && !grown.copy && files.get('C/M.md')!.includes('Hello'));

		// The same text again (a recovery): nothing is an edit, "unread" can stay.
		files.set('C/S.md', note('same').replace('unread: true', 'unread: false'));
		const same = await writeNote(app, 'C/S.md', note('same'), { policy: 'copy', lastHash: 'something else', keep: ['unread'], now });
		expect('same text: no copy, your "unread" stays', same.outcome === 'same' && !same.copy && files.get('C/S.md')!.includes('unread: false'));
	}

	// --- Claude's reasoning in the note: only with the account's switch on ---------------------------
	{
		const chat = { uuid: 'c1', name: 'T', created_at: '2026-11-06T09:00:00Z', updated_at: '2026-11-06T10:00:00Z', chat_messages: [
			{ uuid: 'm0', sender: 'human', text: 'Why?', content: [{ type: 'text', text: 'Why?' }], created_at: '2026-11-06T09:00:00Z' },
			{ uuid: 'm1', sender: 'assistant', text: '', created_at: '2026-11-06T09:00:05Z', content: [
				{ type: 'thinking', thinking: 'First line.\nSecond line.' }, { type: 'redacted_thinking', data: 'hidden-data' }, { type: 'thinking', thinking: '  ' }, { type: 'text', text: 'Because.' }] },
		] };
		const off = renderTranscript(chat as never, { jsonFileName: 'c.json' });
		const on = renderTranscript(chat as never, { jsonFileName: 'c.json', showReasoning: true });
		expect('reasoning: left out of the note by default', !off.includes('First line') && !off.includes('[!note]') && off.includes('Because.'));
		expect('reasoning: with the switch on it is folded above the answer', on.includes('> [!note]- Reasoning\n> First line.\n> Second line.\n\nBecause.'), on);
		expect('reasoning: hidden and empty reasoning is never shown', !on.includes('hidden-data') && on.split('[!note]').length === 2);
	}

	// --- a yes/no property flipped in place (pinned, starred) ---------------------------------------
	{
		const note = '---\nuuid: x\ntags:\n  - mine\nmodel: "m"\nraw: "[[x.json]]"\nunread: false\n---\nbody --- with dashes\n';
		const on = withFlag(note, 'pinned', true);
		expect('flag: set before model and raw, everything else untouched', on === '---\nuuid: x\ntags:\n  - mine\npinned: true\nmodel: "m"\nraw: "[[x.json]]"\nunread: false\n---\nbody --- with dashes\n', on);
		expect('flag: setting it twice changes nothing; removing it gives the note back', withFlag(on, 'pinned', true) === on && withFlag(on, 'pinned', false) === note && withFlag(note, 'pinned', false) === note);
		expect('flag: a note without properties is left alone', withFlag('just text', 'pinned', true) === 'just text');
	}

	// --- the model property of a chat note ---------------------------------------------------------
	{
		expect('model: none known gives no line', modelProperty([undefined, '', '  ', 5]).length === 0);
		expect('model: one model is a plain value', modelProperty(['gpt-6', 'gpt-6']).join('|') === 'model: "gpt-6"');
		expect('model: several are a list, each once, in the order used', modelProperty(['a', 'b', 'a']).join('|') === 'model:|  - "a"|  - "b"');
		const msg = (role: string, model?: string) => ({ id: role + String(model), author: { role }, create_time: 1795000000, content: { content_type: 'text', parts: ['Hi'] }, metadata: model ? { model_slug: model } : {} });
		const gpt = (messages: unknown[], extra: object = {}) => renderGptTranscript({ conversation_id: 'c1', title: 'T', create_time: 1795000000, update_time: 1795000000, gizmo_id: null, messages, ...extra } as never, { jsonFileName: 'c.json' }).split('---')[1]!;
		expect('model: a ChatGPT note names the models that answered', gpt([msg('user'), msg('assistant', 'gpt-6-thinking'), msg('user'), msg('assistant', 'gpt-6')]).includes('\nmodel:\n  - "gpt-6-thinking"\n  - "gpt-6"\nraw:'));
		expect('model: without one on the answers the chat default is used; without that, nothing', gpt([msg('user'), msg('assistant')], { default_model_slug: 'gpt-6' }).includes('\nmodel: "gpt-6"\n') && !gpt([msg('user'), msg('assistant')]).includes('model:'));
		const pinnedNote = (pinned?: boolean) => renderGptTranscript({ conversation_id: 'c1', title: 'T', create_time: 1795000000, update_time: 1795000000, gizmo_id: null, messages: [msg('user')] } as never, { jsonFileName: 'c.json', pinned }).split('---')[1]!;
		expect('pinned: a ChatGPT chat pinned in its pinned list has pinned: true, others nothing', pinnedNote(true).includes('\npinned: true\n') && !pinnedNote(false).includes('pinned') && !pinnedNote().includes('pinned'));
		const carried = carryProperties('---\nuuid: x\nmodel: "old"\ntags:\n  - mine\nunread: false\n---\nbody\n', '---\nuuid: x\nmodel:\n  - "a"\n  - "b"\nunread: true\n---\nbody\n');
		expect('model: a rewrite takes the new models and keeps your own properties', carried.includes('model:\n  - "a"\n  - "b"') && !carried.includes('"old"') && carried.includes('tags:\n  - mine'), carried);
	}

	// --- the shared save of Gemini and AI Studio: new, continued, recovered --------------------------
	{
		const { files, app } = fakeVault();
		const settings = normalizeSettings({ maxChatsPerRun: 0, logPath: 'log.md' }).settings;
		const plugin = { app, settings, saveSettings: async () => undefined } as never;
		const index: Record<string, IndexEntry> = {};
		let text = 'first answer';
		const item = (updated: string): ListItem => ({ uuid: 'c_1', name: 'Plan a trip', created_at: '2026-11-06T09:00:00Z', updated_at: updated });
		const read = async (it: ListItem): Promise<Saved> => ({
			createdAt: it.created_at,
			json: JSON.stringify({ id: it.uuid, text }),
			md: (link) => `---\nuuid: ${it.uuid}\nupdated: ${it.updated_at}\nraw: "[[${link}]]"\nunread: true\n---\n## Gemini\n\n${text}\n`,
		});
		const run = async (updated: string) => {
			const r = emptyResult();
			await saveChats(plugin, [item(updated)], index, 'AI/Gemini', 'Raw/AI/Gemini', read, () => undefined, r, { label: 'Gemini chats', fromRaw: geminiFromRaw('') });
			return r;
		};
		const md = 'AI/Gemini/2026-11-06 Plan a trip.md';
		const json = 'Raw/AI/Gemini/2026-11-06 Plan a trip.json';

		const r1 = await run('2026-11-06T09:30:00Z');
		expect('gemini: new chat -> note and raw file', r1.newCount === 1 && files.has(md) && files.has(json) && index.c_1!.md === md && !!index.c_1!.noteHash);

		text = 'first answer\n\nsecond answer';
		const r2 = await run('2026-11-07T11:00:00Z');
		const kept = `Raw/AI/Gemini/2026-11-06 Plan a trip (version ${localStamp('2026-11-06T09:30:00Z')}).json`;
		expect('gemini: continued chat -> the same note, rewritten', r2.changedCount === 1 && index.c_1!.md === md && [...files.keys()].filter((p) => p.endsWith('.md')).length === 1 && files.get(md)!.includes('second answer'));
		expect('gemini: no "(updated …)" file', ![...files.keys()].some((p) => p.includes('(updated')));
		expect('gemini: earlier version kept as raw JSON', files.get(kept) === JSON.stringify({ id: 'c_1', text: 'first answer' }) && files.get(json)!.includes('second answer') && index.c_1!.versions?.[0]?.files[0] === kept, [...files.keys()].join(' | '));
		expect('gemini: the note says when it was updated and how many earlier versions exist', files.get(md)!.includes('updated: 2026-11-07T11:00:00Z') && files.get(md)!.includes(`earlier_versions: 1\nearlier_raw:\n  - "[[${kept}]]"`));

		text += '\n\nthird answer';
		const r3 = await run('2026-11-08T12:00:00Z');
		expect('gemini: second update -> two earlier versions, still one note', r3.changedCount === 1 && index.c_1!.versions?.length === 2 && files.get(md)!.includes('earlier_versions: 2') && [...files.keys()].filter((p) => p.endsWith('.md')).length === 1);

		// Both files deleted from the vault: written again under the same names, no "(recovered)".
		files.delete(md);
		const r4 = await run('2026-11-08T12:00:00Z');
		expect('gemini: deleted note comes back under its name', r4.restored.length === 1 && files.has(md) && ![...files.keys()].some((p) => p.includes('(recovered)')) && index.c_1!.versions?.length === 2);

		// Renames and "Refresh index" know the earlier versions; the raw-file move takes them along.
		const moved = followRename({ ...settings, gemini: [{ ...settings.gemini[0]!, web: { ...settings.gemini[0]!.web, index } }] }, 'Raw/AI', 'Raw2/AI');
		expect('follow: earlier versions follow a folder move', moved === 3 && index.c_1!.versions![0]!.files[0]!.startsWith('Raw2/AI/') && index.c_1!.json.startsWith('Raw2/AI/'));
		followRename({ ...settings, gemini: [{ ...settings.gemini[0]!, web: { ...settings.gemini[0]!.web, index } }] }, 'Raw2/AI', 'Raw/AI');

		const s2 = structuredClone(settings);
		s2.gemini[0]!.web.index = structuredClone(index);
		s2.gemini[0]!.web.index.c_1!.versions![1]!.files[0] = 'Elsewhere/lost name.json';
		const second = s2.gemini[0]!.web.index.c_1!.versions![1]!;
		const res = refreshEntries(allEntries(s2), { exists: (p) => files.has(p), transcriptOf: () => null, rawLinkOf: () => null, uniqueByName: (n) => (n === 'lost name.json' ? 'Found/lost name.json' : null) });
		expect('reindex: a moved earlier version is found again by its name', res.relinked === 1 && second.files[0] === 'Found/lost name.json');

		const s3 = structuredClone(settings);
		s3.rawRootOn = false;
		s3.gemini[0]!.web.folder = 'AI/Gemini';
		s3.gemini[0]!.web.rawFolder = 'Json/Gemini';
		s3.gemini[0]!.web.index = structuredClone(index);
		const moves = googleRawMoves(app, s3.gemini[0]!, 'web');
		expect('raw move: the main file and both earlier versions are offered', moves.length === 3 && moves.every((m) => m.to.startsWith('Json/Gemini/')), JSON.stringify(moves));

		const s4 = structuredClone(settings);
		s4.hermes.folder = 'AI/Hermes';
		files.set('AI/Hermes/p/s.json', '{}');
		files.set('AI/Hermes/p/s.md', 'x');
		s4.hermes.profiles = [{ id: 'p', label: 'p', path: 'D:/p', enabled: true, index: { s: { rev: '1:1', updated: 'x', md: 'AI/Hermes/p/s.md', json: 'AI/Hermes/p/s.json', synced: 'x' } } }];
		expect('raw move: Hermes raw files follow the raw files folder', hermesRawMoves(app, s4, '80 Archive/raw')[0]?.to === '80 Archive/raw/AI/Hermes/p/s.json');
	}

	// --- file names the file system sees as the same (issue #25) ----------------------------------
	{
		const nfd = 'Caffè';
		const root = new TFolder('');
		const chats = new TFolder('Chats');
		const art = new TFolder('Chats/Artifacts');
		const png = new TFile('Chats/Artifacts/Guide to the characters.png', { size: 1 });
		const md = new TFile(`Chats/2026-01-01 ${nfd}.md`, { size: 1 });
		const named = (f: TFile | TFolder) => Object.assign(f, { name: f.path.split('/').pop() });
		root.children = [named(chats)];
		chats.children = [named(art), named(md)];
		art.children = [named(png)];
		const all = new Map<string, TFile | TFolder>([['Chats', chats], ['Chats/Artifacts', art], [png.path, png], [md.path, md]]);
		const app = { vault: { getAbstractFileByPath: (p: string) => all.get(p) ?? null, getRoot: () => root } } as never;
		const os = Platform as { isMacOS?: boolean; isWin?: boolean };
		const numbered = (n: string, i: number) => n.replace(/\.png$/, ` ${i}.png`);

		expect('find: NFC name finds the NFD file on any system', findFile(app, 'Chats/2026-01-01 Caffè.md') === md);
		expect('find: case differs, Linux -> not found', findFile(app, 'Chats/Artifacts/Guide to the Characters.png') === null);
		os.isMacOS = true;
		expect('find: case differs, macOS -> same file', findFile(app, 'Chats/Artifacts/Guide to the Characters.png') === png);
		expect('find: case differs in a folder too', findFile(app, 'chats/artifacts/GUIDE to the characters.png') === png);
		expect('find: a free name stays free', findFile(app, 'Chats/Artifacts/Other.png') === null && findFile(app, 'Nope/x.md') === null);
		expect('free name: a case-only rename gets a number', freeFileName(app, 'Chats/Artifacts', 'Guide to the Characters.png', numbered) === 'Guide to the Characters 2.png');
		os.isMacOS = false;
	}

	{
		// title-follow.ts: which names follow a new title, and a full rename with saved files.
		expect('title name: a plugin name follows the new title, date kept', renamedStem('2026-11-06 Plan the vault', 'Plan the vault', 'Vault roadmap') === '2026-11-06 Vault roadmap');
		expect('title name: a name that had the id added follows too', renamedStem('2026-11-06 Plan the vault (22222222) 2', 'Plan the vault', 'New') === '2026-11-06 New');
		expect('title name: a note you renamed keeps your name', renamedStem('Vault plan (mine)', 'Plan the vault', 'New') === null && renamedStem('2026-11-06 My own words', 'Plan the vault', 'New') === null && renamedStem('2026-11-06 Plan the vault notes', 'Plan the vault', 'New') === null);
		expect('title name: the same file name for both titles changes nothing', renamedStem('2026-11-06 A-B', 'A/B', 'A:B') === null);
		expect('title name: unsafe characters are made safe as for a new chat', renamedStem('2026-11-06 Old', 'Old', 'What? #1') === '2026-11-06 What- -1');

		const files = new Map<string, string>();
		const folders = new Set<string>();
		const get = (p: string) => (files.has(p) ? new TFile(p, { size: 0 }) : folders.has(p) ? new TFolder(p) : null);
		const moveTree = (from: string, to: string) => {
			for (const k of [...files.keys()]) if (k === from || k.startsWith(`${from}/`)) { files.set(to + k.slice(from.length), files.get(k)!); files.delete(k); }
			for (const k of [...folders]) if (k === from || k.startsWith(`${from}/`)) { folders.add(to + k.slice(from.length)); folders.delete(k); }
		};
		const app = {
			vault: { getAbstractFileByPath: get, getRoot: () => new TFolder(''), read: async (f: { path: string }) => files.get(f.path) ?? '', modify: async (f: { path: string }, d: string) => void files.set(f.path, d) },
			fileManager: { renameFile: async (f: { path: string }, to: string) => moveTree(f.path, to) },
		} as never;
		const s = normalizeSettings({}).settings;
		const stem = '2026-11-06 Plan the vault';
		const note = `---\nraw: "[[${stem}.json]]"\nearlier_raw:\n  - "[[${stem} (version 2026-11-06 1100).json]]"\n---\n![[Artifacts/${stem}/plan.png]]\n[guide](Artifacts/${encodeURI(stem)}/guide.md)\n`;
		files.set(`C/${stem}.md`, note);
		files.set(`C/${stem}.json`, '{}');
		files.set(`C/${stem} (version 2026-11-06 1100).json`, '{"old":1}');
		folders.add(`C/Artifacts/${stem}`);
		files.set(`C/Artifacts/${stem}/plan.png`, 'png');
		files.set(`C/Artifacts/${stem}/guide.md`, 'guide');
		const entry = { md: `C/${stem}.md`, json: `C/${stem}.json`, versions: [{ at: 'x', files: [`C/${stem} (version 2026-11-06 1100).json`] }], noteHash: noteHash(note), title: 'Plan the vault' };
		const r = await followTitle(app, s, entry, 'Vault roadmap', 'abc');
		const ns = '2026-11-06 Vault roadmap';
		const text = files.get(`C/${ns}.md`) ?? '';
		expect('title follow: note, raw file, earlier version and saved-files folder renamed', !r?.error && entry.md === `C/${ns}.md` && entry.json === `C/${ns}.json` && entry.versions[0]!.files[0] === `C/${ns} (version 2026-11-06 1100).json` && files.has(`C/Artifacts/${ns}/plan.png`) && !files.has(`C/${stem}.md`), [...files.keys()].join(' | '));
		expect('title follow: the note links them under the new names (wiki and markdown links)', text.includes(`[[${ns}.json]]`) && text.includes(`[[${ns} (version 2026-11-06 1100).json]]`) && text.includes(`![[Artifacts/${ns}/plan.png]]`) && text.includes(`(Artifacts/${encodeURI(ns)}/guide.md)`) && !text.includes('Plan the vault'), text);
		expect('title follow: the relinked note still counts as written by the plugin', entry.noteHash === noteHash(text));
		{
			// Audit 2026-12-08 (the #143 pattern): Obsidian with "Automatically update internal links" on
			// rewrites the links in the note itself while renameFile moves the files. The note the plugin
			// left as it was must still count as unedited afterwards, or the next update saves a
			// "(my edits …)" copy of it.
			const stem2 = '2026-11-07 Garden plan';
			const ns2 = '2026-11-07 Garden roadmap';
			const note2 = `---\nraw: "[[${stem2}.json]]"\n---\n![[Artifacts/${stem2}/bed.png]]\n[list](Artifacts/${encodeURI(stem2)}/list.md)\n`;
			files.set(`C/${stem2}.md`, note2);
			files.set(`C/${stem2}.json`, '{}');
			folders.add(`C/Artifacts/${stem2}`);
			files.set(`C/Artifacts/${stem2}/bed.png`, 'png');
			files.set(`C/Artifacts/${stem2}/list.md`, 'list');
			const linkUpdating = {
				...(app as object),
				fileManager: {
					renameFile: async (f: { path: string }, to: string) => {
						const from = f.path;
						moveTree(from, to);
						const a = from.slice(2), b = to.slice(2);
						for (const [k, v] of [...files]) if (k.endsWith('.md')) files.set(k, v.split(a).join(b).split(encodeURI(a)).join(encodeURI(b)));
					},
				},
			} as never;
			const e2 = { md: `C/${stem2}.md`, json: `C/${stem2}.json`, versions: [], noteHash: noteHash(note2), title: 'Garden plan' };
			const r2 = await followTitle(linkUpdating, s, e2, 'Garden roadmap', 'def');
			const text2 = files.get(`C/${ns2}.md`) ?? '';
			expect('title follow: links already rewritten by Obsidian, the note still counts as written by the plugin', !r2?.error && text2.includes(`![[Artifacts/${ns2}/bed.png]]`) && e2.noteHash === noteHash(text2), JSON.stringify({ text2, error: r2?.error }));
			for (const k of [...files.keys()]) if (k.includes('Garden')) files.delete(k);
		}
		// A name taken by another file: the chat's id is added, as for a new chat.
		files.set(`C/2026-11-06 Taken.md`, 'someone else');
		const t = await followTitle(app, s, entry, 'Taken', 'abcdef123456');
		expect('title follow: a taken name gets the id, the other file is untouched', t?.md === 'C/2026-11-06 Taken (abcdef12).md' && files.get('C/2026-11-06 Taken.md') === 'someone else', t?.md);
		// First time a title is seen (a chat saved before this version): only remembered.
		const legacy = { md: 'C/2026-11-06 Taken (abcdef12).md' } as { md: string; title?: string };
		const l = await followTitle(app, s, legacy, 'Something else', 'abc');
		expect('title follow: a title seen for the first time is only remembered', l === null && legacy.title === 'Something else' && legacy.md === 'C/2026-11-06 Taken (abcdef12).md');
		// A missing note: not renamed (it is restored under its name first), the new title waits.
		const gone = { md: 'C/2026-11-06 Gone.md', title: 'Gone' };
		const g = await followTitle(app, s, gone, 'Back', 'abc');
		expect('title follow: a missing note waits for the next sync', g === null && gone.title === 'Gone');
	}

	{
		// Audit 2026-11-30: what another computer's title follow left in the vault, seen by this
		// computer, whose history still has the old names (relinkMissing, run before every restore).
		const stem = '2026-11-06 Plan the vault';
		const ns = '2026-11-06 Vault roadmap';
		const before = `---\nuuid: c1\nraw: "[[C/${stem}.json]]"\nearlier_raw:\n  - "[[C/${stem} (version 2026-11-06 1100).json]]"\n---\n![[C/Artifacts/${stem}/plan.png]]\n`;
		const setup = (edit: string) => {
			const files = new Map<string, string>([
				[`C/${ns}.md`, before.split(stem).join(ns) + edit],
				[`C/${ns}.json`, '{}'],
				[`C/${ns} (version 2026-11-06 1100).json`, '{"old":1}'],
				[`C/Artifacts/${ns}/plan.png`, 'png'],
			]);
			const app = {
				vault: { getAbstractFileByPath: (p: string) => (files.has(p) ? new TFile(p, { size: 0 }) : null), getFiles: lookupParts(files).getFiles, read: async (f: { path: string }) => files.get(f.path) ?? '' },
				metadataCache: lookupParts(files).metadataCache,
			} as never;
			const entry: IndexEntry = { updated_at: 'x', md: `C/${stem}.md`, json: `C/${stem}.json`, versions: [{ at: 'x', files: [`C/${stem} (version 2026-11-06 1100).json`] }], noteHash: noteHash(before), title: 'Plan the vault' };
			const fileIndex: Record<string, string> = { f1: `C/Artifacts/${stem}/plan.png` };
			return { files, app, entry, fileIndex };
		};
		const a = setup('');
		const found = await relinkMissing(a.app, 'chats', webEntries({ c1: a.entry }), true, a.fileIndex);
		expect('renamed on another computer: note, raw file and earlier version found under the new name', found === 1 && a.entry.md === `C/${ns}.md` && a.entry.json === `C/${ns}.json` && a.entry.versions![0]!.files[0] === `C/${ns} (version 2026-11-06 1100).json`, JSON.stringify(a.entry));
		expect('renamed on another computer: saved files found in the renamed folder', a.fileIndex.f1 === `C/Artifacts/${ns}/plan.png`, a.fileIndex.f1);
		expect('renamed on another computer: a note with only its links renamed still counts as unedited', a.entry.noteHash === noteHash(a.files.get(`C/${ns}.md`)!));
		const b = setup('My own line\n');
		await relinkMissing(b.app, 'chats', webEntries({ c1: b.entry }), true, b.fileIndex);
		expect('renamed on another computer: a note you edited there still counts as edited', b.entry.md === `C/${ns}.md` && b.entry.noteHash === noteHash(before));
	}

	// --- your messages in a box (prompt-box.ts) ----------------------------------------------------
	{
		const chat = (you: string) => `---\nuuid: x\n---\n## You · 30.11.2026 09:00\n\n${you}\n\n## Claude · 30.11.2026 09:00\n\nAnswer\n`;
		const boxed = boxPrompts(chat('When should I move\nthe seedlings?\n\nSecond paragraph'));
		expect('prompt box: your text is a [!prompt] callout under the same heading; the answer is untouched',
			boxed === `---\nuuid: x\n---\n## You · 30.11.2026 09:00\n\n> [!prompt]\n> When should I move\n> the seedlings?\n>\n> Second paragraph\n\n## Claude · 30.11.2026 09:00\n\nAnswer\n`, boxed);
		expect('prompt box: "## Human" (Claude notes before 0.59) is boxed too', boxPrompts('## Human\n\nHi\n').includes('> [!prompt]\n> Hi'));
		expect('prompt box: writing twice does not box twice', boxPrompts(boxed) === boxed);
		expect('prompt box: unboxing gives the note back exactly', unboxPrompts(boxed) === chat('When should I move\nthe seedlings?\n\nSecond paragraph'));
		const long = Array.from({ length: LONG_LINES + 1 }, (_, i) => `line ${i}`).join('\n');
		expect('prompt box: a long message is folded with a "show" line', boxPrompts(chat(long)).includes(`> [!prompt]- ${FOLD_TITLE}\n> line 0`));
		expect('prompt box: a message of many characters on few lines is folded too', boxPrompts(chat('x'.repeat(LONG_CHARS + 1))).includes('> [!prompt]- '));
		expect('prompt box: a short message is not folded', boxPrompts(chat('short')).includes('> [!prompt]\n> short'));
		const code = chat('Look:\n\n```md\n## You\n\nnot a heading\n```');
		const codeBoxed = boxPrompts(code);
		expect('prompt box: a code block inside your message stays whole, its "## " lines are no headings', codeBoxed.includes('> ```md\n> ## You\n>\n> not a heading\n> ```') && codeBoxed.split('[!prompt]').length === 2 && unboxPrompts(codeBoxed) === code, codeBoxed);
		expect('prompt box: an empty message is left alone', boxPrompts('## You\n\n## Claude\n\nx\n') === '## You\n\n## Claude\n\nx\n');
		expect('prompt box: other headings (assistant, Files) are never boxed', !boxPrompts('## ChatGPT\n\nHi\n\n## Files\n\n📎 [[a]]\n').includes('[!prompt]'));

		const lines = boxed.split('\n');
		const at = lines.findIndex((l) => l.startsWith('## You'));
		expect('prompt box: the "## You" heading above a box is found from the note text (also when folded on screen)', isBoxedYouHeading((n) => lines[n], at) && !isBoxedYouHeading((n) => lines[n], lines.findIndex((l) => l.startsWith('## Claude'))));
		const plain = chat('Hi').split('\n');
		expect('prompt box: a "## You" heading without a box stays on the left', !isBoxedYouHeading((n) => plain[n], plain.findIndex((l) => l.startsWith('## You'))));

		const { files, app } = fakeVault();
		setPromptBox(true);
		const w = await writeNote(app, 'P/On.md', chat('Hello'), { policy: 'copy' });
		expect('prompt box on (default): the note is written boxed and its fingerprint is of what was written', files.get('P/On.md')!.includes('> [!prompt]\n> Hello') && w.hash === noteHash(files.get('P/On.md')!));
		const again = await writeNote(app, 'P/On.md', chat('Hello') + '\n## You\n\nMore\n', { policy: 'copy', lastHash: w.hash });
		expect('prompt box: the next write of a boxed note does not count it as edited', again.outcome === 'updated' && !again.copy && files.size === 1);
		setPromptBox(false);
		await writeNote(app, 'P/Off.md', chat('Hello'), { policy: 'copy' });
		expect('prompt box off: your messages are written as plain text', files.get('P/Off.md') === chat('Hello'));
		setPromptBox(true);
		expect('prompt box: a note written before the switch changed still holds every old turn (no false "edited")', continues(chat('Hello'), boxPrompts(chat('Hello'))) && continues(boxPrompts(chat('Hello')), chat('Hello')));
		// Saved notes brought in line (prompt-box-retrofit.ts).
		{
			const v = fakeVault();
			const s = normalizeSettings({}).settings;
			const plainNote = `---
uuid: a
---
## You · 1

Look at this

![[Attachments/x/photo.png]]
📎 [[Attachments/x/notes.md|notes.md]]

## Claude · 1

Nice photo
`;
			const editedNote = `---
uuid: b
---
## You · 1

Hi

My own remark
`;
			v.files.set('C/A.md', plainNote);
			v.files.set('C/B.md', editedNote);
			s.claude[0]!.web.index = {
				a: { updated_at: 'x', md: 'C/A.md', json: 'R/A.json', noteHash: noteHash(plainNote) },
				b: { updated_at: 'x', md: 'C/B.md', json: 'R/B.json', noteHash: 'not-this-text' },
				c: { updated_at: 'x', md: 'C/Gone.md', json: 'R/C.json' },
			} as never;
			const r = await retrofitPromptBoxes(v.app, s, true);
			const a = v.files.get('C/A.md')!;
			expect('retrofit: saved notes get their messages boxed, picture and file links kept inside the box', a.includes('> [!prompt]\n> Look at this\n>\n> ![[Attachments/x/photo.png]]\n> 📎 [[Attachments/x/notes.md|notes.md]]\n\n## Claude · 1\n\nNice photo') && r.changed === 2 && r.checked === 2, a);
			expect('retrofit: a note as the plugin wrote it still counts as unedited (fingerprint follows)', s.claude[0]!.web.index.a!.noteHash === noteHash(a));
			expect('retrofit: a note you edited is boxed too but still counts as edited', v.files.get('C/B.md')!.includes('> [!prompt]') && s.claude[0]!.web.index.b!.noteHash === 'not-this-text');
			expect('retrofit: a missing note is skipped, nothing is created', !v.files.has('C/Gone.md'));
			expect('retrofit: a second run changes nothing', (await retrofitPromptBoxes(v.app, s, true)).changed === 0);
			const off = await retrofitPromptBoxes(v.app, s, false);
			expect('retrofit off: the boxes come out again, the note is exactly as before', off.changed === 2 && v.files.get('C/A.md') === plainNote && v.files.get('C/B.md') === editedNote && s.claude[0]!.web.index.a!.noteHash === noteHash(plainNote));
			let calls = 0;
			const stopped = await retrofitPromptBoxes(v.app, s, true, () => calls++ > 0);
			expect('retrofit: stops when asked (the plugin unloads)', stopped.checked === 1);
			{
				// Seen in Brain 2026-12-08: notes boxed by a pass that was cut short (Obsidian closed) kept
				// their old fingerprint, and a line of only spaces in your message could not be unboxed
				// back, so 184 notes counted as edited by you. Boxing now keeps those spaces, and the pass
				// saves each batch's new fingerprints before it writes the notes.
				const spaced = '---\nuuid: s\n---\n## You · 1\n\nFirst line\n \nAfter a line of one space\n\t\nLast\n\n## Claude · 1\n\nOk\n';
				const sb = boxPrompts(spaced);
				expect('prompt box: a line of only spaces in your message is kept, unboxing gives it back exactly', unboxPrompts(sb) === spaced && sb.includes('\n>  \n') && sb.includes('\n> \t\n'), JSON.stringify(sb));
				const v2 = fakeVault();
				const s2 = normalizeSettings({}).settings;
				v2.files.set('C/S.md', spaced);
				v2.files.set('C/T.md', spaced.replace('uuid: s', 'uuid: t'));
				// An older note without a fingerprint, last written by the plugin before its sync time.
				v2.files.set('C/L.md', spaced.replace('uuid: s', 'uuid: l'));
				v2.mtimes.set('C/L.md', Date.parse('2026-11-20T10:00:00Z'));
				s2.claude[0]!.web.index = {
					s: { updated_at: 'x', md: 'C/S.md', json: 'R/S.json', noteHash: noteHash(spaced) },
					t: { updated_at: 'x', md: 'C/T.md', json: 'R/T.json', noteHash: noteHash(spaced.replace('uuid: s', 'uuid: t')) },
					l: { updated_at: 'x', md: 'C/L.md', json: 'R/L.json', synced: '2026-11-20T10:05:00Z' },
				} as never;
				// What was saved each time the pass saved, and in which order saving and writing came.
				const saves: string[] = [];
				const order: string[] = [];
				const vault = (v2.app as unknown as { vault: { process: (f: { path: string }, fn: (t: string) => string) => Promise<string> } }).vault;
				const process = vault.process.bind(vault);
				let crash = false;
				vault.process = async (f, fn) => {
					if (crash) throw new Error('Obsidian closed');
					order.push(`write ${f.path}`);
					crash = f.path === 'C/S.md'; // the pass is cut short after the first note
					return process(f, fn);
				};
				const save = async (): Promise<void> => {
					order.push('save');
					saves.push(JSON.stringify(s2.claude[0]!.web.index));
				};
				try {
					await retrofitPromptBoxes(v2.app, s2, true, () => false, save);
				} catch {
					// cut short
				}
				const last = JSON.parse(saves[saves.length - 1] ?? '{}') as Record<string, { noteHash?: string }>;
				expect('retrofit: the new fingerprints are saved before the notes are written', order[0] === 'save' && order.includes('write C/S.md'), order.join(', '));
				expect('retrofit: cut short, the written note counts as unedited with what was saved', !!last.s?.noteHash && !wasEdited(v2.files.get('C/S.md')!, undefined, { lastHash: last.s?.noteHash }), JSON.stringify(last.s));
				expect('retrofit: cut short, a note not written yet still counts as unedited', !!last.t?.noteHash && !wasEdited(v2.files.get('C/T.md')!, undefined, { lastHash: last.t?.noteHash }));
				crash = false;
				await retrofitPromptBoxes(v2.app, s2, true, () => false, save);
				const idx = s2.claude[0]!.web.index as Record<string, { noteHash?: string }>;
				expect('retrofit: an older note without a fingerprint, unedited, gets one for its boxed text', idx.l?.noteHash === noteHash(v2.files.get('C/L.md')!) && v2.files.get('C/L.md')!.includes('> [!prompt]'), JSON.stringify(idx.l));
			}
			expect('retrofit: what the notes were brought in line with is remembered in the settings', normalizeSettings({ promptBoxNotes: true, claude: [] }).settings.promptBoxNotes === true && normalizeSettings({}).settings.promptBoxNotes === undefined);
		}
		expect('prompt box: the setting is on by default, and a saved "off" stays off', normalizeSettings({}).settings.promptBox === true && normalizeSettings({ promptBox: false, claude: [] }).settings.promptBox === false);
	}

	console.log(failures ? `\n${failures} FAILED` : '\nAll version tests passed.');
	process.exit(failures ? 1 : 0);
})().catch((e: unknown) => {
	console.error(e);
	process.exit(1);
});
