// Adopting saved chats: the vault is the truth, the sync history only remembers it.
//
// A chat the provider lists and the history does not know may still be in the vault: the notes
// came from a backup, this is a new computer, the history file did not travel with the vault
// (a sync tool that leaves plugin folders out), or it has not arrived yet. Before such a chat is
// saved "like new" (a second copy under another name), the sync looks for its note by chat ID,
// as Refresh index does for chats it knows, and takes the note and its raw file over.
// Nothing is written to the vault here, and nothing is asked of the provider.

import { Notice, TFile, type App } from 'obsidian';
import { t } from './i18n';
import { vaultLookup } from './reindex';
import { findFile } from './vaultio';
import { numbered } from './files';
import type { IndexEntry, NoteState, RawVersion } from './types';
import { noteHash, withVersionInfo } from './versions';
import { asNote } from './prompt-box';
import { rawLink } from './raw-folders';

/** Catch a raw-first arrival or a note the metadata cache does not know yet. */
export function arrivalCheck(app: App, singleAccount: boolean) {
	let vault: ReturnType<typeof vaultLookup> | undefined;
	const lookup = () => vault ??= vaultLookup(app);
	const matches = async (folder: string, rawFolder: string, stem: string, id: string): Promise<boolean> => {
		for (const name of [stem, `${stem} (${id.slice(0, 8)})`]) {
			const paths = new Set([`${folder}/${name}.md`, `${rawFolder}/${name}.json`]);
			if (singleAccount) {
				for (const ext of ['md', 'json']) {
					const moved = lookup().uniqueByName(`${name}.${ext}`);
					if (moved) paths.add(moved);
				}
			}
			for (const path of paths) {
				const file = findFile(app, path);
				if (!(file instanceof TFile)) continue;
				if (path.endsWith('.md')) {
					if (noteProps(await app.vault.read(file)).uuid === id) return true;
					continue;
				}
				try {
					const body = JSON.parse(await app.vault.adapter.read(file.path)) as Record<string, unknown>;
					if ((body.uuid ?? body.conversation_id ?? body.id) === id) return true;
				} catch {
					return true; // Still arriving or unreadable.
				}
			}
		}
		return false;
	};
	return { lookup, matches };
}

/** A chat note found in the vault for a chat the history does not list. */
export interface SavedChat {
	id: string;
	md: string;
	/** The raw file its `raw:` link points at, when that file is there. */
	raw: string | null;
	/** The note's properties as written, one line each (`updated`, `created`, `title` …), quotes taken off. */
	props: Record<string, string>;
	/** The earlier versions the note links (`earlier_raw:`), those whose raw file is still there. */
	versions?: RawVersion[];
	/** The note's text as it is in the vault. */
	text: string;
}

/**
 * The fingerprint of an adopted note that reads exactly as this version draws it from its saved
 * raw file: it is as the plugin wrote it, so a later update is no "edit by you". Undefined when
 * it reads differently (you edited it, or an older version drew it): then your edits are judged
 * as for notes from before fingerprints.
 */
export function pristineHash(found: SavedChat, drawn: string | null | undefined): string | undefined {
	if (!drawn) return undefined;
	const now = noteHash(found.text);
	return now === noteHash(asNote(drawn)) ? now : undefined;
}

/**
 * The earlier versions a note names in its properties, as the history keeps them. The note links
 * each version's main raw file; when that version was saved is not in the note (and nothing
 * needs it for a version already kept).
 */
export function noteVersions(app: App, text: string, md: string): RawVersion[] | undefined {
	const m = /^---\n([\s\S]*?)\n---/.exec(text.replace(/\r\n/g, '\n'));
	if (!m) return undefined;
	const lines = m[1]!.split('\n');
	const at = lines.findIndex((l) => /^earlier_raw:\s*$/.test(l));
	if (at < 0) return undefined;
	const out: RawVersion[] = [];
	for (const line of lines.slice(at + 1)) {
		const item = /^\s+-\s*(.+)$/.exec(line);
		if (!item) break;
		let v = item[1]!.trim();
		if (/^".*"$/.test(v)) {
			try {
				v = JSON.parse(v) as string;
			} catch {
				continue;
			}
		}
		const link = /^\[\[([^\]|#]+)/.exec(v)?.[1];
		if (!link) continue;
		const file = app.metadataCache.getFirstLinkpathDest(link, md) ?? findFile(app, link);
		if (file instanceof TFile) out.push({ at: '', files: [file.path] });
	}
	return out.length ? out : undefined;
}

/** Simple `key: value` properties of a note, as the plugin writes them. Lists and nested values are left out. */
export function noteProps(text: string): Record<string, string> {
	const m = /^---\n([\s\S]*?)\n---/.exec(text.replace(/\r\n/g, '\n'));
	const props: Record<string, string> = {};
	if (!m) return props;
	for (const line of m[1]!.split('\n')) {
		const kv = /^([\w-]+):[ \t]*(.*)$/.exec(line);
		if (!kv || kv[2] === '') continue;
		let v = kv[2]!.trim();
		if (/^".*"$/.test(v)) {
			try {
				v = JSON.parse(v) as string;
			} catch {
				// Not JSON after all: kept as written.
			}
		} else if (/^'.*'$/.test(v)) v = v.slice(1, -1).replace(/''/g, "'");
		props[kv[1]!] = String(v);
	}
	return props;
}

/** The same moment, however it is written ("…10:00:00Z", "…10:00:00.000Z", "…+00:00"). */
export function sameMoment(a: string | undefined, b: string | undefined, toleranceMs = 0): boolean {
	if (!a || !b) return false;
	if (a === b) return true;
	const x = Date.parse(a);
	const y = Date.parse(b);
	return !Number.isNaN(x) && !Number.isNaN(y) && Math.abs(x - y) <= toleranceMs;
}

/**
 * Looks in the vault for the notes of these chat IDs. Reads the metadata cache once, and each
 * found note's text for its properties. "(my edits …)" copies and a sync tool's conflict copies
 * are never taken for the note.
 */
export async function findSaved(app: App, ids: readonly string[], lookup?: () => ReturnType<typeof vaultLookup>): Promise<Map<string, SavedChat>> {
	const out = new Map<string, SavedChat>();
	if (!ids.length) return out;
	const find = savedFinder(app, lookup?.());
	for (const id of ids) {
		const found = await find(id);
		if (found) out.set(id, found);
	}
	return out;
}

/**
 * The same look-up one chat at a time, for the syncs that meet their sessions while reading
 * files (desktop apps, Hermes). The vault is read once, at the first question.
 */
export function savedFinder(app: App, vault?: ReturnType<typeof vaultLookup>): (id: string) => Promise<SavedChat | null> {
	return async (id) => {
		vault ??= vaultLookup(app);
		const md = vault.transcriptOf(id);
		if (!md) return null;
		const file = findFile(app, md);
		if (!(file instanceof TFile)) return null;
		const raw = vault.rawLinkOf(md);
		const text = await app.vault.read(file);
		const versions = noteVersions(app, text, md);
		return { id, md, raw: raw && findFile(app, raw) instanceof TFile ? raw : null, props: noteProps(text), ...(versions ? { versions } : {}), text };
	};
}

/** One notice for the sessions a sync took over, for the syncs that adopt one at a time. */
export function adoptedNotice(count: number, label: string): void {
	if (count) new Notice(t('main.adopt.found', { found: count, n: count.toLocaleString(), label }));
}

/**
 * Chats the provider lists (`ids`) that the history (`index`) does not know and that are in the
 * vault all the same: `make` turns each found note into a history entry (or null to leave the
 * chat alone, e.g. a note without its raw file). Returns the adopted notes' paths; the caller
 * saves the settings. A notice says how many, once.
 */
export async function adoptSaved<E extends NoteState>(
	app: App, label: string, index: Record<string, E>, ids: readonly string[], make: (found: SavedChat) => E | null | Promise<E | null>,
	/** The "Redraw all notes" ask in force (settings.redrawAll): see `asRedrawn`. */
	redrawAll?: string,
	/** Notes another account's history already holds (`heldBy`): they are that account's, never adopted here. */
	held?: ReadonlySet<string>,
	lookup?: () => ReturnType<typeof vaultLookup>,
): Promise<string[]> {
	const unknown = ids.filter((id) => !Object.prototype.hasOwnProperty.call(index, id));
	if (!unknown.length) return [];
	const adopted: string[] = [];
	for (const found of (await findSaved(app, unknown, lookup)).values()) {
		if (held?.has(found.md)) continue;
		const entry = await make(found);
		if (entry === null) continue;
		asRedrawn(entry, redrawAll);
		index[found.id] = entry;
		adopted.push(found.md);
	}
	adoptedNotice(adopted.length, label);
	return adopted;
}

/**
 * Taking a note over writes nothing: an ask to "Redraw all notes" made before the note was adopted
 * counts as done for it (ask again to have adopted notes drawn as this version draws them).
 */
export function asRedrawn(entry: NoteState, redrawAll: string | undefined): void {
	if (redrawAll) entry.redrawn = redrawAll;
}

/** The notes the given histories point at: what other accounts of the same provider hold already. */
export function heldBy(indexes: readonly (Record<string, { md?: string }> | undefined)[]): Set<string> {
	const held = new Set<string>();
	for (const index of indexes) for (const e of Object.values(index ?? {})) if (e.md) held.add(e.md);
	return held;
}

/** The log line part for adopted chats. */
export function adoptedPart(count: number): string {
	return `${count} already in this vault (taken over, not saved again)`;
}

/**
 * Files saved for an adopted chat: each one the history does not know yet is looked for under
 * its own name in the chat's folders (`dirs`, e.g. "<folder>/Attachments/<note name>"), so it is
 * not downloaded a second time. Returns how many were found.
 */
export function adoptFiles(app: App, fileIndex: Record<string, string>, files: readonly { id: string; name: string }[], dirs: readonly string[]): number {
	let n = 0;
	// Two files of one name were saved as "x.png" and "x (2).png", in this order.
	const claimed = new Set(Object.values(fileIndex));
	for (const f of files) {
		if (fileIndex[f.id] !== undefined || !f.name) continue;
		search: for (const dir of dirs) {
			for (let i = 1; i < 50; i++) {
				const hit = findFile(app, `${dir}/${i === 1 ? f.name : numbered(f.name, i)}`);
				if (!(hit instanceof TFile)) break;
				if (claimed.has(hit.path)) continue;
				fileIndex[f.id] = hit.path;
				claimed.add(hit.path);
				n++;
				break search;
			}
		}
	}
	return n;
}

/**
 * Every file lying in an adopted chat's folders that the history does not list yet is remembered
 * under a key of its own (`prefix` + its name): files only the provider's chat view names have
 * IDs the saved chat does not hold, and without an entry a later redraw would drop their links.
 * When such a file's real ID turns up, the same content is found again and no copy is made.
 */
export async function adoptFolderFiles(app: App, fileIndex: Record<string, string>, prefix: string, dirs: readonly string[]): Promise<number> {
	const known = new Set(Object.values(fileIndex));
	let n = 0;
	for (const dir of dirs) {
		let files: string[] = [];
		try {
			if (!(await app.vault.adapter.exists(dir))) continue;
			files = (await app.vault.adapter.list(dir)).files;
		} catch {
			continue;
		}
		for (const path of files) {
			if (known.has(path)) continue;
			fileIndex[`${prefix}${path.slice(path.lastIndexOf('/') + 1)}`] = path;
			known.add(path);
			n++;
		}
	}
	return n;
}

/**
 * The adopt step for a source whose history entries are plain `IndexEntry`s (Gemini, AI Studio,
 * Lumo): each listed chat the history does not know, whose note and raw file are in the vault,
 * gets an entry. When the note says it holds the version the provider lists, the chat counts as
 * unchanged; otherwise it is fetched and its own note updated. Returns how many were adopted.
 */
export async function adoptListed(
	app: App, label: string, index: Record<string, IndexEntry>, items: readonly { uuid: string; updated_at: string }[],
	/** The note as this version draws it from the saved raw file (its text, the link to it, the chat ID), to tell an untouched note. */
	draw?: (rawText: string, jsonLink: string, uuid: string, found: SavedChat) => string,
	redrawAll?: string,
	held?: ReadonlySet<string>,
): Promise<number> {
	const byId = new Map(items.map((it) => [it.uuid, it]));
	const adopted = await adoptSaved(app, label, index, items.map((it) => it.uuid), async (found) => {
		if (!found.raw) return null; // a note without its raw file is not enough to go on
		const entry = adoptedEntry(found, byId.get(found.id)!.updated_at);
		if (draw) {
			try {
				const raw = findFile(app, found.raw);
				const folder = found.md.split('/').slice(0, -1).join('/');
				const hash = raw instanceof TFile ? pristineHash(found, withVersionInfo(draw(await app.vault.read(raw), rawLink(folder, found.raw), found.id, found), found.versions, folder)) : undefined;
				if (hash) entry.noteHash = hash;
			} catch {
				// A raw file that cannot be drawn: no fingerprint, the note is judged by its text later.
			}
		}
		return entry;
	}, redrawAll, held);
	return adopted.length;
}

/**
 * The history entry of an adopted chat. No fingerprint of the note: whether you edited it is
 * judged as for notes from before fingerprints (versions.ts `wasEdited`), from the note's time
 * and whether the new text still holds all of the old.
 */
export function adoptedEntry(found: SavedChat, listed: string, toleranceMs = 0): IndexEntry {
	const noted = found.props.updated ?? '';
	return { updated_at: sameMoment(noted, listed, toleranceMs) ? listed : noted, json: found.raw ?? '', md: found.md, synced: noted, ...(found.versions ? { versions: found.versions } : {}) };
}

/**
 * A file about to be saved into `dir` under `name`: the path of the file already there with
 * exactly these bytes ("x.png", "x (2).png" …), or null. So a file that is in the vault without
 * the history knowing it is not saved a second time.
 */
export async function sameSaved(app: App, dir: string, name: string, bytes: ArrayBuffer): Promise<string | null> {
	const want = new Uint8Array(bytes);
	for (let i = 1; i < 50; i++) {
		const hit = findFile(app, `${dir}/${i === 1 ? name : numbered(name, i)}`);
		if (!(hit instanceof TFile)) return null;
		if (hit.stat && hit.stat.size !== want.byteLength) continue;
		const have = new Uint8Array(await app.vault.readBinary(hit));
		if (have.byteLength === want.byteLength && have.every((b, k) => b === want[k])) return hit.path;
	}
	return null;
}
