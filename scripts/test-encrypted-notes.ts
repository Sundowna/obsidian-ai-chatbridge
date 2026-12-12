// Offline test of the guard against notes another plugin holds encrypted (src/encrypted-notes.ts,
// issue #162): no run starts while they are, and a note or log that turns up encrypted mid-run is
// left exactly as it is. Run: npm run test:encrypted-notes

import { TFile } from 'obsidian';
import { StopError } from '../src/api';
import { ENCRYPTED_MARK, encryptedNote, EncryptedNotesError, isEncryptedText } from '../src/encrypted-notes';
import { appendLog } from '../src/log';
import { normalizeSettings } from '../src/migrate';
import { noteHash, writeNote } from '../src/versions';
import { readWrite } from './fake-vault';

let failures = 0;
function expect(label: string, ok: boolean, detail = '') {
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
	if (!ok) failures++;
}

function fakeApp(files: Map<string, string>, protectedNote?: unknown) {
	let frontMatterWrites = 0;
	const vault = {
		getAbstractFileByPath: (p: string) => (files.has(p) ? new TFile(p, { size: files.get(p)!.length }) : null),
		createFolder: async () => undefined,
		create: async (p: string, d: string) => {
			if (files.has(p)) throw new Error('exists ' + p);
			files.set(p, d);
		},
		...readWrite(files),
	};
	const fileManager = {
		processFrontMatter: async (f: { path: string }) => {
			frontMatterWrites++;
			files.set(f.path, `---\nunread: true\n---\n${files.get(f.path) ?? ''}`);
		},
	};
	const plugins = protectedNote === undefined ? undefined : { plugins: { 'protected-note': { settings: protectedNote } } };
	return { app: { vault, fileManager, plugins } as never, frontMatterWrites: () => frontMatterWrites };
}

const cipher = `${ENCRYPTED_MARK}U2FsdGVkX1+abc/def==`;
const note = (body: string) => `---\nuuid: abc\nraw: "[[x.json]]"\nunread: true\n---\n${body}`;
const settingsWith = (count: number) => {
	const loaded = normalizeSettings({ logPath: 'log.md' }).settings;
	const account = loaded.claude[0]!;
	for (let i = 0; i < count; i++) account.web.index[`id${i}`] = { md: `C/chat ${i}.md`, json: `C/chat ${i}.json`, updated: '2026-12-01T10:00:00Z', synced: '2026-12-01T10:00:00Z' } as never;
	return loaded;
};

void (async () => {
	// --- telling ---------------------------------------------------------------------------------
	expect('text: Protected Note\'s marker at the very start counts', isEncryptedText(cipher) && isEncryptedText(ENCRYPTED_MARK));
	expect('text: a readable note, an empty one and a marker further down do not', !isEncryptedText(note('Hi')) && !isEncryptedText('') && !isEncryptedText(`---\nunread: true\n---\n${cipher}`) && !isEncryptedText(` ${cipher}`));

	// --- before a run ----------------------------------------------------------------------------
	{
		const s = settingsWith(40);
		const plain = new Map<string, string>([['log.md', '## 2026-12\n- line\n']]);
		for (let i = 0; i < 40; i++) plain.set(`C/chat ${i}.md`, note(`chat ${i}`));
		expect('before a run: a readable vault -> go', (await encryptedNote(fakeApp(plain).app, s)) === null);
		expect('before a run: no notes and no log yet -> go', (await encryptedNote(fakeApp(new Map()).app, s)) === null);

		const all = new Map([...plain].map(([p]) => [p, cipher] as [string, string]));
		const hit = await encryptedNote(fakeApp(all).app, s);
		expect('before a run: every note encrypted -> stop, naming one', hit !== null && all.has(hit), String(hit));

		const logOnly = new Map(plain).set('log.md', cipher);
		expect('before a run: only the log note encrypted -> stop', (await encryptedNote(fakeApp(logOnly).app, s)) === 'log.md');

		const notesOnly = new Map(all).set('log.md', '## 2026-12\n- line\n');
		const hitNote = await encryptedNote(fakeApp(notesOnly).app, s);
		expect('before a run: the log readable, the chats\' notes encrypted -> stop', hitNote !== null && hitNote.startsWith('C/chat '), String(hitNote));

		const reads = { n: 0 };
		const big = new Map<string, string>();
		for (let i = 0; i < 5000; i++) big.set(`C/chat ${i}.md`, note(`chat ${i}`));
		const counting = fakeApp(big).app as unknown as { vault: { cachedRead: (f: { path: string }) => Promise<string>; read: (f: { path: string }) => Promise<string> } };
		const { cachedRead, read } = counting.vault;
		counting.vault.cachedRead = async (f) => (reads.n++, cachedRead(f));
		counting.vault.read = async (f) => (reads.n++, read(f));
		await encryptedNote(counting as never, settingsWith(5000));
		expect('before a run: a big vault is sampled, not read whole', reads.n >= 10 && reads.n <= 20, `${reads.n} reads`);

		// Protected Note's own word: its notes are encrypted (whole vault).
		const on = { folder: '', isLocked: true, fileEncrypt: { encrypt: true, isAlreadyEncrypted: true } };
		expect('before a run: Protected Note says its notes are encrypted -> stop', (await encryptedNote(fakeApp(plain, on).app, s)) !== null);
		expect('before a run: Protected Note locked without file encryption -> go', (await encryptedNote(fakeApp(plain, { folder: '', isLocked: true, fileEncrypt: { encrypt: false, isAlreadyEncrypted: false } }).app, s)) === null);
		expect('before a run: Protected Note protecting one folder -> only the notes themselves decide', (await encryptedNote(fakeApp(plain, { ...on, folder: 'Private' }).app, s)) === null);
		expect('before a run: unexpected Protected Note settings are no reason to stop', (await encryptedNote(fakeApp(plain, 'odd').app, s)) === null && (await encryptedNote(fakeApp(plain, { fileEncrypt: null }).app, s)) === null);
	}

	// --- during a run (the lock came while the sync was running) -----------------------------------
	{
		const files = new Map([['C/chat.md', cipher]]);
		let error: unknown;
		try {
			await writeNote(fakeApp(files).app, 'C/chat.md', note('new text'), { policy: 'copy', lastHash: noteHash(note('old text')) });
		} catch (e) {
			error = e;
		}
		expect('note: an encrypted note stops the sync', error instanceof EncryptedNotesError && error instanceof StopError, String(error));
		expect('note: it is left exactly as it is, and no "my edits" copy is made', files.get('C/chat.md') === cipher && files.size === 1, [...files.keys()].join(' | '));
		for (const policy of ['keep', 'overwrite'] as const) {
			const f = new Map([['C/chat.md', cipher]]);
			const threw = await writeNote(fakeApp(f).app, 'C/chat.md', note('new text'), { policy }).then(() => false, (e) => e instanceof EncryptedNotesError);
			expect(`note: the same with "${policy}"`, threw && f.get('C/chat.md') === cipher);
		}
		const fresh = new Map<string, string>();
		const w = await writeNote(fakeApp(fresh).app, 'C/new.md', note('text'), { policy: 'copy' });
		expect('note: a readable vault is written as before', w.outcome === 'created' && fresh.get('C/new.md') === note('text'));
	}
	{
		const files = new Map([['log.md', cipher]]);
		const a = fakeApp(files);
		await appendLog(a.app, 'log.md', '- new line', new Date('2026-12-12T10:00:00'));
		expect('log: an encrypted log note is left exactly as it is', files.get('log.md') === cipher && a.frontMatterWrites() === 0, files.get('log.md'));
		const plain = new Map([['log.md', '---\nunread: false\n---\n\n## 2026-12\n- old line\n']]);
		await appendLog(fakeApp(plain).app, 'log.md', '- new line', new Date('2026-12-12T10:00:00'));
		expect('log: a readable log note gets its line as before', plain.get('log.md')!.includes('- old line\n- new line\n'));
	}

	console.log(failures ? `\n${failures} FAILED` : '\nAll passed');
	process.exit(failures ? 1 : 0);
})();
