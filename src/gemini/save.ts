// Saving a list of Google chats (Gemini or AI Studio) into one folder: new and changed ones,
// plus ones whose files were deleted from the vault. A chat has one note: when it continues,
// the note is rewritten and the version before stays in the raw folder (see versions.ts).

import { noteRuled, ruledAgain, ruledOut, type FileRules } from '../file-rules';
import { safeFileName } from '../files';
import { TFile, type App } from 'obsidian';
import { withAccount } from '../accounts';
import { appendLog } from '../log';
import { relinkMissing, webEntries } from '../reindex';
import { redrawDue, redrawNote, redrawnLog, restoreNote, savedChat, type FromRaw } from '../restore';
import type AIChatBridge from '../main';
import { baseName, dailyNoteName, tagAccount } from '../naming';
import type { ProgressFn } from '../progress';
import { newestFirst, pickTodo, type Todo } from '../select';
import { adoptedPart, adoptListed, heldBy } from '../adopt';
import type { GeminiAccount } from '../settings';
import { renderGeminiTranscript, renderStudioTranscript } from './transcript';
import type { GeminiChat, StudioPrompt } from './types';
import type { IndexEntry, ListItem } from '../types';
import { createNew, ensureFolder, findFile, freeStem } from '../vaultio';
import { dirOf, rawLink } from '../raw-folders';
import { addVersion, editsLog, keepVersion, noEdits, recordEdit, setNoteFlag, withVersionInfo, writeNote, writeRaw, type EditedReport } from '../versions';
import { followTitles, renamedLog } from '../title-follow';

export interface GoogleSyncResult {
	/** Notes renamed because the chat was renamed at the provider (title-follow.ts). */
	renamed?: string[];
	renameFailed?: string[];
	listed: number;
	unchanged: number;
	newCount: number;
	changedCount: number;
	leftForLater: number;
	written: string[];
	restored: string[];
	/** Saved chats found by ID in a new place (renamed or moved elsewhere) and relinked. */
	relinked: number;
	/** Chats the history did not know whose notes were in the vault already: taken over (adopt.ts). */
	adopted?: number;
	/** Notes whose pinned mark was brought up to date without fetching the chat. */
	flagChanges: number;
	/** Chats that could not be read and were left out. */
	failed: string[];
	/** Notes you had edited whose chat continued. */
	edits: EditedReport;
	stopped?: string;
	/** Pictures the AI made, saved beside their chat this run, and those that could not be fetched (their link stays). */
	picturesSaved?: number;
	picturesSkipped?: number;
	/** Pictures your file rules left out (file-rules.ts). */
	filesRuledOut?: number;
	/** Notes "Redraw all notes" changed (restore.ts). */
	redrawnAll?: string[];
	/** Google refused a later page of the chat list: where the list stopped, for the log (#130). */
	listCut?: string;
	/** Only the recent part of the list was read; the rest was known (quick-list.ts). */
	quickList?: boolean;
	/** Set when the run waits for a rate-limit pause to end (not an error). */
	resumeAt?: number;
	/** The Browser link could not reach the browser (closed, not paired, not logged in there): skipped, not an error. */
	linkSkipped?: string;
}

const stemOf = (p: string): string => (p.split('/').pop() ?? '').replace(/\.md$/, '');

export const emptyResult = (): GoogleSyncResult => ({ listed: 0, unchanged: 0, newCount: 0, changedCount: 0, leftForLater: 0, written: [], restored: [], relinked: 0, flagChanges: 0, failed: [], edits: noEdits() });

/** What one chat becomes: its file name's date, and the two files' contents. */
export interface Saved {
	createdAt: string;
	json: string;
	/** Gets the transcript's link to the raw .json (its file name, or its path when in another folder), and the pictures saved for this chat (address -> vault path). */
	md: (jsonLink: string, pictures?: ReadonlyMap<string, string>) => string;
	/** Pictures the AI made in this chat, to save beside it: their address and a file name without ending. */
	pictures?: { url: string; name: string; text?: string }[];
}

/** Fetches one picture (GeminiApi.picture); null = not available, the note keeps its link. */
export type PictureSource = (url: string) => Promise<{ bytes: ArrayBuffer; type: string } | null>;

const PICTURE_ENDING: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };

/** The pictures of `list` already saved in `dir`, by their address: the note's links, without a request. */
export function savedPictures(app: App, list: readonly { url: string; name: string; text?: string }[], dir: string): Map<string, string> {
	const where = new Map<string, string>();
	for (const { url, name, text } of list) {
		const paths = text !== undefined ? [`${dir}/${safeFileName(name)}`] : [...new Set(Object.values(PICTURE_ENDING))].map((e) => `${dir}/${name}.${e}`);
		const have = paths.find((path) => findFile(app, path) instanceof TFile);
		if (have) where.set(url, have);
	}
	return where;
}

/**
 * Saves a chat's pictures to <note folder>/Attachments/<stem>/ and says where each is. A picture
 * saved before (same name, any ending) is kept and not fetched again; one that cannot be fetched
 * is counted and keeps its link in the note.
 */
async function savePictures(app: App, list: readonly { url: string; name: string; text?: string }[], dir: string, fetch: PictureSource, result: GoogleSyncResult, rules?: FileRules): Promise<Map<string, string>> {
	const leaveOut = (): void => {
		result.filesRuledOut = (result.filesRuledOut ?? 0) + 1;
	};
	const where = new Map<string, string>();
	for (const { url, name, text } of list) {
		if (text !== undefined) {
			// Held by the chat itself (a canvas file, a drawing), under its own name; kept once saved.
			const own = `${dir}/${safeFileName(name)}`;
			if (!(findFile(app, own) instanceof TFile)) {
				await ensureFolder(app, dir);
				await createNew(app, own, new TextEncoder().encode(text).buffer);
				result.picturesSaved = (result.picturesSaved ?? 0) + 1;
			}
			where.set(url, own);
			continue;
		}
		const have = [...new Set(Object.values(PICTURE_ENDING))].map((e) => `${dir}/${name}.${e}`).find((path) => findFile(app, path) instanceof TFile);
		if (have) {
			where.set(url, have);
			continue;
		}
		// Your file rules: pictures left out are not fetched; the note keeps its link, as for one not available.
		if (ruledOut(rules, { name, isImage: true })) {
			leaveOut();
			continue;
		}
		const got = await fetch(url);
		// Judged with the ending it is saved with, so "png" in the extra endings leaves it out (audit 2026-12-08).
		if (got && ruledOut(rules, { name: `${name}.${PICTURE_ENDING[got.type] ?? 'png'}`, isImage: true, sizeBytes: got.bytes.byteLength })) {
			leaveOut();
			continue;
		}
		if (!got) {
			result.picturesSkipped = (result.picturesSkipped ?? 0) + 1;
			continue;
		}
		await ensureFolder(app, dir);
		const path = `${dir}/${name}.${PICTURE_ENDING[got.type] ?? 'png'}`;
		await createNew(app, path, got.bytes);
		where.set(url, path);
		result.picturesSaved = (result.picturesSaved ?? 0) + 1;
	}
	return where;
}

/** Google's number for the signed-in account as the Gemini page gives it, or '' when it is not one. */
export const googleAccountId = (v: unknown): string => (typeof v === 'string' && /^\d{10,30}$/.test(v) ? v : '');

/**
 * Another account of the plugin that is signed in with the same Google account, or undefined.
 * Two such accounts would save every chat twice. An unknown account (`who` empty) matches nobody.
 */
export function sameGoogleLogin(accounts: readonly GeminiAccount[], account: GeminiAccount, who: string | undefined): GeminiAccount | undefined {
	return who ? accounts.find((other) => other !== account && other.web.userId === who) : undefined;
}

export const SAME_GOOGLE_LOGIN = (label: string): string => `This login is the same Google account as "${label}". Log in with a different account, or remove this one.`;

/** A Gemini chat's note from its saved raw file. */
export const geminiFromRaw = (label: string, showReasoning = true): FromRaw => (raw, link, uuid) => tagAccount(renderGeminiTranscript(savedChat<GeminiChat>(raw, uuid, 'turns'), link, showReasoning), label);
/** An AI Studio prompt's note from its saved raw file. */
export const studioFromRaw = (label: string, showReasoning = true, pictures?: (p: StudioPrompt) => ReadonlyMap<string, string>): FromRaw => (raw, link, uuid) => {
	const p = savedChat<StudioPrompt>(raw, uuid, 'messages');
	return tagAccount(renderStudioTranscript(p, link, showReasoning, pictures?.(p)), label);
};

/** A yes/no mark the provider's chat list carries for every chat (Gemini: pinned), kept up to date in the note. */
export interface ChatFlag {
	key: string;
	of: (item: ListItem) => boolean;
}

/**
 * Chats that are not fetched in this run: when the mark flipped at the provider, only that
 * property is changed in the note. Returns how many notes were changed.
 */
export async function keepFlags(plugin: AIChatBridge, items: readonly ListItem[], index: Record<string, IndexEntry>, skip: ReadonlySet<string>, flag: ChatFlag): Promise<number> {
	let changed = 0;
	let dirty = false;
	for (const item of items) {
		const known = index[item.uuid];
		const now = flag.of(item);
		if (!known || skip.has(item.uuid) || known.flagged === now) continue;
		if (await setNoteFlag(plugin.app, known.md, flag.key, now)) changed++;
		known.flagged = now;
		dirty = true;
	}
	if (dirty) await plugin.saveSettings();
	return changed;
}

/** A saved chat whose note or raw file is gone: the whole list is then read, so it comes back at this sync. */
export function fileGone(app: App, index: Record<string, IndexEntry>): boolean {
	const exists = (path: string): boolean => findFile(app, path) instanceof TFile;
	return Object.values(index).some((entry) => !exists(entry.md) || !exists(entry.json));
}

export async function saveChats(
	plugin: AIChatBridge,
	items: ListItem[],
	index: Record<string, IndexEntry>,
	folder: string,
	/** Where the raw .json files go; the transcript folder when they have no folder of their own. */
	rawFolder: string,
	read: (item: ListItem) => Promise<Saved | null>,
	progress: ProgressFn,
	result: GoogleSyncResult,
	/**
	 * `label`: what the chats are called in the safety stop; `fromRaw`: the note from its saved raw file;
	 * `redraw`: the same with the pictures already saved in `dir` (for "Redraw all notes");
	 * `rawPictures`: the pictures a saved raw file names, judged again when the file rules change.
	 */
	o: { label: string; fromRaw: FromRaw; redraw?: (rawText: string, jsonLink: string, uuid: string, dir: string) => string; flag?: ChatFlag; pictures?: PictureSource; rawPictures?: (rawText: string, uuid: string) => readonly { url: string; name: string; text?: string }[] },
): Promise<void> {
	const app = plugin.app;
	const exists = (path: string): boolean => findFile(app, path) instanceof TFile;
	// Chats the history does not know but the vault holds: taken over by chat ID (adopt.ts).
	result.adopted = await adoptListed(app, o.label, index, items, o.fromRaw, plugin.settings.redrawAll, heldBy(plugin.settings.gemini.flatMap((a) => [a.web.index, a.studio.index]).filter((other) => other !== index)));
	if (result.adopted) await plugin.saveSettings();
	// Renamed at Google since: the note and its files take the new name (title-follow.ts).
	const titles = await followTitles(app, plugin.settings, items.map((it) => ({ id: it.uuid, title: it.name })), (id) => index[id], result);
	if (titles.changed) await plugin.saveSettings();
	const todo = pickTodo(items, index);
	const queued = new Set(todo.map((t) => t.item.uuid));
	const lost = (it: ListItem): boolean => {
		const known = index[it.uuid];
		return !!known && !queued.has(it.uuid) && (!exists(known.json) || !exists(known.md));
	};
	// Before anything is written: missing chats are looked for by chat ID and relinked; many
	// still missing means a wrong sync history or a vault still syncing, not deletions.
	result.relinked = await relinkMissing(app, o.label, webEntries(index), true);
	if (result.relinked) await plugin.saveSettings();
	result.listed = items.length;
	// A deleted note whose raw file is still there is written again from it; the rest is fetched.
	const recoveries: Todo[] = [];
	let rebuilt = 0;
	for (const item of items.filter(lost)) {
		const known = index[item.uuid]!;
		if (await restoreNote(app, item.uuid, known, o.fromRaw)) {
			await plugin.saveSettings();
			result.restored.push(stemOf(known.md));
			rebuilt++;
		} else recoveries.push({ item, isUpdate: true });
	}
	result.unchanged = items.length - todo.length - recoveries.length - rebuilt;
	const jobs = newestFirst([...todo, ...recoveries]);
	// "Redraw all notes" (issue #119): every saved note not fetched in this run drawn again from its raw file.
	const request = plugin.settings.redrawAll;
	if (request && o.redraw) {
		const redraw = o.redraw;
		const fetching = new Set(jobs.map((j) => j.item.uuid));
		let unsaved = 0;
		for (const item of items) {
			const known = index[item.uuid];
			if (!redrawDue(known, request) || fetching.has(item.uuid)) continue;
			const e = known!;
			const noteFolder = dirOf(e.md);
			const w = await redrawNote(app, e, (raw) => redraw(raw, rawLink(noteFolder, e.json), item.uuid, `${noteFolder}/Attachments/${stemOf(e.md)}`), plugin.settings.editedNotes);
			e.redrawn = request;
			if (w) recordEdit(result.edits, w, e.md);
			if (w?.changed) {
				(result.redrawnAll ??= []).push(stemOf(e.md));
				unsaved = 0;
				await plugin.saveSettings();
			} else if (++unsaved >= 50) {
				unsaved = 0;
				await plugin.saveSettings();
			}
		}
		if (unsaved) await plugin.saveSettings();
	}
	const max = plugin.settings.maxChatsPerRun;
	const batch = max > 0 ? jobs.slice(0, max) : jobs;
	result.leftForLater = jobs.length - batch.length;
	if (o.flag) result.flagChanges = await keepFlags(plugin, items, index, new Set(jobs.map((j) => j.item.uuid)), o.flag);

	for (const [i, { item, isUpdate }] of batch.entries()) {
		progress(`${i + 1} of ${batch.length}: ${item.name}`, i, batch.length);
		const isRecovery = isUpdate && !queued.has(item.uuid);
		const saved = await read(item);
		if (!saved) {
			result.failed.push(item.name);
			continue;
		}
		// A chat that continues (or whose files were deleted) keeps its one note and its name.
		const before = isUpdate ? index[item.uuid] : undefined;
		const noteFolder = before ? dirOf(before.md) : folder;
		await ensureFolder(app, noteFolder);
		const stem = before ? stemOf(before.md) : freeStem(app, folder, baseName(saved.createdAt, item.name), item.uuid, rawFolder);
		const json = before?.json ?? `${rawFolder}/${stem}.json`;
		const rules = plugin.settings.fileRules;
		const ruledBefore = result.filesRuledOut ?? 0;
		const md = before?.md ?? `${folder}/${stem}.md`;
		// A recovery is the same version again, so there is no earlier one to keep.
		const versions = addVersion(before, before && !isRecovery ? await keepVersion(app, [json], before.updated_at, saved.json) : null);
		await writeRaw(app, json, saved.json);
		const pictures = o.pictures && saved.pictures?.length ? await savePictures(app, saved.pictures, `${noteFolder}/Attachments/${stem}`, o.pictures, result, rules) : undefined;
		const note = await writeNote(app, md, withVersionInfo(saved.md(rawLink(noteFolder, json), pictures), versions, noteFolder), { policy: plugin.settings.editedNotes, lastHash: before?.noteHash, lastSynced: before?.synced, keep: isRecovery ? ['unread'] : [] });
		recordEdit(result.edits, note, md);
		// A pin taken away since the last version must not stay in the note as if you had added it.
		if (o.flag) await setNoteFlag(app, md, o.flag.key, o.flag.of(item));
		index[item.uuid] = { updated_at: item.updated_at, json, md, synced: new Date().toISOString(), versions, noteHash: note.hash, title: item.name.trim() || undefined, ...(o.flag ? { flagged: o.flag.of(item) } : {}), ...(request ? { redrawn: request } : {}) };
		// Pictures the rules left out: looked at again once the rules change, even if the chat does not.
		noteRuled(index[item.uuid]!, (result.filesRuledOut ?? 0) - ruledBefore, rules);
		await plugin.saveSettings();
		if (isRecovery) result.restored.push(stem);
		else {
			result.written.push(stem);
			if (isUpdate) result.changedCount++;
			else result.newCount++;
		}
	}

	// F-file-rules (2026-12-08, parity): a saved chat not fetched in this run whose pictures the
	// rules left out under other rules than today's is judged again from its raw file (no chat
	// request), the pictures now allowed are fetched and saved, and its note is drawn again.
	// A chat whose pictures were all allowed has no mark and costs nothing here.
	const rules = plugin.settings.fileRules;
	if (o.pictures && o.rawPictures && o.redraw) {
		const { pictures: fetchPic, rawPictures, redraw } = o;
		const fetching = new Set(jobs.map((j) => j.item.uuid));
		for (const item of items) {
			const e = index[item.uuid];
			if (!e || fetching.has(item.uuid) || !ruledAgain(e, rules)) continue;
			const raw = findFile(app, e.json);
			if (!(raw instanceof TFile) || !exists(e.md)) continue;
			let list: readonly { url: string; name: string; text?: string }[];
			try {
				list = rawPictures(await app.vault.read(raw), item.uuid);
			} catch {
				continue; // an older or damaged raw file: judged when the chat changes
			}
			const noteFolder = dirOf(e.md);
			const dir = `${noteFolder}/Attachments/${stemOf(e.md)}`;
			const ruledBefore = result.filesRuledOut ?? 0;
			const savedBefore = result.picturesSaved ?? 0;
			await savePictures(app, list, dir, fetchPic, result, rules);
			if ((result.picturesSaved ?? 0) > savedBefore) {
				const w = await redrawNote(app, e, (text) => redraw(text, rawLink(noteFolder, e.json), item.uuid, dir), plugin.settings.editedNotes);
				if (w) recordEdit(result.edits, w, e.md);
			}
			noteRuled(e, (result.filesRuledOut ?? 0) - ruledBefore, rules);
			await plugin.saveSettings();
		}
	}
}

/** What went wrong, for the log. A JSON error can quote its input, so that kind shows only its name. */
export function failureText(e: unknown): string {
	if (!(e instanceof Error) || e instanceof SyntaxError) return e instanceof Error ? e.name : 'unknown error';
	return `${e.name}: ${e.message.slice(0, 160)}`;
}

export async function writeLog(plugin: AIChatBridge, site: string, account: GeminiAccount, r: GoogleSyncResult): Promise<void> {
	const now = new Date();
	const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
	const parts = [`${r.newCount} new`, `${r.changedCount} changed`, `${r.unchanged} unchanged`];
	if (r.leftForLater) parts.push(`${r.leftForLater} left for next run`);
	if (r.restored.length) parts.push(`${r.restored.length} restored after deletion`);
	if (r.relinked) parts.push(`${r.relinked} found in a new place (renamed or moved elsewhere)`);
	if (r.adopted) parts.push(adoptedPart(r.adopted));
	if (r.flagChanges) parts.push(`pinned updated on ${r.flagChanges} note${r.flagChanges === 1 ? '' : 's'}`);
	parts.push(...renamedLog(r));
	parts.push(...editsLog(r.edits));
	if (r.picturesSaved) parts.push(`${r.picturesSaved} picture${r.picturesSaved === 1 ? '' : 's'} saved`);
	if (r.redrawnAll?.length) parts.push(redrawnLog(r.redrawnAll));
	if (r.filesRuledOut) parts.push(`${r.filesRuledOut} picture${r.filesRuledOut === 1 ? '' : 's'} left out by your file rules`);
	if (r.picturesSkipped) parts.push(`${r.picturesSkipped} picture${r.picturesSkipped === 1 ? '' : 's'} not available (linked instead)`);
	if (r.failed.length) parts.push(`could not read: ${r.failed.slice(0, 10).join(', ')}`);
	if (r.listCut) parts.push(r.listCut);
	let line = `- [[${dailyNoteName(now)}]] ${time} – **${withAccount(site, plugin.settings.gemini, account)}:** ${parts.join(', ')}`;
	if (r.written.length) line += `: ${r.written.slice(0, 20).map((w) => `[[${w}]]`).join(', ')}${r.written.length > 20 ? ` +${r.written.length - 20} more` : ''}`;
	if (r.stopped) line += ` – **stopped:** ${r.stopped}`;
	if (r.linkSkipped) line += ` – **skipped:** ${r.linkSkipped}`;
	try {
		await appendLog(plugin.app, plugin.settings.logPath, line, now);
	} catch (e) {
		console.error('AI ChatBridge: could not write log', e instanceof Error ? e.message : e);
	}
}
