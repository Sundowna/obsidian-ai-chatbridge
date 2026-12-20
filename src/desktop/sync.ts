// One desktop sync run: find session files -> skip unchanged and still-active ones ->
// write a transcript (and optionally a raw copy) for each new or changed session -> log.
// Like the other providers, a session has one note: when it goes on, the note is rewritten and
// a raw copy that no longer contains the earlier one is kept as a version (see versions.ts).

import { localFolder } from '../computer';
import { redrawDue, redrawnLog, redrawWith } from '../restore';
import { asNote } from '../prompt-box';
import { localEntries, relinkMissing } from '../reindex';
import { adoptedNotice, adoptedPart, savedFinder } from '../adopt';
import { FileSystemAdapter, TFile } from 'obsidian';
import type AIChatBridge from '../main';
import { appendLog } from '../log';
import { baseName, dailyNoteName, safeTitle, tagAccount } from '../naming';
import type { ProgressFn } from '../progress';
import { cleanFolder } from '../settings';
import { createNew, ensureFolder, findFile } from '../vaultio';
import { dirOf, masterRaw, mirrorRaw, rawBase, rawLink } from '../raw-folders';
import { addVersion, editsLog, keepVersion, noEdits, noteHash, recordEdit, withVersionInfo, writeNote, writeRaw, type EditedReport } from '../versions';
import { parseClaudeSession } from './claude-code';
import { saveSessionFiles, type FileSaveContext } from './session-save';
import { noteRuled, ruledAgain } from '../file-rules';
import { codexTitles, parseCodexSession } from './codex';
import { findLatestJson } from './leveldb';
import { renderDesktopTranscript, sessionFolderName } from './render';
import { claudeDesktopMetaFiles, claudeLocalStorageFiles, codexHomes, listSessionFiles, nodeDesktopFs, sameOrUnder, sessionStem, typedFolder, type DesktopFs, type SourceFile } from './scan';
import { claudeGroups, claudePlacement, codexProjectFor, parseClaudeMeta, parseCodexState, type ClaudeDesktopMeta, type CodexProjects } from './sections';
import { APP_LABEL, type DesktopApp, type DesktopIndexEntry, type DesktopSession } from './types';
import type { DesktopAccount } from '../accounts';
import type { Provider } from '../login';
import type { ChatgptAccount, ClaudeAccount, Settings } from '../settings';
import { followTitle, noteRename, renamedLog } from '../title-follow';

export interface DesktopSyncResult {
	/** Notes renamed because the chat was renamed at the provider (title-follow.ts). */
	renamed?: string[];
	renameFailed?: string[];
	listed: number;
	unchanged: number;
	newCount: number;
	changedCount: number;
	leftForLater: number;
	/** Files still being written (changed within the quiet period). */
	active: number;
	/** Files with no message from you (empty or helper-only sessions). */
	empty: number;
	/**
	 * New or changed sessions left for another account in a one-account run (its Sync button),
	 * by that account's label. Without this the run says "0 new" while sessions are waiting.
	 */
	elsewhere: Record<string, number>;
	written: string[];
	restored: string[];
	/** Saved sessions found by ID in a new place (renamed or moved elsewhere) and relinked. */
	relinked: number;
	/** Sessions the history did not know whose notes were in the vault already: taken over (adopt.ts). */
	adopted?: number;
	/** Pasted images and files Claude made, copied into the vault. */
	filesSaved: number;
	/** Files your file rules left out (file-rules.ts). */
	filesRuledOut?: number;
	/** Notes "Redraw all notes" changed (restore.ts). */
	redrawnAll?: string[];
	/** Sessions synced before files were saved, whose files were added now. */
	filesBackfilled: number;
	/** Notes you had edited whose session went on. */
	edits: EditedReport;
	stopped?: string;
}

const APPS: DesktopApp[] = ['claude', 'codex'];
/** Folder for sessions without a recorded working folder. */
const NO_FOLDER = 'Other';
/** Codex threads outside a project, like the app's "Recents". */
const RECENT = 'Recent';

interface ClaudeApp {
	metas: Map<string, ClaudeDesktopMeta>;
	byCli: Map<string, ClaudeDesktopMeta>;
	/** Session ID -> the claude.ai organization whose folder its Code-tab file sits in. */
	orgByCli: Map<string, string>;
	groups: Map<string, string>;
}

const PROVIDER: Record<DesktopApp, Exclude<Provider, 'lumo' | 'gemini'>> = { claude: 'claude', codex: 'chatgpt' };
const accountsFor = (s: Settings, app: DesktopApp): DesktopAccount[] => s[PROVIDER[app]];
const ownerIdOf = (app: DesktopApp, a: DesktopAccount): string | undefined =>
	app === 'claude' ? (a as ClaudeAccount).web.orgId : (a as ChatgptAccount).web.workspaceId;

export function anyDesktopEnabled(plugin: AIChatBridge): boolean {
	const s = plugin.settings;
	return [...s.claude, ...s.chatgpt].some((a) => a.desktop.enabled);
}

/**
 * Which account a session belongs to: the account whose own folder holds it, else the one
 * whose login made it, else the first account. Each session has exactly one owner, so two
 * accounts can read the same app folder without saving anything twice.
 *
 * Null = wait: the session is clearly not the first account's, and an added account has not
 * logged in yet. Saving it now would file it under the wrong account for good.
 */
export function desktopOwner(accounts: DesktopAccount[], app: DesktopApp, path: string, ownerId: string | undefined, home = ''): DesktopAccount | null {
	const byFolder = accounts.find((a) => a.desktop.extraFolders.some((f) => sameOrUnder(path, home ? typedFolder({ home }, f) : f)));
	if (byFolder) return byFolder;
	const byLogin = ownerId ? accounts.find((a) => ownerIdOf(app, a) === ownerId) : undefined;
	if (byLogin) return byLogin;
	const [first, ...rest] = accounts as [DesktopAccount, ...DesktopAccount[]];
	const unidentified = rest.some((a) => !ownerIdOf(app, a) && !a.desktop.extraFolders.length);
	return ownerId && ownerIdOf(app, first) && unidentified ? null : first;
}

/** "3 new sessions belong to B - Yearly" for a one-account run; empty when none are waiting. */
export function elsewhereText(elsewhere: Record<string, number>): string {
	const entries = Object.entries(elsewhere).filter(([, n]) => n > 0);
	if (!entries.length) return '';
	const total = entries.reduce((sum, [, n]) => sum + n, 0);
	const what = `${total} new or changed session${total === 1 ? '' : 's'} belong${total === 1 ? 's' : ''}`;
	if (entries.length === 1) return `${what} to ${entries[0]![0]}: sync that account or use Sync all.`;
	return `${what} to other accounts (${entries.map(([label, n]) => `${n} ${label}`).join(', ')}): sync those accounts or use Sync all.`;
}

/** Limits a run to one account (its Sync button in the settings). */
export interface DesktopOnly {
	provider: Provider;
	/** One account; left out, every account of the provider (its toolbar button: Claude Code with claude.ai). */
	id?: string;
}

interface Todo {
	file: SourceFile;
	session: DesktopSession;
	text: string;
	isUpdate: boolean;
	owner: DesktopAccount;
}

export async function runDesktopSync(
	plugin: AIChatBridge,
	progress: ProgressFn = () => undefined,
	fs: DesktopFs | null = nodeDesktopFs(),
	now = Date.now(),
	only?: DesktopOnly,
): Promise<DesktopSyncResult> {
	const app = plugin.app;
	const s = plugin.settings;
	const d = s.desktop;
	const result: DesktopSyncResult = { listed: 0, unchanged: 0, newCount: 0, changedCount: 0, leftForLater: 0, active: 0, empty: 0, elsewhere: {}, written: [], restored: [], relinked: 0, filesSaved: 0, filesBackfilled: 0, edits: noEdits() };
	const exists = (p: string | undefined): boolean => !!p && findFile(app, p) instanceof TFile;
	const quietMs = Math.max(0, d.quietMinutes) * 60_000;
	const adapter = app.vault.adapter;
	const fileCtx: FileSaveContext | null = fs ? { app, fs, vaultBase: adapter instanceof FileSystemAdapter ? adapter.getBasePath() : undefined, rules: s.fileRules } : null;
	/** Sessions synced before their files were saved (or since changed), whose files are due. */
	const filesDue = (e: DesktopIndexEntry | undefined): boolean => d.saveFiles && !!e && e.filesChecked !== e.updated;
	/** Files the rules left out under other rules than today's: judged again now, though the session did not change. */
	const rulesDue = (e: DesktopIndexEntry | undefined): boolean => d.saveFiles && !!fileCtx && ruledAgain(e, s.fileRules);
	/** Saved files of an entry that are still in the vault. */
	const savedFiles = (e: DesktopIndexEntry | undefined) => new Map(Object.entries(e?.files ?? {}).filter(([, p]) => exists(p)));

	const stemOf = (p: string) => (p.split('/').pop() ?? '').replace(/\.md$/, '');
	const pathTaken = (p: string) => findFile(app, p) !== null;
	/** A stem free for both the .md and the raw .jsonl. */
	const freeStem = (folder: string, stem: string, id: string, rawFolder = folder): string => {
		const free = (x: string) => !pathTaken(`${folder}/${x}.md`) && !pathTaken(`${rawFolder}/${x}.jsonl`);
		if (free(stem)) return stem;
		const withId = `${stem} (${id.slice(0, 8)})`;
		if (free(withId)) return withId;
		for (let i = 2; i < 1000; i++) if (free(`${withId} ${i}`)) return `${withId} ${i}`;
		throw new Error(`No free file name for ${stem}`);
	};

	try {
		if (!fs) throw new Error('Desktop app chats can only be read on a computer.');
		// Missing transcripts are looked for by session ID and relinked first; many still missing
		// means a wrong sync history or a vault still syncing, not deletions: restore nothing.
		for (const which of APPS) {
			const saved = accountsFor(s, which).filter((a) => a.desktop.enabled).flatMap((a) => localEntries(a.desktop.index, (e) => e.raw, (e, p) => (e.raw = p)));
			result.relinked += await relinkMissing(app, `${APP_LABEL[which]} sessions`, saved, false);
		}
		if (result.relinked) await plugin.saveSettings();
		const findSavedNote = savedFinder(app);
		const adoptedBy: Partial<Record<DesktopApp, number>> = {};
		const todo: Todo[] = [];
		let codexTitleMap: Map<string, string> | null = null;
		let codexProjects: CodexProjects | null = null;
		let claude: ClaudeApp | null = null;
		/** The Code tab's titles, groups and nesting, as the Claude desktop app shows them. */
		const loadClaude = async (): Promise<ClaudeApp> => {
			const metas = new Map<string, ClaudeDesktopMeta>();
			const byCli = new Map<string, ClaudeDesktopMeta>();
			const orgByCli = new Map<string, string>();
			for (const p of await claudeDesktopMetaFiles(fs)) {
				const m = parseClaudeMeta((await fs.readText(p)) ?? '');
				if (!m) continue;
				metas.set(m.localId, m);
				// .../claude-code-sessions/<account>/<organization>/local_<id>.json
				const org = p.split('/').slice(-2, -1)[0];
				for (const id of m.cliIds) {
					if (!byCli.has(id)) byCli.set(id, m);
					if (org && !orgByCli.has(id)) orgByCli.set(id, org);
				}
			}
			const conf = s.claude[0]!.desktop;
			let groups = claudeGroups(findLatestJson(await claudeLocalStorageFiles(fs), 'customGroupsByScope'));
			// The app may be mid-write: then use the groups seen last time.
			if (groups.size) conf.groupCache = Object.fromEntries(groups);
			else groups = new Map(Object.entries(conf.groupCache ?? {}));
			return { metas, byCli, orgByCli, groups };
		};
		/** Thread titles and projects from every Codex home in use (each login can have its own). */
		const loadCodex = async (extraFolders: string[]): Promise<{ titles: Map<string, string>; projects: CodexProjects }> => {
			const titles = new Map<string, string>();
			const projects: CodexProjects = { names: new Map(), roots: [], assignments: new Map() };
			for (const home of codexHomes(fs, extraFolders)) {
				for (const [id, name] of codexTitles((await fs.readText(`${home}/session_index.jsonl`)) ?? '')) titles.set(id, name);
				const one = parseCodexState((await fs.readText(`${home}/.codex-global-state.json`)) ?? '');
				for (const [id, name] of one.names) projects.names.set(id, name);
				for (const [id, project] of one.assignments) projects.assignments.set(id, project);
				projects.roots.push(...one.roots);
			}
			projects.roots.sort((a, b) => b[0].length - a[0].length);
			return { titles, projects };
		};
		/** Subfolder inside the app's folder: the sidebar section (and parent session, if nested). */
		const sectionOf = (session: DesktopSession): string => {
			if (session.app === 'codex') return codexProjectFor(codexProjects!, session.id, session.cwd) ?? RECENT;
			const meta = claude!.byCli.get(session.id);
			const place = meta ? claudePlacement(meta.localId, claude!.metas, claude!.groups) : {};
			const section = place.group ? safeTitle(place.group) : sessionFolderName(session.cwd, NO_FOLDER);
			return place.parentTitle ? `${section}/${safeTitle(place.parentTitle)}` : section;
		};

		for (const which of APPS) {
			const accounts = accountsFor(s, which);
			const wanted = (a: DesktopAccount) => a.desktop.enabled && (!only || (only.provider === PROVIDER[which] && (only.id === undefined || only.id === a.id)));
			if (!accounts.some(wanted)) continue;
			for (const a of accounts.filter(wanted)) {
				if (!cleanFolder(a.desktop.folder)) throw new Error(`The ${APP_LABEL[which]} folder setting of "${a.label}" is empty or invalid.`);
			}
			progress(`${APP_LABEL[which]}: looking for sessions…`);
			const extraFolders = accounts.filter((a) => a.desktop.enabled).flatMap((a) => a.desktop.extraFolders);
			const files = await listSessionFiles(fs, which, extraFolders);
			result.listed += files.length;
			// Skipped files are skipped for every account, so one list is enough.
			const ignored = (accounts[0]!.desktop.ignored ??= {});
			const bySource = new Map<string, DesktopIndexEntry>();
			const idBySource = new Map<string, string>();
			for (const a of accounts) {
				for (const [id, e] of Object.entries(a.desktop.index)) {
					bySource.set(e.source.toLowerCase(), e);
					idBySource.set(e.source.toLowerCase(), id);
				}
			}
			/** The name the app shows for a session (renamed there), when it keeps one apart from the session file. */
			const appTitle = async (id: string): Promise<string | undefined> => {
				try {
					return await readAppTitle(id);
				} catch {
					return undefined; // the app's records cannot be read now: the title is checked next run
				}
			};
			const readAppTitle = async (id: string): Promise<string | undefined> => {
				if (which === 'claude') {
					claude ??= await loadClaude();
					return claude.byCli.get(id)?.title;
				}
				if (!codexTitleMap || !codexProjects) {
					const codex = await loadCodex(extraFolders);
					codexTitleMap = codex.titles;
					codexProjects = codex.projects;
				}
				return codexTitleMap.get(id);
			};
			/** Renamed in the app since: the note and its files take the new name (title-follow.ts). */
			const follow = async (entry: DesktopIndexEntry, title: string | undefined, id: string): Promise<void> => {
				const moved = await followTitle(app, s, entry, title, id);
				noteRename(result, moved);
			};

			for (const file of files) {
				if (now - file.mtime < quietMs) {
					result.active++;
					continue;
				}
				const key = file.path.toLowerCase();
				if (ignored[key] === file.mtime) {
					result.empty++;
					continue;
				}
				const known = bySource.get(key);
				if (known && known.size === file.size && known.mtime === file.mtime && exists(known.md) && !filesDue(known) && !redrawDue(known, s.redrawAll) && !rulesDue(known)) {
					// The session file is the same, but the app may have renamed it in its own records.
					const id = idBySource.get(key);
					if (id) await follow(known, await appTitle(id), id);
					result.unchanged++;
					continue;
				}
				const text = await fs.readText(file.path);
				if (text === null) continue; // vanished or locked: try again next run
				let session: DesktopSession | null;
				if (which === 'claude') {
					claude ??= await loadClaude();
					const titles = new Map([...claude.byCli].flatMap(([id, m]) => (m.title ? [[id, m.title] as [string, string]] : [])));
					session = parseClaudeSession(text, sessionStem(file.path.split('/').pop() ?? ''), titles, d.toolPictures);
					if (session) session.ownerId = claude.orgByCli.get(session.id);
				} else {
					if (!codexTitleMap || !codexProjects) {
						const codex = await loadCodex(extraFolders);
						codexTitleMap = codex.titles;
						codexProjects = codex.projects;
					}
					session = parseCodexSession(text, codexTitleMap, d.toolPictures);
				}
				if (session) session.section = sectionOf(session);
				if (!session || (session.isSubagent && !d.includeSubagents)) {
					ignored[key] = file.mtime;
					result.empty++;
					continue;
				}
				delete ignored[key];

				// A session already saved stays with its account, so nothing is ever saved twice.
				const sessionId = session.id;
				const owner = accounts.find((a) => a.desktop.index[sessionId]) ?? desktopOwner(accounts, which, file.path, session.ownerId, fs.home);
				if (!owner || !wanted(owner)) {
					// Not this run's account. Only new or changed sessions get this far, so these are waiting.
					if (owner?.desktop.enabled) result.elsewhere[owner.label] = (result.elsewhere[owner.label] ?? 0) + 1;
					continue;
				}
				const conf = owner.desktop;
				let entry = conf.index[session.id];
				if (entry?.source && entry.source.toLowerCase() !== key) {
					// One session in two of the app's files (seen 2026-12-17: Codex kept a chat's start and,
					// a minute later, its continuation, both with the same session ID). Only the fuller file
					// is the session; otherwise the note swaps between the two at every sync. The other one
					// is left out until it changes. A saved file that is gone (moved, packed) does not count.
					const other = await fs.readText(entry.source);
					if (other !== null && other.length >= text.length) {
						ignored[key] = file.mtime;
						result.empty++;
						continue;
					}
				}
				if (!entry) {
					// Not in the history, but its note may be in the vault (a backup, a history that did not
					// travel): taken over by session ID, so it is not saved a second time (adopt.ts).
					const found = await findSavedNote(session.id);
					if (found) {
						const noted = found.props.updated ?? '';
						entry = conf.index[session.id] = { ...(s.redrawAll ? { redrawn: s.redrawAll } : {}), updated: noted, size: file.size, mtime: file.mtime, source: file.path, md: found.md, ...(found.raw ? { raw: found.raw } : {}), synced: noted, ...(found.versions ? { versions: found.versions } : {}) };
						result.adopted = (result.adopted ?? 0) + 1;
						adoptedBy[which] = (adoptedBy[which] ?? 0) + 1;
					}
				}
				if (entry && entry.updated === session.updated) {
					// Same conversation (only moved, or bookkeeping lines added, such as a new title).
					Object.assign(entry, { size: file.size, mtime: file.mtime, source: file.path });
					await follow(entry, session.title, session.id);
					if (exists(entry.md)) {
						result.unchanged++;
						if (filesDue(entry) && fileCtx) {
							// Synced before files were saved: add them next to the transcript, which stays as it is.
							const folder = entry.md.split('/').slice(0, -1).join('/');
							const stem = entry.md.split('/').pop()!.replace(/\.md$/, '');
							const saved = await saveSessionFiles(fileCtx, session, folder, stem, entry.files);
							entry.files = { ...entry.files, ...saved.files };
							entry.filesChecked = entry.updated;
							result.filesSaved += saved.saved;
							result.filesRuledOut = (result.filesRuledOut ?? 0) + saved.ruledOut;
							if (saved.saved) result.filesBackfilled++;
							noteRuled(entry, saved.ruledOut, s.fileRules);
						}
						const redraw = redrawDue(entry, s.redrawAll);
						if (redraw || rulesDue(entry)) {
							// "Redraw all notes" (issue #119): drawn again from the session file, as this version draws it,
							// with the files this version saves from it (tool pictures, drawings): copied, never downloaded.
							// The same when your file rules changed since they left a file out: its files are judged
							// again and the note drawn again with them, as claude.ai, ChatGPT and Lumo do.
							const folder = dirOf(entry.md);
							if (d.saveFiles && fileCtx) {
								const saved = await saveSessionFiles(fileCtx, session, folder, stemOf(entry.md), entry.files);
								entry.files = { ...entry.files, ...saved.files };
								result.filesSaved += saved.saved;
								result.filesRuledOut = (result.filesRuledOut ?? 0) + saved.ruledOut;
								noteRuled(entry, saved.ruledOut, s.fileRules);
							}
							const md = withVersionInfo(tagAccount(renderDesktopTranscript(session, { source: file.path, rawFileName: entry.raw && exists(entry.raw) ? rawLink(folder, entry.raw) : undefined, files: savedFiles(entry) }), owner.label), entry.versions, folder);
							const w = await redrawWith(app, entry, md, s.editedNotes);
							recordEdit(result.edits, w, entry.md);
							if (w.changed && redraw) (result.redrawnAll ??= []).push(stemOf(entry.md));
							if (redraw) entry.redrawn = s.redrawAll;
						}
						continue;
					}
					// Transcript deleted from the vault: write it again under the same name, so links stay valid.
					const folder = entry.md.split('/').slice(0, -1).join('/');
					await ensureFolder(app, folder);
					const md = asNote(withVersionInfo(tagAccount(renderDesktopTranscript(session, { source: file.path, rawFileName: entry.raw && exists(entry.raw) ? rawLink(folder, entry.raw) : undefined, files: savedFiles(entry) }), owner.label), entry.versions, folder));
					await createNew(app, entry.md, md);
					entry.noteHash = noteHash(md);
					result.restored.push(entry.md.split('/').pop()!.replace(/\.md$/, ''));
					continue;
				}
				todo.push({ file, session, text, isUpdate: !!entry, owner });
			}
			// The same session in two files that are both new or changed in this run: only the fuller
			// one is written (as above), so it never gets a second note of its own.
			const fullest = new Map<string, Todo>();
			for (const t of todo) {
				if (t.file.app !== which) continue;
				const had = fullest.get(t.session.id);
				if (!had || t.text.length > had.text.length) fullest.set(t.session.id, t);
			}
			for (let i = todo.length - 1; i >= 0; i--) {
				const t = todo[i]!;
				if (t.file.app !== which || fullest.get(t.session.id) === t) continue;
				ignored[t.file.path.toLowerCase()] = t.file.mtime;
				result.empty++;
				todo.splice(i, 1);
			}
			await plugin.saveSettings();
		}

		if (result.adopted) await plugin.saveSettings();
		for (const which of APPS) adoptedNotice(adoptedBy[which] ?? 0, `${APP_LABEL[which]} sessions`);
		// Newest first, like the web syncs: a limited run saves what you worked on last.
		todo.sort((a, b) => b.session.updated.localeCompare(a.session.updated));
		const limit = s.maxChatsPerRun > 0 ? s.maxChatsPerRun : todo.length;
		result.leftForLater = Math.max(0, todo.length - limit);

		for (const [i, { file, session, text, isUpdate, owner }] of todo.slice(0, limit).entries()) {
			progress(`${i + 1} of ${Math.min(limit, todo.length)} sessions: ${session.title}`, i, Math.min(limit, todo.length));
			const conf = owner.desktop;
			const base = cleanFolder(localFolder(conf.folder))!;
			const sub = d.projectSubfolders && session.section ? session.section : '';
			const folder = sub ? `${base}/${sub}` : base;
			const root = masterRaw(s);
			const rb = d.keepRaw && root === undefined ? rawBase(conf.rawFolder) : null;
			const rawFolder = root !== undefined ? mirrorRaw(folder, root) : rb ? (sub ? `${rb}/${sub}` : rb) : folder;
			await ensureFolder(app, folder);
			if (d.keepRaw) await ensureFolder(app, rawFolder);
			// A session that goes on keeps its one note, where it is now; only a new one is given a place.
			const before = isUpdate ? conf.index[session.id] : undefined;
			if (before) {
				const moved = await followTitle(app, s, before, session.title, session.id);
				noteRename(result, moved);
			}
			const noteFolder = before ? dirOf(before.md) : folder;
			const stem = before ? stemOf(before.md) : freeStem(folder, baseName(session.created, session.title), session.id, rawFolder);
			const mdPath = before?.md ?? `${folder}/${stem}.md`;
			const rawPath = d.keepRaw ? before?.raw ?? `${rawFolder}/${stem}.jsonl` : before?.raw && exists(before.raw) ? before.raw : undefined;
			let versions = before?.versions;
			if (d.keepRaw && rawPath) {
				// A session file only grows, so the copy saved before is normally the start of this one
				// and nothing of it is lost. Only a file that was rewritten is kept as an earlier version.
				const oldFile = before?.raw ? findFile(app, before.raw) : null;
				const old = oldFile instanceof TFile ? await app.vault.read(oldFile) : null;
				if (old !== null && !text.startsWith(old)) versions = addVersion(before, await keepVersion(app, [before!.raw!], before!.updated, text));
				await writeRaw(app, rawPath, text);
			}
			let files: Record<string, string> | undefined;
			let leftOut: number | undefined;
			if (d.saveFiles && fileCtx) {
				const saved = await saveSessionFiles(fileCtx, session, noteFolder, stem, before?.files);
				files = saved.files;
				leftOut = saved.ruledOut;
				result.filesSaved += saved.saved;
				result.filesRuledOut = (result.filesRuledOut ?? 0) + saved.ruledOut;
			}
			const md = tagAccount(renderDesktopTranscript(session, { source: file.path, rawFileName: rawPath ? rawLink(noteFolder, rawPath) : undefined, files: new Map(Object.entries(files ?? {})) }), owner.label);
			const note = await writeNote(app, mdPath, withVersionInfo(md, versions, noteFolder), { policy: s.editedNotes, lastHash: before?.noteHash, lastSynced: before?.synced });
			recordEdit(result.edits, note, mdPath);
			conf.index[session.id] = {
				updated: session.updated, size: file.size, mtime: file.mtime, source: file.path, md: mdPath, raw: rawPath, synced: new Date().toISOString(),
				...(files ? { files: { ...before?.files, ...files }, filesChecked: session.updated } : {}),
				versions, noteHash: note.hash, title: session.title.trim() || undefined, ...(s.redrawAll ? { redrawn: s.redrawAll } : {}),
				...(before?.ruledUnder ? { ruledUnder: before.ruledUnder } : {}),
			};
			// Files judged now: remember the rules only while they left something out (file-rules.ts).
			if (leftOut !== undefined) noteRuled(conf.index[session.id]!, leftOut, s.fileRules);
			await plugin.saveSettings();
			result.written.push(stem);
			if (isUpdate) result.changedCount++;
			else result.newCount++;
		}
	} catch (e) {
		result.stopped = e instanceof Error ? e.message : String(e);
	}

	await writeLog(plugin, result);
	return result;
}

async function writeLog(plugin: AIChatBridge, r: DesktopSyncResult): Promise<void> {
	// Quiet runs (nothing written, nothing wrong) leave no log line.
	if (!r.written.length && !r.restored.length && !r.relinked && !r.adopted && !r.renamed?.length && !r.renameFailed?.length && !r.filesSaved && !r.filesRuledOut && !r.redrawnAll?.length && !r.stopped) return;
	const now = new Date();
	const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
	const parts = [`Desktop apps: ${r.newCount} new`, `${r.changedCount} changed`, `${r.unchanged} unchanged`];
	if (r.active) parts.push(`${r.active} still active (next run)`);
	if (r.leftForLater) parts.push(`${r.leftForLater} left for next run`);
	if (r.redrawnAll?.length) parts.push(redrawnLog(r.redrawnAll));
	if (r.filesRuledOut) parts.push(`${r.filesRuledOut} file${r.filesRuledOut === 1 ? '' : 's'} left out by your file rules`);
	if (r.filesSaved) parts.push(`${r.filesSaved} file${r.filesSaved === 1 ? '' : 's'} saved${r.filesBackfilled ? ` (${r.filesBackfilled} older session${r.filesBackfilled === 1 ? '' : 's'})` : ''}`);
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
	if (r.stopped) line += ` – **stopped:** ${r.stopped}`;
	try {
		await appendLog(plugin.app, plugin.settings.logPath, line, now);
	} catch (e) {
		console.error('AI ChatBridge: could not write log', e instanceof Error ? e.message : e);
	}
}
