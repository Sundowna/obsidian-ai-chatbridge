// A chat renamed at the provider is renamed in the vault: its note, raw file (with its older parts
// and earlier versions) and its saved-files folders take the new title. Every provider goes
// through here, so they all behave the same.
//
// The note keeps the date it was named with; only the title part changes. A note you renamed
// yourself in Obsidian keeps your name (only the new title is remembered). Links follow: other
// notes through Obsidian's rename, the chat's own note (raw link, earlier versions, files) here.

import { normalizePath, TFile, TFolder, type App, type TAbstractFile } from 'obsidian';
import { followRename } from './follow';
import { safeTitle } from './naming';
import { dirOf } from './raw-folders';
import type { Settings } from './settings';
import type { NoteState } from './types';
import { noteHash } from './versions';
import { findFile } from './vaultio';

/** An index entry that can follow a title: the note, the raw file (`json` or `raw`), its older parts. */
export interface TitledEntry extends NoteState {
	md: string;
	json?: string;
	raw?: string;
	older?: string[];
}

const nameOf = (p: string): string => p.split('/').pop() ?? p;
const stemOf = (p: string): string => nameOf(p).replace(/\.[^.]+$/, '');
const join = (dir: string, name: string): string => (dir ? `${dir}/${name}` : name);
/** The folders saved files go in, per note: "<note folder>/<kind>/<stem>/". */
const FILE_FOLDERS = ['Artifacts', 'Attachments'] as const;

/**
 * The stem the note gets for the new title, or null when it keeps its name: a note named by
 * the plugin is "<date> <old title>" (plus " (<id>)" or " (<id>) N" when the name was taken).
 * Anything else was named by you. Pure, for tests.
 */
export function renamedStem(stem: string, oldTitle: string, newTitle: string): string | null {
	const m = /^(\d{4}-\d{2}-\d{2}) (.*)$/.exec(stem);
	if (!m) return null;
	const from = safeTitle(oldTitle);
	const to = safeTitle(newTitle);
	if (from === to) return null;
	const rest = m[2]!;
	if (!rest.startsWith(from)) return null;
	const tail = rest.slice(from.length);
	if (tail && !/^ \([^()]+\)( \d+)?$/.test(tail)) return null;
	return `${m[1]} ${to}`;
}

/** "<oldStem><rest>" → "<newStem><rest>"; other names unchanged. */
function swapStem(path: string, oldStem: string, newStem: string): string {
	const name = nameOf(path);
	return name.startsWith(oldStem) ? join(dirOf(path), newStem + name.slice(oldStem.length)) : path;
}

/** Free for `self`: nothing there, or only `self` (a case-only rename on Windows and macOS). */
function freeFor(app: App, path: string, self: TAbstractFile): boolean {
	const there = findFile(app, normalizePath(path));
	return there === null || there.path === self.path;
}

/** Old and new paths for one stem; null when a target is taken. */
function planMoves(app: App, entry: TitledEntry, oldStem: string, newStem: string): [TAbstractFile, string, string][] | null {
	const noteDir = dirOf(entry.md);
	const raw = entry.json || entry.raw;
	const paths = [entry.md, ...(raw ? [raw] : []), ...(entry.older ?? []), ...(entry.versions ?? []).flatMap((v) => v.files)];
	const moves: [TAbstractFile, string, string][] = [];
	for (const from of new Set(paths)) {
		const to = swapStem(from, oldStem, newStem);
		const file = findFile(app, normalizePath(from));
		if (to === from || !(file instanceof TFile)) continue;
		if (!freeFor(app, to, file)) return null;
		moves.push([file, from, to]);
	}
	for (const kind of FILE_FOLDERS) {
		const from = join(noteDir, `${kind}/${oldStem}`);
		const folder = findFile(app, normalizePath(from));
		if (!(folder instanceof TFolder)) continue;
		const to = join(noteDir, `${kind}/${newStem}`);
		if (!freeFor(app, to, folder)) return null;
		moves.push([folder, from, to]);
	}
	return moves;
}

/** The new stem free for the note and its raw file: the plain name, else with the id, else numbered. */
function freeStem(app: App, entry: TitledEntry, oldStem: string, base: string, id: string): { stem: string; moves: [TAbstractFile, string, string][] } | null {
	const short = id.replace(/^cse_/, '').replace(/-/g, '').slice(0, 8);
	const tries = [base, `${base} (${short})`, ...Array.from({ length: 20 }, (_, i) => `${base} (${short}) ${i + 2}`)];
	for (const stem of tries) {
		const moves = planMoves(app, entry, oldStem, stem);
		if (moves) return { stem, moves };
	}
	return null;
}

/** The note's own links to files that moved, rewritten (bare names and folder paths, plain and %20). */
function relink(text: string, moves: readonly [TAbstractFile, string, string][]): string {
	let out = text;
	for (const [file, from, to] of moves) {
		const pairs: [string, string][] = file instanceof TFolder
			? [[`${from.split('/').slice(-2).join('/')}/`, `${to.split('/').slice(-2).join('/')}/`]]
			: [[nameOf(from), nameOf(to)]];
		for (const [a, b] of pairs) {
			out = out.split(a).join(b);
			const ea = encodeURI(a);
			if (ea !== a) out = out.split(ea).join(encodeURI(b));
		}
	}
	return out;
}

/** The entry's own paths, for an entry that is not (yet) in the settings' indexes. */
function followEntry(entry: TitledEntry, from: string, to: string): void {
	const fix = (p: string): string => (p === from ? to : p.startsWith(`${from}/`) ? `${to}${p.slice(from.length)}` : p);
	entry.md = fix(entry.md);
	if (entry.json) entry.json = fix(entry.json);
	if (entry.raw) entry.raw = fix(entry.raw);
	if (entry.older) entry.older = entry.older.map(fix);
	for (const v of entry.versions ?? []) v.files = v.files.map(fix);
}

export interface TitleFollow {
	/** The note's path now (the old one when the rename failed). */
	md: string;
	from: string;
	/** Why the rename did not happen; it is tried again at the next sync. */
	error?: string;
}

/** Where a sync keeps what title-follow did, for its log. */
export interface RenameReport {
	renamed?: string[];
	/** "<note> (<reason>)": renames that failed and are tried again next sync. */
	renameFailed?: string[];
}

/** Adds one followTitle outcome to a sync's report. */
export function noteRename(r: RenameReport, f: TitleFollow | null): void {
	if (!f) return;
	if (f.error) r.renameFailed = [...(r.renameFailed ?? []), `${stemOf(f.from)} (${f.error})`];
	else r.renamed = [...(r.renamed ?? []), stemOf(f.md)];
}

/** Adds another report (a sync's cloud part) to a sync's report. */
export function addRenames(r: RenameReport, more: RenameReport): void {
	if (more.renamed?.length) r.renamed = [...(r.renamed ?? []), ...more.renamed];
	if (more.renameFailed?.length) r.renameFailed = [...(r.renameFailed ?? []), ...more.renameFailed];
}

/**
 * Remembers the provider's title of a saved chat and, when it changed since, renames the chat's
 * files to it. `title` is the name the provider shows now (undefined: unknown, nothing happens).
 * The first time a chat's title is seen (saved before this existed) it is only remembered.
 * Never throws: a rename that fails is reported (`error`) and the sync goes on; the old title
 * is kept, so the next sync tries again.
 */
export async function followTitle(app: App, settings: Settings, entry: TitledEntry & { title?: string }, title: string | undefined, id: string): Promise<TitleFollow | null> {
	const now = title?.trim();
	if (!now || !entry.md) return null;
	const before = entry.title;
	const from = entry.md;
	let moves = 0;
	try {
		const note = findFile(app, normalizePath(entry.md));
		// A missing note is restored under its old name first; the rename waits for the next sync.
		if (!(note instanceof TFile)) {
			if (before === undefined) entry.title = now;
			return null;
		}
		entry.title = now;
		if (before === undefined || before === now) return null;
		const oldStem = stemOf(entry.md);
		const base = renamedStem(oldStem, before, now);
		if (!base) return null;
		const plan = freeStem(app, entry, oldStem, base, id);
		if (!plan) {
			entry.title = before;
			return { md: from, from, error: 'no free name' };
		}
		// As the plugin left it, decided BEFORE the move: Obsidian may rewrite the note's own links
		// while the files move ("Automatically update internal links"), and the note must still count
		// as unedited after that (audit 2026-12-08, the pattern of issue #143).
		const unedited = entry.noteHash !== undefined && entry.noteHash === noteHash(await app.vault.read(note));
		for (const [file, oldPath, newPath] of plan.moves) {
			await app.fileManager.renameFile(file, normalizePath(newPath));
			moves++;
			// The index follows now, not only when the vault's rename event comes.
			followRename(settings, oldPath, newPath);
			followEntry(entry, oldPath, newPath);
		}
		const moved = findFile(app, normalizePath(entry.md));
		if (moved instanceof TFile) {
			const text = await app.vault.read(moved);
			const next = relink(text, plan.moves);
			if (next !== text) await app.vault.modify(moved, next);
			if (unedited) entry.noteHash = noteHash(next);
		}
		return { md: entry.md, from };
	} catch (e) {
		// Nothing moved yet: try again next time. Part of it moved: the index already follows
		// what moved, and the next sync does not move the rest under a name you did not see.
		if (!moves) entry.title = before;
		return { md: entry.md, from, error: e instanceof Error ? e.message : String(e) };
	}
}

/**
 * followTitle for every chat in a provider's list that is saved already. `changed` says whether
 * the index needs saving.
 */
export async function followTitles(
	app: App,
	settings: Settings,
	rows: Iterable<{ id: string; title: string | undefined }>,
	entryOf: (id: string) => (TitledEntry & { title?: string }) | undefined,
	report: RenameReport,
): Promise<{ changed: boolean }> {
	let changed = false;
	for (const { id, title } of rows) {
		const entry = entryOf(id);
		if (!entry?.md) continue;
		const before = entry.title;
		const md = entry.md;
		const r = await followTitle(app, settings, entry, title, id);
		if (entry.title !== before || entry.md !== md) changed = true;
		noteRename(report, r);
	}
	return { changed };
}

/** The log's words about notes renamed after their chat (empty when there were none). */
export function renamedLog(r: RenameReport): string[] {
	const out: string[] = [];
	const names = r.renamed ?? [];
	if (names.length) out.push(`${names.length} renamed after the chat: ${names.slice(0, 10).map((n) => `[[${n}]]`).join(', ')}${names.length > 10 ? ` +${names.length - 10} more` : ''}`);
	const failed = r.renameFailed ?? [];
	if (failed.length) out.push(`${failed.length} not renamed after the chat, tried again next sync: ${failed.slice(0, 10).join(', ')}${failed.length > 10 ? ` +${failed.length - 10} more` : ''}`);
	return out;
}
