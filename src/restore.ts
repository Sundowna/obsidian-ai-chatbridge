// A note you deleted, whose raw .json is still in the vault, is written again from that file:
// no request to the provider, and it does not use up the "max chats per run" limit.

import { asNote } from './prompt-box';
import { TFile, type App } from 'obsidian';
import { dirOf, rawLink } from './raw-folders';
import type { IndexEntry, NoteState } from './types';
import { createNew, ensureFolder, findFile } from './vaultio';
import { noteHash, withVersionInfo, writeNote, type EditedPolicy, type NoteWrite } from './versions';

/** Turns the saved raw text into the note's text; throws when the raw file is not what it expects. */
export type FromRaw = (rawText: string, jsonLink: string, uuid: string) => string;

/** Throws unless `v` is an object whose `id` is the chat's and whose `list` field is an array. */
export function savedChat<T>(rawText: string, uuid: string, list: string): T {
	const v = JSON.parse(rawText) as Record<string, unknown> | null;
	if (!v || typeof v !== 'object' || v.id !== uuid || !Array.isArray(v[list])) throw new Error('not a saved chat');
	return v as T;
}

/**
 * Writes the missing note of chat `uuid` (`entry`) from its raw file, under its own name and place.
 * False = it could not (no raw file, an older or damaged one): fetch the chat again instead.
 */
export async function restoreNote(app: App, uuid: string, entry: IndexEntry, fromRaw: FromRaw): Promise<boolean> {
	const raw = findFile(app, entry.json);
	if (!(raw instanceof TFile) || findFile(app, entry.md)) return false;
	const folder = dirOf(entry.md);
	let md: string;
	try {
		md = asNote(withVersionInfo(fromRaw(await app.vault.read(raw), rawLink(folder, entry.json), uuid), entry.versions, folder));
	} catch {
		return false;
	}
	await ensureFolder(app, folder);
	await createNew(app, entry.md, md);
	entry.noteHash = noteHash(md);
	return true;
}

/**
 * "Redraw all notes" (Pascal's idea in issue #119): a newer plugin draws more than the one that
 * saved a chat, but an unchanged chat keeps its old note. When asked, each saved note is drawn
 * again from its raw file, with no request to the provider. A note you edited follows "When an
 * edited note gets an update"; properties you added stay; `unread` keeps its value.
 */
export interface Redrawable extends NoteState {
	json?: string;
	md: string;
	synced?: string;
	/** The "Redraw all notes" request this note was last brought up to (settings.redrawAll). */
	redrawn?: string;
}

/** Due for the redraw asked for (`request`, the time of the ask), or not. */
export const redrawDue = (entry: { redrawn?: string } | undefined, request: string | undefined): boolean => !!request && !!entry && entry.redrawn !== request;

/**
 * Draws `entry`'s note again from its raw file: `draw` turns the raw text into the transcript
 * (without version info). Null = no note or raw file, or a raw file it cannot draw (nothing written).
 * `changed` = the note's text is different now.
 */
export async function redrawNote(app: App, entry: Redrawable, draw: (rawText: string) => string, policy: EditedPolicy): Promise<(NoteWrite & { changed: boolean }) | null> {
	const raw = entry.json ? findFile(app, entry.json) : null;
	const note = findFile(app, entry.md);
	if (!(raw instanceof TFile) || !(note instanceof TFile)) return null;
	let md: string;
	try {
		md = withVersionInfo(draw(await app.vault.read(raw)), entry.versions, dirOf(entry.md));
	} catch {
		return null;
	}
	return redrawWith(app, entry, md, policy);
}

/** Writes an already drawn transcript (with version info) over `entry`'s note, as redrawNote does. */
export async function redrawWith(app: App, entry: Redrawable, md: string, policy: EditedPolicy): Promise<NoteWrite & { changed: boolean }> {
	const note = findFile(app, entry.md);
	const before = note instanceof TFile ? await app.vault.read(note) : null;
	const w = await writeNote(app, entry.md, md, { policy, lastHash: entry.noteHash, lastSynced: entry.synced, keep: ['unread'] });
	const after = findFile(app, entry.md);
	const now = after instanceof TFile ? await app.vault.read(after) : null;
	if (w.hash) entry.noteHash = w.hash;
	return { ...w, changed: now !== before };
}

/** The log's words for the notes a redraw changed. */
export function redrawnLog(stems: readonly string[]): string {
	const shown = stems.slice(0, 20).map((w) => `[[${w}]]`).join(', ');
	return `${stems.length} note${stems.length === 1 ? '' : 's'} redrawn from ${stems.length === 1 ? 'its raw file' : 'their raw files'}: ${shown}${stems.length > 20 ? ` +${stems.length - 20} more` : ''}`;
}
