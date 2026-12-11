// One Hermes sync run: snapshot each enabled profile's state.db (read-only, see reader.ts) ->
// skip unchanged and still-active sessions -> write a transcript for each new or changed one -> log.
// Like every other provider, a session has one note: when it goes on, the note is rewritten and
// the version before stays in the raw folder (see versions.ts). An unchanged one is never touched.

import { redrawDue, redrawnLog, redrawWith } from '../restore';
import { asNote } from '../prompt-box';
import { FileSystemAdapter, TFile } from 'obsidian';
import type AIChatBridge from '../main';
import { appendLog } from '../log';
import { localEntries, relinkMissing } from '../reindex';
import { adoptedNotice, adoptedPart, savedFinder } from '../adopt';
import { baseName, dailyNoteName, safeTitle } from '../naming';
import type { ProgressFn } from '../progress';
import { cleanFolder } from '../settings';
import { createNew, ensureFolder, findFile, freeStem } from '../vaultio';
import { dirOf, masterRaw, mirrorRaw, rawLink } from '../raw-folders';
import { addVersion, editsLog, keepNoteAsVersion, keepVersion, noEdits, noteHash, recordEdit, withVersionInfo, writeNote, writeRaw, type EditedReport } from '../versions';
import { buildSession, columns, messagesSql, revisionOf, sessionsSql, toMessageRow, toSessionRow } from './parse';
import { profileGone } from './profiles';
import { isPrivatePath, nodeRequire, pickBackend, type Snapshot, type SqliteBackend } from './reader';
import { hermesFiles, renderHermesTranscript } from './render';
import { nodeDesktopFs, type DesktopFs } from '../desktop/scan';
import { saveSessionFiles } from '../desktop/session-save';
import { noteRuled, ruledAgain } from '../file-rules';
import type { HermesIndexEntry, HermesMessageRow, HermesProfile, HermesSession, HermesSessionRow } from './types';
import { followTitle, noteRename, renamedLog } from '../title-follow';

export interface HermesSyncResult {
	/** Notes renamed because the chat was renamed at the provider (title-follow.ts). */
	renamed?: string[];
	renameFailed?: string[];
	listed: number;
	unchanged: number;
	newCount: number;
	changedCount: number;
	leftForLater: number;
	/** Sessions with a message in the last few minutes (still being written). */
	active: number;
	empty: number;
	/** Files Hermes showed in its answers, saved beside the notes. */
	filesSaved: number;
	/** Files your file rules left out (file-rules.ts). */
	filesRuledOut?: number;
	/** Notes "Redraw all notes" changed (restore.ts). */
	redrawnAll?: string[];
	written: string[];
	restored: string[];
	/** Saved chats found by ID in a new place (renamed or moved elsewhere) and relinked. */
	relinked: number;
	/** Chats the history did not know whose notes were in the vault already: taken over (adopt.ts). */
	adopted?: number;
	/** Which SQLite reader was used. */
	backend?: string;
	/** Profiles turned on whose state.db is gone: skipped, the others still sync. */
	missing: string[];
	/** Notes you had edited whose session went on. */
	edits: EditedReport;
	stopped?: string;
}

export const anyHermesEnabled = (plugin: AIChatBridge): boolean => plugin.settings.hermes.profiles.some((p) => p.enabled);

const CHUNK = 500;
const stemOf = (p: string): string => (p.split('/').pop() ?? '').replace(/\.md$/, '');

async function loadMessages(db: Snapshot, cols: Set<string>, ids: string[]): Promise<Map<string, HermesMessageRow[]>> {
	const out = new Map<string, HermesMessageRow[]>(ids.map((id) => [id, []]));
	for (let i = 0; i < ids.length; i += CHUNK) {
		const part = ids.slice(i, i + CHUNK);
		for (const r of await db.query(messagesSql(cols, part.length), part)) {
			const m = toMessageRow(r);
			out.get(m.sessionId)?.push(m);
		}
	}
	return out;
}

interface Todo {
	row: HermesSessionRow;
	session: HermesSession;
	isUpdate: boolean;
	restoreTo?: string;
}

/**
 * @param only     sync just this profile (its Sync button)
 * @param backend  the SQLite reader; found automatically when left out (tests pass their own)
 */
export async function runHermesSync(
	plugin: AIChatBridge,
	progress: ProgressFn = () => undefined,
	only?: string,
	backend?: SqliteBackend | null,
	now = Date.now(),
	fs: DesktopFs | null = typeof window === 'undefined' ? null : nodeDesktopFs(),
): Promise<HermesSyncResult> {
	const app = plugin.app;
	const s = plugin.settings;
	const h = s.hermes;
	const result: HermesSyncResult = { listed: 0, unchanged: 0, newCount: 0, changedCount: 0, leftForLater: 0, active: 0, empty: 0, filesSaved: 0, written: [], restored: [], relinked: 0, missing: [], edits: noEdits() };
	const exists = (p: string | undefined): boolean => !!p && findFile(app, p) instanceof TFile;
	const quietMs = Math.max(0, s.desktop.quietMinutes) * 60_000;
	let budget = s.maxChatsPerRun > 0 ? s.maxChatsPerRun : Infinity;

	try {
		if (!nodeRequire()) throw new Error('Hermes chats can only be read on a computer.');
		const base = cleanFolder(h.folder);
		if (!base) throw new Error('The Hermes folder setting is empty or invalid.');
		// A profile whose state.db is gone (deleted, renamed, or a drive not plugged in) is skipped,
		// so one stale entry never stops the others. It stays in the list until you remove it.
		const wanted = h.profiles.filter((p) => p.enabled && (!only || p.id === only));
		// Private before missing: a Private profile is refused even when its folder is gone.
		const secret = wanted.find((p) => isPrivatePath(p.path));
		if (secret) throw new Error(`Profile "${secret.label}" is inside a Private folder and is never read.`);
		const profiles = wanted.filter((p) => !profileGone(p));
		result.missing = wanted.filter((p) => !profiles.includes(p)).map((p) => p.label);
		if (!profiles.length) return result;
		const reader = backend === undefined ? await pickBackend(h.pythonPath, profiles.map((p) => p.path)) : backend;
		if (!reader) throw new Error('No way to read SQLite here: Obsidian has no built-in SQLite and no working Python was found. Set one under Hermes → Advanced → Python.');
		result.backend = reader.name;
		// Before anything is written: missing chats are looked for by session ID and relinked; many
		// still missing means a wrong sync history or a vault still syncing, not deletions.
		for (const p of profiles) {
			result.relinked += await relinkMissing(app, `Hermes chats of "${p.label}"`, localEntries(p.index, (e) => e.json, (e, path) => (e.json = path)), false);
		}
		if (result.relinked) await plugin.saveSettings();

		for (const profile of profiles) {
			progress(`Hermes ${profile.label}: reading sessions…`);
			const db = await reader.snapshot(`${profile.path}/state.db`);
			try {
				budget = await syncProfile(plugin, profile, db, `${base}/${safeTitle(profile.label)}`, result, progress, quietMs, now, budget, exists, fs);
			} finally {
				await db.close();
			}
			await plugin.saveSettings();
		}
	} catch (e) {
		result.stopped = e instanceof Error ? e.message : String(e);
	}
	await writeLog(plugin, result);
	return result;
}

async function syncProfile(
	plugin: AIChatBridge,
	profile: HermesProfile,
	db: Snapshot,
	folder: string,
	result: HermesSyncResult,
	progress: ProgressFn,
	quietMs: number,
	now: number,
	budget: number,
	exists: (p: string | undefined) => boolean,
	fs: DesktopFs | null,
): Promise<number> {
	const app = plugin.app;
	const sessionCols = await columns(db, 'sessions');
	const messageCols = await columns(db, 'messages');
	if (!sessionCols.has('id') || !messageCols.has('session_id')) throw new Error(`${profile.label}: state.db has no Hermes sessions table.`);
	const rows = (await db.query(sessionsSql(sessionCols))).map(toSessionRow);
	result.listed += rows.length;
	const ignored = (profile.ignored ??= {});
	const includeSubagents = plugin.settings.desktop.includeSubagents;
	const rules = plugin.settings.fileRules;
	/** Files the rules left out under other rules than today's: judged again now, though the session did not change. */
	const rulesDue = (e: HermesIndexEntry): boolean => !!fs && plugin.settings.desktop.saveFiles && ruledAgain(e, rules);

	const findSavedNote = savedFinder(app);
	let adoptedHere = 0;
	const candidates: { row: HermesSessionRow; isUpdate: boolean; restoreTo?: string }[] = [];
	/** Unchanged sessions whose note "Redraw all notes" draws again. */
	const redraws: HermesSessionRow[] = [];
	let titled = false;
	for (const row of rows) {
		if (!row.messageRows) continue;
		if ((row.isSubagent && !includeSubagents) || (row.cwd && isPrivatePath(row.cwd))) continue;
		const rev = revisionOf(row);
		if (row.lastMessageAt && now - row.lastMessageAt * 1000 < quietMs) {
			result.active++;
			continue;
		}
		if (ignored[row.id] === rev) {
			result.empty++;
			continue;
		}
		let entry = profile.index[row.id];
		if (!entry) {
			// Not in the history, but its note may be in the vault (a backup, a history that did not
			// travel): taken over by session ID, then drawn into that note (adopt.ts).
			const found = await findSavedNote(row.id);
			// A note another profile's history holds is that profile's (two profiles on one folder).
			if (found && !plugin.settings.hermes.profiles.some((p) => p !== profile && Object.values(p.index).some((e) => e.md === found.md))) {
				const noted = found.props.updated ?? '';
				// Its raw file holds the session's row as it was saved: the same revision = nothing to write.
				let savedRev = '';
				if (found.raw) {
					try {
						const rawFile = findFile(app, found.raw);
						const kept = (rawFile instanceof TFile ? JSON.parse(await app.vault.read(rawFile)) : {}) as { session?: HermesSessionRow };
						if (kept.session && kept.session.id === row.id) savedRev = revisionOf(kept.session);
					} catch {
						// An unreadable raw file: the session is drawn into its note again.
					}
				}
				entry = profile.index[row.id] = { ...(plugin.settings.redrawAll ? { redrawn: plugin.settings.redrawAll } : {}), rev: savedRev, updated: noted, md: found.md, ...(found.raw ? { json: found.raw } : {}), synced: noted, ...(found.versions ? { versions: found.versions } : {}) };
				result.adopted = (result.adopted ?? 0) + 1;
				adoptedHere++;
			}
		}
		// Retitled in Hermes since: the note and its files take the new name (title-follow.ts).
		if (entry) {
			const seen = entry.title;
			const moved = await followTitle(app, plugin.settings, entry, row.title, row.id);
			noteRename(result, moved);
			if (entry.title !== seen) titled = true;
		}
		if (entry && entry.rev === rev) {
			if (exists(entry.md)) {
				result.unchanged++;
				if (redrawDue(entry, plugin.settings.redrawAll) || rulesDue(entry)) redraws.push(row);
				continue;
			}
			// Transcript deleted from the vault: write it again under the same name, so links stay valid.
			candidates.push({ row, isUpdate: false, restoreTo: entry.md });
			continue;
		}
		candidates.push({ row, isUpdate: !!entry });
	}

	if (titled || adoptedHere) await plugin.saveSettings();
	adoptedNotice(adoptedHere, `Hermes chats of "${profile.label}"`);
	const messages = await loadMessages(db, messageCols, [...candidates, ...redraws.map((row) => ({ row }))].map((c) => c.row.id));
	const dbPath = `${profile.path}/state.db`;
	// "Redraw all notes" (issue #119): unchanged sessions' notes drawn again, as this version draws them.
	for (const row of redraws) {
		const entry = profile.index[row.id]!;
		// Also when your file rules changed since they left a file out: its files are judged again and
		// the note drawn again with them, as claude.ai, ChatGPT and Lumo do.
		const redraw = redrawDue(entry, plugin.settings.redrawAll);
		const session = buildSession(row, messages.get(row.id) ?? [], profile.label);
		if (session) {
			const folder = dirOf(entry.md);
			// The files its answers show, from this computer, as a write saves them (copied, never downloaded).
			const shown = fs && plugin.settings.desktop.saveFiles ? hermesFiles(session) : [];
			if (fs && shown.length) {
				const adapter = app.vault.adapter;
				const saved = await saveSessionFiles({ app, fs, vaultBase: adapter instanceof FileSystemAdapter ? adapter.getBasePath() : undefined, rules: plugin.settings.fileRules }, { files: shown }, folder, (entry.md.split('/').pop() ?? '').replace(/\.md$/, ''), entry.files);
				entry.files = { ...entry.files, ...saved.files };
				result.filesSaved += saved.saved;
				result.filesRuledOut = (result.filesRuledOut ?? 0) + saved.ruledOut;
				noteRuled(entry, saved.ruledOut, rules);
			} else if (fs && plugin.settings.desktop.saveFiles) noteRuled(entry, 0, rules);
			const files = new Map(Object.entries(entry.files ?? {}).filter(([, p]) => exists(p)));
			const md = withVersionInfo(renderHermesTranscript(session, dbPath, entry.json && exists(entry.json) ? rawLink(folder, entry.json) : undefined, files), entry.versions, folder);
			const w = await redrawWith(app, entry, md, plugin.settings.editedNotes);
			recordEdit(result.edits, w, entry.md);
			if (w.changed && redraw) (result.redrawnAll ??= []).push((entry.md.split('/').pop() ?? '').replace(/\.md$/, ''));
		}
		if (redraw) entry.redrawn = plugin.settings.redrawAll;
	}
	if (redraws.length) await plugin.saveSettings();
	const todo: Todo[] = [];
	for (const c of candidates) {
		const session = buildSession(c.row, messages.get(c.row.id) ?? [], profile.label);
		if (!session) {
			ignored[c.row.id] = revisionOf(c.row);
			result.empty++;
			continue;
		}
		delete ignored[c.row.id];
		todo.push({ ...c, session });
	}
	// Newest first, like the other syncs: a limited run saves what you worked on last.
	todo.sort((a, b) => b.session.updated.localeCompare(a.session.updated));
	const now_ = todo.slice(0, Math.max(0, budget));
	result.leftForLater += todo.length - now_.length;

	for (const [i, { row, session, isUpdate, restoreTo }] of now_.entries()) {
		progress(`Hermes ${profile.label}: ${i + 1} of ${now_.length}: ${session.title}`, i, now_.length);
		const before = isUpdate || restoreTo ? profile.index[row.id] : undefined;
		if (restoreTo && before) {
			const noteFolder = dirOf(restoreTo);
			const md = asNote(withVersionInfo(renderHermesTranscript(session, dbPath, before.json && exists(before.json) ? rawLink(noteFolder, before.json) : undefined, new Map(Object.entries(before.files ?? {}).filter(([, p]) => exists(p)))), before.versions, noteFolder));
			await ensureFolder(app, noteFolder);
			await createNew(app, restoreTo, md);
			before.noteHash = noteHash(md);
			result.restored.push(stemOf(restoreTo));
			continue;
		}
		// A session that goes on keeps its one note, where it is now; only a new one is given a place.
		const noteFolder = before ? dirOf(before.md) : folder;
		const root = masterRaw(plugin.settings);
		const rawFolder = root !== undefined ? mirrorRaw(noteFolder, root) : noteFolder;
		await ensureFolder(app, noteFolder);
		const stem = before ? stemOf(before.md) : freeStem(app, folder, baseName(session.created, session.title), session.id, rawFolder);
		const path = before?.md ?? `${folder}/${stem}.md`;
		const jsonPath = before?.json ?? `${rawFolder}/${stem}.json`;
		// The raw file: the session's rows as state.db has them.
		const raw = JSON.stringify({ format: 'hermes-session', profile: profile.label, session: row, messages: messages.get(row.id) ?? [] }, null, '\t');
		// A session saved before it had a raw file: its old note text is the earlier version.
		const kept = !before ? null : before.json ? await keepVersion(app, [before.json], before.updated, raw) : await keepNoteAsVersion(app, before.md, jsonPath, before.updated);
		const versions = addVersion(before, kept);
		await writeRaw(app, jsonPath, raw);
		// Files its answers show, from this computer (never from a Private folder).
		const adapter = app.vault.adapter;
		const shown = fs && plugin.settings.desktop.saveFiles ? hermesFiles(session) : [];
		const saved = fs && shown.length ? await saveSessionFiles({ app, fs, vaultBase: adapter instanceof FileSystemAdapter ? adapter.getBasePath() : undefined, rules: plugin.settings.fileRules }, { files: shown }, noteFolder, stem, before?.files) : { files: {}, saved: 0, ruledOut: 0 };
		result.filesSaved += saved.saved;
		result.filesRuledOut = (result.filesRuledOut ?? 0) + saved.ruledOut;
		const note = await writeNote(app, path, withVersionInfo(renderHermesTranscript(session, dbPath, rawLink(noteFolder, jsonPath), new Map(Object.entries(saved.files))), versions, noteFolder), { policy: plugin.settings.editedNotes, lastHash: before?.noteHash, lastSynced: before?.synced });
		recordEdit(result.edits, note, path);
		const wasRuled = before?.ruledUnder;
		profile.index[row.id] = { rev: revisionOf(row), updated: session.updated, md: path, json: jsonPath, synced: new Date().toISOString(), versions, noteHash: note.hash, title: session.title.trim() || undefined, ...(Object.keys(saved.files).length ? { files: saved.files } : {}), ...(plugin.settings.redrawAll ? { redrawn: plugin.settings.redrawAll } : {}), ...(wasRuled ? { ruledUnder: wasRuled } : {}) };
		// Files judged now: remember the rules only while they left something out (file-rules.ts).
		if (fs && plugin.settings.desktop.saveFiles) noteRuled(profile.index[row.id]!, saved.ruledOut, rules);
		await plugin.saveSettings();
		result.written.push(stem);
		if (isUpdate) result.changedCount++;
		else result.newCount++;
	}
	return budget - now_.length;
}

async function writeLog(plugin: AIChatBridge, r: HermesSyncResult): Promise<void> {
	// A skipped profile alone is not worth a log line on every auto-sync; the Hermes tab lists it.
	if (!r.written.length && !r.restored.length && !r.relinked && !r.adopted && !r.renamed?.length && !r.renameFailed?.length && !r.redrawnAll?.length && !r.filesSaved && !r.filesRuledOut && !r.stopped) return;
	const now = new Date();
	const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
	const parts = [`**Hermes:** ${r.newCount} new`, `${r.changedCount} changed`, `${r.unchanged} unchanged`];
	if (r.active) parts.push(`${r.active} still active (next run)`);
	if (r.leftForLater) parts.push(`${r.leftForLater} left for next run`);
	if (r.filesSaved) parts.push(`${r.filesSaved} file${r.filesSaved === 1 ? '' : 's'} saved`);
	if (r.redrawnAll?.length) parts.push(redrawnLog(r.redrawnAll));
	if (r.filesRuledOut) parts.push(`${r.filesRuledOut} file${r.filesRuledOut === 1 ? '' : 's'} left out by your file rules`);
	if (r.restored.length) parts.push(`${r.restored.length} restored after deletion: ${r.restored.map((w) => `[[${w}]]`).join(', ')}`);
	parts.push(...renamedLog(r));
	if (r.relinked) parts.push(`${r.relinked} found in a new place (renamed or moved elsewhere)`);
	if (r.adopted) parts.push(adoptedPart(r.adopted));
	parts.push(...editsLog(r.edits));
	let line = `- [[${dailyNoteName(now)}]] ${time} – ${parts.join(', ')}`;
	if (r.written.length) {
		const shown = r.written.slice(0, 20).map((w) => `[[${w}]]`).join(', ');
		line += `: ${shown}${r.written.length > 20 ? ` +${r.written.length - 20} more` : ''}`;
	}
	if (r.backend) line += ` (via ${r.backend})`;
	if (r.missing.length) line += ` – skipped, not found: ${r.missing.join(', ')}`;
	if (r.stopped) line += ` – **stopped:** ${r.stopped}`;
	try {
		await appendLog(plugin.app, plugin.settings.logPath, line, now);
	} catch (e) {
		console.error('AI ChatBridge: could not write log', e instanceof Error ? e.message : e);
	}
}
