// "Refresh index": finds saved chats that were moved outside Obsidian (in the file manager, by
// a sync tool, or while the plugin was off) and points the sync history at their new place, so
// the next sync does not save them a second time. Moves inside Obsidian are followed anyway.
//
// Transcripts are found by the chat ID in their front matter (uuid:, or session: for desktop
// sessions); raw files by the transcript's raw: link, else by a file name that is unique in the vault.

import { Notice, TFile, type App } from 'obsidian';
import type { Settings } from './settings';
import type { NoteState } from './types';
import { findFile } from './vaultio';
import { guardMissing } from './missing-guard';
import { t } from './i18n';
import { KIND_FOLDER } from './files';
import { dirOf } from './raw-folders';
import { noteHash } from './versions';
import { isConflictCopy, preferOriginal } from './conflict-copies';

/** One saved item's paths, as the indexes keep them. Updated in place. */
export interface IndexedPaths {
	id: string;
	md: string;
	/** Raw files (main .json, older parts, or the desktop .jsonl copy). */
	raws: string[];
	setMd(path: string): void;
	setRaw(index: number, path: string): void;
	/** The index entry itself, for its note hash. */
	state?: NoteState;
}

/** What the vault can tell about where things are now. */
export interface VaultLookup {
	exists(path: string): boolean;
	/** The transcript whose front matter carries this chat ID. */
	transcriptOf(id: string): string | null;
	/** The raw file a transcript's raw: link points at. */
	rawLinkOf(md: string): string | null;
	/** The only file in the vault with this name, or null if there is none or several. */
	uniqueByName(name: string): string | null;
	/** Chat notes that are a sync tool's conflict copy: never taken for the chat's note. */
	conflictCopies?: string[];
}

export interface ReindexResult {
	checked: number;
	/** Transcripts or raw files found in a new place. */
	relinked: number;
	/** Chats whose transcript is nowhere: the next sync saves them again. */
	missing: number;
	/** Chat notes that are a sync tool's conflict copy (conflict-copies.ts): never taken for the chat's note. */
	copies?: number;
}

const nameOf = (p: string) => p.split('/').pop() ?? p;
const stemOf = (p: string) => nameOf(p).replace(/\.[^.]+$/, '');

/** Repoints every entry whose files are gone to where they are now. Pure, testable offline. */
export function refreshEntries(entries: readonly IndexedPaths[], vault: VaultLookup): ReindexResult {
	const r: ReindexResult = { checked: entries.length, relinked: 0, missing: 0 };
	for (const e of entries) {
		let md = e.md;
		const oldStem = stemOf(md);
		if (!vault.exists(md)) {
			const found = vault.transcriptOf(e.id);
			if (found) {
				e.setMd(found);
				md = found;
				r.relinked++;
			} else {
				r.missing++;
				continue;
			}
		}
		// Renamed after the chat on another device (0.57.0 there): its raw files, older parts and
		// earlier versions took the note's new name too, "<old name><rest>" became "<new name><rest>".
		const newStem = stemOf(md);
		const renamedName = (raw: string): string | null => {
			const name = nameOf(raw);
			if (newStem === oldStem || !name.startsWith(oldStem)) return null;
			const next = newStem + name.slice(oldStem.length);
			const beside = `${dirOf(raw) ? `${dirOf(raw)}/` : ''}${next}`;
			return vault.exists(beside) ? beside : vault.uniqueByName(next);
		};
		e.raws.forEach((raw, i) => {
			if (!raw || vault.exists(raw)) return;
			const found = (i === 0 ? vault.rawLinkOf(md) : null) ?? vault.uniqueByName(nameOf(raw)) ?? renamedName(raw);
			if (found && found !== raw) {
				e.setRaw(i, found);
				r.relinked++;
			}
		});
	}
	return r;
}

/** An entry's own raw files, then the ones kept as earlier versions; `set` gets the own-file index. */
function withVersions(own: string[], state: NoteState, set: (i: number, p: string) => void): Pick<IndexedPaths, 'raws' | 'setRaw'> {
	const kept = (state.versions ?? []).flatMap((v) => v.files.map((_p, i) => ({ v, i })));
	return {
		// A missing main file keeps its place, so an earlier version is never taken for it.
		raws: [...(own.length ? own : kept.length ? [''] : []), ...kept.map(({ v, i }) => v.files[i]!)],
		setRaw: (i, p) => {
			const base = own.length || (kept.length ? 1 : 0);
			if (i < base) set(i, p);
			else {
				const k = kept[i - base];
				if (k) k.v.files[k.i] = p;
			}
		},
	};
}

/** Index entries that can move: the web chats' and the cloud sessions' (md, a main raw file, earlier versions). */
interface WebLike extends NoteState {
	md: string;
	json: string;
	older?: string[];
	view?: string;
	archiveMove?: unknown;
}

/** One web index (claude.ai, ChatGPT, Lumo, Gemini, AI Studio) or cloud index, as IndexedPaths. */
export function webEntries(index: Record<string, WebLike>): IndexedPaths[] {
	const out: IndexedPaths[] = [];
	for (const [id, e] of Object.entries(index)) {
		if (e.archiveMove) continue; // The relocation journal owns these paths until the move finishes.
		if (!e.md) continue; // Empty cloud sessions wrote nothing.
		out.push({
			id,
			md: e.md,
			state: e,
			setMd: (p) => {
				// ChatGPT's refreshed transcript is the same note unless it was saved separately.
				if (e.view === e.md) e.view = p;
				e.md = p;
			},
			...withVersions([e.json, ...(e.older ?? [])], e, (i, p) => {
				if (i === 0) e.json = p;
				else if (e.older) e.older[i - 1] = p;
			}),
		});
	}
	return out;
}

/** A desktop app or Hermes index (md, and one raw copy that may be missing), as IndexedPaths. */
export function localEntries<E extends NoteState & { md: string }>(index: Record<string, E>, raw: (e: E) => string | undefined, setRaw: (e: E, p: string) => void): IndexedPaths[] {
	return Object.entries(index).map(([id, e]) => {
		const own = raw(e);
		return { id, md: e.md, state: e, setMd: (p: string) => (e.md = p), ...withVersions(own ? [own] : [], e, (_i, p) => setRaw(e, p)) };
	});
}

/** Every index entry of every account, as IndexedPaths. */
export function allEntries(s: Settings): IndexedPaths[] {
	const webIndexes: Record<string, WebLike>[] = [...s.claude, ...s.chatgpt, ...s.lumo, ...s.gemini].map((a) => a.web.index);
	for (const a of s.gemini) webIndexes.push(a.studio.index);
	// Cloud sessions: Claude Code and Codex ("session:" in the front matter is their ID).
	for (const idx of [...s.claude.map((a) => a.web.cloudIndex), ...s.chatgpt.map((a) => a.web.codexCloudIndex)]) if (idx) webIndexes.push(idx);
	const out = webIndexes.flatMap((index) => webEntries(index));
	for (const a of [...s.claude, ...s.chatgpt]) out.push(...localEntries(a.desktop.index, (e) => e.raw, (e, p) => (e.raw = p)));
	for (const p of s.hermes.profiles) out.push(...localEntries(p.index, (e) => e.json, (e, path) => (e.json = path)));
	return out;
}

/** What Nexus AI Chat Importer writes into `nexus:` on every note it makes. */
export const NEXUS_MARK = 'nexus-ai-chat-importer';

/**
 * Nexus' own properties that are out of date once the plugin rewrites the note (issue #173): the
 * plugin writes the same facts itself (uuid, created, updated, model). `aliases` stays: it is the
 * chat's title, and links may use it.
 */
export const NEXUS_PROPS = ['nexus', 'plugin_version', 'provider', 'conversation_id', 'create_time', 'update_time', 'models'] as const;

/**
 * The ChatGPT chat ID of a note Nexus AI Chat Importer made (issue #173): its `conversation_id:`,
 * only on a note that carries Nexus' own mark and says it is a ChatGPT chat, so no other note is
 * taken for a chat by mistake.
 */
export function nexusChatId(fm: Record<string, unknown> | undefined): string | undefined {
	if (fm?.nexus !== NEXUS_MARK || typeof fm.provider !== 'string' || fm.provider.toLowerCase() !== 'chatgpt') return undefined;
	const id = fm.conversation_id;
	return typeof id === 'string' && id ? id : undefined;
}

/** The vault as VaultLookup, read once from Obsidian's metadata cache. */
export function vaultLookup(app: App): VaultLookup {
	const byId = new Map<string, string>();
	const byNexus = new Map<string, string>();
	const byName = new Map<string, string | null>();
	const conflictCopies: string[] = [];
	for (const f of app.vault.getFiles()) {
		byName.set(f.name, byName.has(f.name) ? null : f.path);
		if (f.extension !== 'md') continue;
		// Your edited version saved as a copy carries the chat's ID too; it is never the chat's note.
		if (/ \(my edits [^)]*\)$/.test(f.basename)) continue;
		const fm: Record<string, unknown> | undefined = app.metadataCache.getFileCache(f)?.frontmatter;
		const own: unknown = fm?.uuid ?? fm?.session ?? fm?.session_id; // session_id: Hermes
		// conversation_id: a ChatGPT note Nexus AI Chat Importer made (issue #173).
		const nexus = typeof own === 'string' && own ? undefined : nexusChatId(fm);
		const id: unknown = own || nexus;
		if (typeof id !== 'string' || !id) continue;
		// A sync tool's copy of a note both devices changed carries the ID too (conflict-copies.ts).
		if (isConflictCopy(f.basename)) {
			conflictCopies.push(f.path);
			continue;
		}
		const map = nexus ? byNexus : byId;
		const first = map.get(id);
		map.set(id, first === undefined ? f.path : preferOriginal(first, f.path));
	}
	return {
		exists: (p) => findFile(app, p) instanceof TFile,
		// The plugin's own note of a chat comes first; a Nexus note only when there is none.
		transcriptOf: (id) => byId.get(id) ?? byNexus.get(id) ?? null,
		rawLinkOf: (md) => {
			const file = findFile(app, md);
			if (!(file instanceof TFile)) return null;
			const fm: Record<string, unknown> | undefined = app.metadataCache.getFileCache(file)?.frontmatter;
			const raw: unknown = fm?.raw;
			const link = typeof raw === 'string' ? /^\[\[([^\]|#]+)/.exec(raw.trim())?.[1] : undefined;
			return link ? app.metadataCache.getFirstLinkpathDest(link, md)?.path ?? null : null;
		},
		uniqueByName: (name) => byName.get(name) ?? null,
		conflictCopies,
	};
}

/** Downloaded files (Artifacts/, Attachments/) found again by their unique name. Returns how many. */
export function refreshFiles(s: Settings, vault: VaultLookup): number {
	let n = 0;
	for (const a of [...s.claude, ...s.chatgpt, ...s.lumo]) {
		for (const [id, path] of Object.entries(a.web.fileIndex)) {
			if (path.startsWith('skipped: ') || vault.exists(path)) continue;
			const found = vault.uniqueByName(nameOf(path));
			if (found) {
				a.web.fileIndex[id] = found;
				n++;
			}
		}
	}
	return n;
}

/** Refreshes every index against the vault as it is now. */
export function refreshIndex(app: App, s: Settings): ReindexResult {
	const vault = vaultLookup(app);
	const r = refreshEntries(allEntries(s), vault);
	r.relinked += refreshFiles(s, vault);
	if (vault.conflictCopies?.length) r.copies = vault.conflictCopies.length;
	return r;
}

/**
 * Before a sync restores anything: saved chats of one source whose note (or, with `withRaw`, main
 * raw file) is missing are looked up by chat ID, as Refresh index does, and relinked where found.
 * Obsidian Sync shows a rename on another device as a delete plus a new file, so this computer's
 * index can point at the old name. Reads the metadata cache only when something is missing.
 * Then the missing-guard counts again: still too many stops the sync (MassMissingError).
 * Returns how many chats were found in a new place.
 */
export async function relinkMissing(app: App, label: string, entries: readonly IndexedPaths[], withRaw: boolean, fileIndex?: Record<string, string>): Promise<number> {
	const exists = (p: string) => !!p && findFile(app, p) instanceof TFile;
	const gone = (e: IndexedPaths) => !exists(e.md) || (withRaw && !!e.raws[0] && !exists(e.raws[0]));
	// Copies whose paths follow the relinking, so they can be counted again afterwards.
	const missing = entries.filter(gone).map((e): IndexedPaths => {
		const t: IndexedPaths = {
			id: e.id, md: e.md, raws: [...e.raws], state: e.state,
			setMd: (p) => { e.setMd(p); t.md = p; },
			setRaw: (i, p) => { e.setRaw(i, p); t.raws[i] = p; },
		};
		return t;
	});
	if (!missing.length) return 0;
	const was = new Map(missing.map((t) => [t, t.md]));
	refreshEntries(missing, vaultLookup(app));
	for (const t of missing) await followFound(app, t, was.get(t)!, fileIndex);
	const still = missing.filter(gone).length;
	guardMissing(label, entries.length, still);
	const found = missing.length - still;
	if (found) new Notice(t('main.relink.found', { found, label }));
	return found;
}

/**
 * A note found under another name or folder: its saved files (Artifacts/Attachments, named after
 * the note) are looked for in the matching new folders, and when the other device only rewrote
 * the note's own links for that rename (title-follow), the note still counts as unedited.
 */
async function followFound(app: App, t: IndexedPaths, oldMd: string, fileIndex: Record<string, string> | undefined): Promise<void> {
	if (t.md === oldMd) return;
	const note = findFile(app, t.md);
	if (!(note instanceof TFile)) return;
	const oldStem = stemOf(oldMd);
	const newStem = stemOf(t.md);
	const oldDir = dirOf(oldMd);
	const newDir = dirOf(t.md);
	const exists = (p: string) => findFile(app, p) instanceof TFile;
	if (fileIndex) {
		for (const kind of Object.values(KIND_FOLDER)) {
			const from = `${oldDir ? `${oldDir}/` : ''}${kind}/${oldStem}/`;
			const to = `${newDir ? `${newDir}/` : ''}${kind}/${newStem}/`;
			for (const [key, path] of Object.entries(fileIndex)) {
				if (!path.startsWith(from) || exists(path)) continue;
				const next = to + path.slice(from.length);
				if (exists(next)) fileIndex[key] = next;
			}
		}
	}
	const state = t.state;
	if (state?.noteHash === undefined || oldStem === newStem) return;
	const text = await app.vault.read(note);
	if (noteHash(text) !== state.noteHash && noteHash(text.split(newStem).join(oldStem)) === state.noteHash) state.noteHash = noteHash(text);
}

/** A Refresh index result in words. */
export function reindexText(r: ReindexResult): string {
	const found = r.relinked ? t('main.reindex.found', { count: r.relinked, n: r.relinked.toLocaleString() }) : t('main.reindex.nothingMoved');
	const text = t('main.reindex.result', { count: r.checked, n: r.checked.toLocaleString(), found });
	const missing = r.missing ? ` ${t('main.reindex.missing', { count: r.missing, n: r.missing.toLocaleString() })}` : '';
	// A sync tool's conflict copies of chat notes: named, so you can clear them up in that tool.
	const copies = r.copies ? ` ${t('main.reindex.copies', { n: r.copies.toLocaleString() })}` : '';
	return `${text}${missing}${copies}`;
}
