// Claude Code cloud sessions (claude.ai/code) -> the account's Code Cloud folder.
// Runs as part of the claude.ai sync, with the same login, delay and per-run limit.
// Like everywhere else, a session has one note: when it goes on, the note is rewritten and the
// version before stays in the raw folder (see versions.ts).

import { redrawDue, redrawWith } from '../restore';
import { noteRuled, ruledAgain } from '../file-rules';
import { asNote } from '../prompt-box';
import { TFile, type App } from 'obsidian';
import { type ClaudeApi, StopError } from '../api';
import { relinkMissing, webEntries } from '../reindex';
import { adoptSaved, heldBy } from '../adopt';
import { baseName, tagAccount } from '../naming';
import type { ProgressFn } from '../progress';
import { masterRaw, mirrorRaw, rawBase, rawLink } from '../raw-folders';
import { cleanFolder, type ClaudeAccount, type CloudIndexEntry, type Settings } from '../settings';
import { createNew, ensureFolder, findFile, freeStem } from '../vaultio';
import { addVersion, keepVersion, noEdits, noteHash, recordEdit, withVersionInfo, writeNote, writeRaw, type EditedReport } from '../versions';
import { renderDesktopTranscript } from '../desktop/render';
import type { DesktopFs } from '../desktop/scan';
import { saveSessionFiles } from '../desktop/session-save';
import type { DesktopSession } from '../desktop/types';
import {
	checkChannelList, checkCloudEvents, checkCloudList, checkCloudSession, cloudFolderName, cloudRaw, cloudUrl, isCloudSession, isRunning, parseCloudRaw,
	parseCloudSession, threadSessionIds, versionOf, type CloudEvent, type CloudSession,
} from './claude-cloud';
import { followTitle, followTitles, noteRename } from '../title-follow';

const MAX_LIST_PAGES = 50;
const MAX_EVENT_PAGES = 200;
const NO_FOLDER = 'Other';
const dirOf = (p: string) => p.split('/').slice(0, -1).join('/');
const stemOf = (p: string) => (p.split('/').pop() ?? '').replace(/\.md$/, '');
export const CLOUD_APP_LABEL = 'Claude Code (cloud)';

export interface CloudSyncResult {
	/** Notes renamed because the chat was renamed at the provider (title-follow.ts). */
	renamed?: string[];
	renameFailed?: string[];
	listed: number;
	unchanged: number;
	/** Still working on claude.ai: saved once they are done. */
	running: number;
	newCount: number;
	changedCount: number;
	leftForLater: number;
	written: string[];
	restored: string[];
	/** Saved sessions found by ID in a new place (renamed or moved elsewhere) and relinked. */
	relinked: number;
	/** Sessions the history did not know whose notes were in the vault already: taken over (adopt.ts). */
	adopted?: number;
	filesSaved: number;
	/** Files your file rules left out (file-rules.ts). */
	filesRuledOut?: number;
	/** Notes "Redraw all notes" changed (restore.ts). */
	redrawnAll?: string[];
	edits: EditedReport;
}

export const emptyCloudResult = (): CloudSyncResult => ({ listed: 0, unchanged: 0, running: 0, newCount: 0, changedCount: 0, leftForLater: 0, written: [], restored: [], relinked: 0, filesSaved: 0, edits: noEdits() });

export interface CloudSyncContext {
	app: App;
	settings: Settings;
	account: ClaudeAccount;
	api: ClaudeApi;
	delayMs: number;
	progress: ProgressFn;
	save: () => Promise<void>;
	sleep: (ms: number) => Promise<unknown>;
}

/** Cloud files have no path on this computer, so nothing is ever read from disk. */
export const NO_DISK: DesktopFs = {
	home: '',
	env: () => undefined,
	readDir: () => Promise.resolve([]),
	stat: () => Promise.resolve(null),
	readText: () => Promise.resolve(null),
	readBytes: () => Promise.resolve(null),
};

async function listSessions(c: CloudSyncContext): Promise<CloudSession[]> {
	const out: CloudSession[] = [];
	let cursor: string | undefined;
	for (let page = 0; ; page++) {
		if (page >= MAX_LIST_PAGES) throw new StopError('Claude Code session list did not end after 50 pages – stopped.');
		if (page > 0) await c.sleep(c.delayMs);
		const { json } = await c.api.get(c.api.codeSessionsPath(cursor));
		const p = checkCloudList(json);
		out.push(...p.sessions);
		c.progress(`reading Claude Code cloud sessions… ${out.length}`);
		if (!p.cursor || p.sessions.length === 0 || p.cursor === cursor) break;
		cursor = p.cursor;
	}
	const seen = new Set<string>();
	const listed = out.filter((s) => !seen.has(s.id) && seen.add(s.id));
	// A project's sessions are not in the list: read through the project, they take its place.
	const inProjects = await listProjectSessions(c);
	const byId = new Map(inProjects.map((s) => [s.id, s]));
	return [...listed.map((s) => byId.get(s.id) ?? s), ...inProjects.filter((s) => !seen.has(s.id))];
}

/**
 * Claude Code projects (claude.ai/code/project/…): each project's own conversation and its
 * threads, read one by one. An account without projects (any answer but 200) has none.
 */
async function listProjectSessions(c: CloudSyncContext): Promise<CloudSession[]> {
	await c.sleep(c.delayMs);
	const json = await c.api.getOptional(c.api.codeChannelsPath());
	if (json === null) return [];
	const out: CloudSession[] = [];
	const seen = new Set<string>();
	for (const channel of checkChannelList(json)) {
		const project = { id: channel.id, name: channel.name };
		await c.sleep(c.delayMs);
		const roots = await c.api.getOptional(c.api.codeThreadRootsPath(channel.id));
		const ids = [channel.mainSession, ...(roots === null ? [] : threadSessionIds(roots))].filter((id): id is string => !!id && !seen.has(id));
		for (const id of ids) {
			seen.add(id);
			c.progress(`reading Claude Code project "${channel.name}"… ${out.length + 1}`);
			await c.sleep(c.delayMs);
			const detail = await c.api.getOptional(c.api.codeSessionPath(id));
			if (detail === null) continue; // not readable now: a listed one is still saved, without its project
			const session = checkCloudSession(detail, project);
			// The project's own conversation is named after the project ("Project coordinator (…)" on claude.ai).
			out.push(id === channel.mainSession ? { ...session, title: channel.name } : session);
		}
	}
	return out;
}

async function fetchEvents(c: CloudSyncContext, id: string): Promise<CloudEvent[]> {
	const out: CloudEvent[] = [];
	let cursor: string | undefined;
	for (let page = 0; ; page++) {
		if (page >= MAX_EVENT_PAGES) throw new StopError('A Claude Code session had more than 200 pages of events – stopped.');
		await c.sleep(c.delayMs);
		const { json } = await c.api.get(c.api.codeEventsPath(id, cursor));
		const p = checkCloudEvents(json);
		out.push(...p.events);
		if (!p.cursor || p.events.length === 0 || p.cursor === cursor) break;
		cursor = p.cursor;
	}
	return out;
}

/** Transcript and raw folders for a session, as the settings say today. */
export function cloudFolders(settings: Settings, account: ClaudeAccount, session: CloudSession, parsed: DesktopSession): { md: string; raw: string } {
	const w = account.web;
	const base = cleanFolder(w.codeFolder);
	if (!base) throw new StopError('The Code Cloud folder setting is empty or invalid.');
	const sub = w.projectSubfolders ? cloudFolderName(session, parsed.cwd, NO_FOLDER) : '';
	const join = (b: string) => (sub ? `${b}/${sub}` : b);
	const md = join(base);
	const root = masterRaw(settings);
	if (root !== undefined) return { md, raw: mirrorRaw(md, root) };
	const rb = rawBase(w.codeRawFolder);
	return { md, raw: rb ? join(rb) : md };
}

function transcript(account: ClaudeAccount, session: CloudSession, parsed: DesktopSession, mdFolder: string, jsonPath: string, files: Record<string, string>): string {
	return tagAccount(renderDesktopTranscript(parsed, {
		source: cloudUrl(session.id, session.project),
		rawFileName: rawLink(mdFolder, jsonPath),
		files: new Map(Object.entries(files)),
		appLabel: CLOUD_APP_LABEL,
		extra: [...(session.project ? [['project', session.project.name] as [string, string]] : []), ...(session.repo ? [['repo', session.repo] as [string, string]] : [])],
	}), account.label);
}

/**
 * Files Claude sent you, which the session itself does not hold: fetched by their ID. A refused one is left out and named in the note.
 * With `kept` (the session's saved files), a file whose saved copy is still in the vault is not fetched again.
 */
async function fetchSentFiles(c: CloudSyncContext, parsed: DesktopSession, kept?: Record<string, string>): Promise<void> {
	for (const f of parsed.files ?? []) {
		if (!f.fileUuid || f.base64 !== undefined || f.text !== undefined) continue;
		const copy = kept?.[f.key];
		if (copy && findFile(c.app, copy) instanceof TFile) continue;
		await c.sleep(c.delayMs);
		const r = await c.api.getSentFile(f.fileUuid);
		if (r.status === 200 && r.bytes) f.bytes = r.bytes;
	}
}

/**
 * Saves new and changed cloud sessions, and writes again what was deleted from the vault.
 * `r` is filled as it goes, so a stop keeps what was done.
 */
export async function syncClaudeCloud(c: CloudSyncContext, r: CloudSyncResult): Promise<void> {
	const { app, account } = c;
	const w = account.web;
	const index = (w.cloudIndex ??= {});
	const exists = (p: string) => !!p && findFile(app, p) instanceof TFile;
	const saveFiles = c.settings.desktop.saveFiles;

	const sessions = (await listSessions(c)).filter(isCloudSession);
	r.listed = sessions.length;

	// Sessions the history does not know but the vault holds: taken over by session ID (adopt.ts).
	// The saved raw file says which version it is, so an unchanged session is not fetched again.
	r.adopted = (await adoptSaved<CloudIndexEntry>(app, 'Claude Code cloud sessions', index, sessions.map((x) => x.id), async (found) => {
		if (!found.raw) return null;
		let version = '';
		try {
			version = versionOf(parseCloudRaw(await app.vault.adapter.read(found.raw)).session);
		} catch {
			// An unreadable raw file: the session is fetched again and written into its own note.
		}
		return { updated: version, md: found.md, json: found.raw, synced: version, ...(found.versions ? { versions: found.versions } : {}) };
	}, c.settings.redrawAll, heldBy(c.settings.claude.filter((a) => a !== account).flatMap((a) => [a.web.index, a.web.cloudIndex])))).length;
	if (r.adopted) await c.save();

	// Before anything is written: missing sessions are looked for by ID and relinked; many still
	// missing means a wrong sync history or a vault still syncing, not deletions.
	r.relinked = await relinkMissing(app, 'Claude Code cloud sessions', webEntries(index), true);

	// Renamed on claude.ai since: the note and its files take the new name (title-follow.ts).
	const titles = await followTitles(app, c.settings, sessions.map((x) => ({ id: x.id, title: x.title })), (id) => index[id], r);
	if (titles.changed) await c.save();

	const todoAll: { session: CloudSession; entry?: CloudIndexEntry }[] = [];
	for (const session of sessions) {
		const entry = index[session.id];
		if (isRunning(session)) {
			if (!entry || entry.updated !== versionOf(session)) r.running++;
			continue;
		}
		if (entry && entry.updated === versionOf(session)) continue;
		todoAll.push({ session, entry });
	}
	// Oldest first, so a per-run limit works through them in order.
	todoAll.sort((a, b) => versionOf(a.session).localeCompare(versionOf(b.session)));
	r.unchanged = sessions.length - todoAll.length - r.running;
	const max = c.settings.maxChatsPerRun;
	const todo = max > 0 ? todoAll.slice(0, max) : todoAll;
	r.leftForLater = todoAll.length - todo.length;
	const done = new Set<string>();

	for (const [i, { session, entry }] of todo.entries()) {
		c.progress(`${i + 1} of ${todo.length} Claude Code cloud sessions: ${session.title ?? session.id}`, i, todo.length);
		const events = await fetchEvents(c, session.id);
		const parsed = parseCloudSession(session, events, c.settings.desktop.toolPictures);
		done.add(session.id);
		if (!parsed) {
			// No message from you yet: remember the version so it is not fetched again until it changes.
			index[session.id] = { ...(entry ?? { md: '', json: '' }), updated: versionOf(session), synced: new Date().toISOString() };
			await c.save();
			continue;
		}
		// A session that goes on keeps its one note, where it is now; only a new one is given a place.
		const before = entry?.md ? entry : undefined;
		if (before) {
			const moved = await followTitle(app, c.settings, before, parsed.title, session.id);
			noteRename(r, moved);
		}
		const isUpdate = !!before;
		const today = cloudFolders(c.settings, account, session, parsed);
		const folder = before ? dirOf(before.md) : today.md;
		const stem = before ? stemOf(before.md) : freeStem(app, folder, baseName(parsed.created, parsed.title), session.id.replace(/^cse_/, ''), today.raw);
		const mdPath = before?.md ?? `${folder}/${stem}.md`;
		const jsonPath = before?.json || `${today.raw}/${stem}.json`;
		await ensureFolder(app, folder);

		const raw = cloudRaw(session, events);
		const versions = addVersion(before, before ? await keepVersion(app, [jsonPath], before.updated, raw) : null);
		await writeRaw(app, jsonPath, raw);
		if (saveFiles) await fetchSentFiles(c, parsed);
		const files = saveFiles ? await saveSessionFiles({ app, fs: NO_DISK, rules: c.settings.fileRules }, parsed, folder, stem, before?.files) : { files: {}, saved: 0, ruledOut: 0 };
		r.filesSaved += files.saved;
		r.filesRuledOut = (r.filesRuledOut ?? 0) + files.ruledOut;
		const note = await writeNote(app, mdPath, withVersionInfo(transcript(account, session, parsed, folder, jsonPath, files.files), versions, folder), { policy: c.settings.editedNotes, lastHash: before?.noteHash, lastSynced: before?.synced });
		recordEdit(r.edits, note, mdPath);

		const saved: CloudIndexEntry = { updated: versionOf(session), md: mdPath, json: jsonPath, synced: new Date().toISOString(), files: files.files, versions, noteHash: note.hash, title: parsed.title.trim() || undefined, ...(c.settings.redrawAll ? { redrawn: c.settings.redrawAll } : {}) };
		noteRuled(saved, files.ruledOut, c.settings.fileRules);
		index[session.id] = saved;
		await c.save();
		r.written.push(stem);
		if (isUpdate) r.changedCount++;
		else r.newCount++;
	}

	// Restore: saved sessions whose .md or .json was deleted from the vault.
	for (const session of sessions) {
		const entry = index[session.id];
		if (!entry?.md || done.has(session.id)) continue;
		const mdOk = exists(entry.md);
		const jsonOk = exists(entry.json);
		if (mdOk && jsonOk) continue;
		let saved: { session: CloudSession; events: CloudEvent[] };
		if (jsonOk) {
			try {
				saved = parseCloudRaw(await app.vault.adapter.read(entry.json));
			} catch {
				continue; // unreadable saved file: leave it alone
			}
		} else {
			// The .json is gone: fetch the session again (its current version).
			saved = { session, events: await fetchEvents(c, session.id) };
		}
		const parsed = parseCloudSession(saved.session, saved.events, c.settings.desktop.toolPictures);
		if (!parsed) continue;
		const jsonPath = entry.json && dirOf(entry.json) ? entry.json : `${cloudFolders(c.settings, account, session, parsed).raw}/${(entry.md.split('/').pop() ?? 'session').replace(/\.md$/, '')}.json`;
		await ensureFolder(app, dirOf(jsonPath));
		await ensureFolder(app, dirOf(entry.md));
		if (!jsonOk) await createNew(app, jsonPath, cloudRaw(saved.session, saved.events));
		let hash = entry.noteHash;
		if (!mdOk) {
			const md = asNote(withVersionInfo(transcript(account, saved.session, parsed, dirOf(entry.md), jsonPath, entry.files ?? {}), entry.versions, dirOf(entry.md)));
			await createNew(app, entry.md, md);
			hash = noteHash(md);
		}
		index[session.id] = { ...entry, json: jsonPath, noteHash: hash };
		await c.save();
		r.restored.push((entry.md.split('/').pop() ?? '').replace(/\.md$/, ''));
	}

	// "Redraw all notes" (issue #119): every saved session's note drawn again from its saved .json, its
	// files copied first (a saved file you deleted comes back). And a session whose files your file
	// rules left out under other rules than today's: its files judged again now, though it did not
	// change, and its note drawn again when one is saved (the same for every provider, file-rules.ts).
	// Both read the saved .json; only a sent file with no copy in the vault is fetched again.
	const request = c.settings.redrawAll;
	const rules = c.settings.fileRules;
	for (const session of sessions) {
		const entry = index[session.id];
		if (!entry?.md || done.has(session.id)) continue;
		const redraw = redrawDue(entry, request);
		const rejudge = saveFiles && ruledAgain(entry, rules);
		if (!redraw && !rejudge) continue;
		const raw = entry.json ? findFile(app, entry.json) : null;
		let saved: { session: CloudSession; parsed: DesktopSession } | null = null;
		if (raw instanceof TFile) {
			try {
				const kept = parseCloudRaw(await app.vault.read(raw));
				const parsed = parseCloudSession(kept.session, kept.events, c.settings.desktop.toolPictures);
				if (parsed) saved = { session: kept.session, parsed };
			} catch {
				// unreadable saved file: nothing drawn
			}
		}
		const folder = dirOf(entry.md);
		let filesAdded = false;
		if (saved && saveFiles) {
			await fetchSentFiles(c, saved.parsed, entry.files);
			const got = await saveSessionFiles({ app, fs: NO_DISK, rules }, saved.parsed, folder, stemOf(entry.md), entry.files);
			entry.files = { ...entry.files, ...got.files };
			r.filesSaved += got.saved;
			r.filesRuledOut = (r.filesRuledOut ?? 0) + got.ruledOut;
			noteRuled(entry, got.ruledOut, rules);
			filesAdded = got.saved > 0;
		}
		if (saved && exists(entry.md) && (redraw || filesAdded)) {
			const md = withVersionInfo(transcript(account, saved.session, saved.parsed, folder, entry.json, entry.files ?? {}), entry.versions, folder);
			const w = await redrawWith(app, entry, md, c.settings.editedNotes);
			recordEdit(r.edits, w, entry.md);
			if (redraw && w.changed) (r.redrawnAll ??= []).push(stemOf(entry.md));
		}
		if (redraw) entry.redrawn = request;
		await c.save();
	}
}
