// Codex cloud tasks (chatgpt.com/codex) -> the account's Codex Cloud folder.
// Runs as part of the ChatGPT sync, after the chats, with the same login, delay and per-run limit.
// Like everywhere else, a task has one note: when it goes on, the note is rewritten and the
// version before stays in the raw folder (see versions.ts).

import { redrawDue, redrawWith } from '../restore';
import { noteRuled, ruledAgain } from '../file-rules';
import { asNote } from '../prompt-box';
import { TFile, type App } from 'obsidian';
import { StopError } from '../api';
import { relinkMissing, webEntries } from '../reindex';
import { adoptSaved, heldBy } from '../adopt';
import { baseName, tagAccount } from '../naming';
import type { ProgressFn } from '../progress';
import { masterRaw, mirrorRaw, rawBase, rawLink } from '../raw-folders';
import { cleanFolder, type ChatgptAccount, type CloudIndexEntry, type Settings } from '../settings';
import { createNew, ensureFolder, findFile, freeStem } from '../vaultio';
import { addVersion, keepVersion, noteHash, recordEdit, withVersionInfo, writeNote, writeRaw } from '../versions';
import { renderDesktopTranscript } from '../desktop/render';
import { saveSessionFiles } from '../desktop/session-save';
import {
	checkCodexItems, checkCodexList, checkCodexTurns, codexChangesSection, codexFolderName, codexRaw, codexTaskUrl, interactionsOnly, isRunning, joinTurns, parseCodexRaw, parseCodexTask, turnsRunning, versionOf,
	type CodexCloudTranscript, type CodexTask, type CodexTaskDetails,
} from './codex-cloud';
import type { CodexCloudClient } from './codex-app-server';
import { NO_DISK, type CloudSyncResult } from './sync';
import { followTitle, followTitles, noteRename } from '../title-follow';

const MAX_LIST_PAGES = 50;
const MAX_TURN_PAGES = 50;
const MAX_ITEM_PAGES = 200;
const LIST_PAGE = 50;
const TURN_PAGE = 50;
// Steps carry their full output: 50 of a long run are about 1.4 MB and 1 s. The Codex page asks
// for 500; 200 keeps an answer near 5 MB while a run of 11,500 steps needs 58 pages, not 230.
const ITEM_PAGE = 200;
const NO_FOLDER = 'Other';
const dirOf = (p: string) => p.split('/').slice(0, -1).join('/');
const stemOf = (p: string) => (p.split('/').pop() ?? '').replace(/\.md$/, '');
export const CODEX_CLOUD_APP_LABEL = 'Codex (cloud)';

export interface CodexCloudContext {
	app: App;
	settings: Settings;
	account: ChatgptAccount;
	/** Opened when the sync gets to Codex; closed by the caller. */
	client: () => Promise<CodexCloudClient>;
	delayMs: number;
	progress: ProgressFn;
	save: () => Promise<void>;
	sleep: (ms: number) => Promise<unknown>;
}

async function listTasks(c: CodexCloudContext): Promise<CodexTask[]> {
	const out: CodexTask[] = [];
	let cursor: string | undefined;
	for (let page = 0; ; page++) {
		if (page >= MAX_LIST_PAGES) throw new StopError('Codex task list did not end after 50 pages – stopped.');
		await c.sleep(c.delayMs);
		const p = checkCodexList(await (await c.client()).call('thread/list', cursor ? { limit: LIST_PAGE, cursor } : { limit: LIST_PAGE }));
		out.push(...p.tasks);
		c.progress(`reading Codex cloud tasks… ${out.length}`);
		if (!p.cursor || p.tasks.length === 0 || p.cursor === cursor) break;
		cursor = p.cursor;
	}
	const seen = new Set<string>();
	return out.filter((t) => !seen.has(t.id) && seen.add(t.id));
}

async function fetchTask(c: CodexCloudContext, id: string): Promise<CodexTaskDetails> {
	const client = await c.client();
	// The turns' status and times, without their steps (small).
	const turns: Record<string, unknown>[] = [];
	let cursor: string | undefined;
	for (let page = 0; ; page++) {
		if (page >= MAX_TURN_PAGES) throw new StopError('The turns of a Codex task did not end after 50 pages – stopped.');
		await c.sleep(c.delayMs);
		const p = checkCodexTurns(await client.call('thread/turns/list', cursor ? { threadId: id, limit: TURN_PAGE, cursor } : { threadId: id, limit: TURN_PAGE }));
		turns.push(...p.turns);
		if (!p.cursor || p.turns.length === 0 || p.cursor === cursor) break;
		cursor = p.cursor;
	}
	// The steps, oldest first, as the Codex page reads them.
	const items: { turnId: string; item: Record<string, unknown> }[] = [];
	cursor = undefined;
	for (let page = 0; ; page++) {
		if (page >= MAX_ITEM_PAGES) throw new StopError(`A Codex task had more than ${MAX_ITEM_PAGES * ITEM_PAGE} steps – stopped.`);
		await c.sleep(c.delayMs);
		const p = checkCodexItems(await client.call('thread/items/list', { threadId: id, cursor: cursor ?? null, limit: ITEM_PAGE, sortDirection: 'asc' }));
		items.push(...p.items);
		if (page > 0) c.progress(`reading a long Codex task… ${items.length} steps`);
		if (!p.cursor || p.items.length === 0 || p.cursor === cursor) break;
		cursor = p.cursor;
	}
	const all = joinTurns(turns, items);
	// Off by default: the conversation only, steps counted (long runs carry tens of MB of output).
	return { turns: c.account.web.codexCloudSteps ? all : interactionsOnly(all) };
}

/** Transcript and raw folders for a task, as the settings say today. */
export function codexCloudFolders(settings: Settings, account: ChatgptAccount, task: CodexTask): { md: string; raw: string } {
	const w = account.web;
	const base = cleanFolder(w.codexCloudFolder);
	if (!base) throw new StopError('The Codex Cloud folder setting is empty or invalid.');
	const sub = w.projectSubfolders ? codexFolderName(task, NO_FOLDER) : '';
	const join = (b: string) => (sub ? `${b}/${sub}` : b);
	const md = join(base);
	const root = masterRaw(settings);
	if (root !== undefined) return { md, raw: mirrorRaw(md, root) };
	const rb = rawBase(w.codexCloudRawFolder);
	return { md, raw: rb ? join(rb) : md };
}

function transcript(account: ChatgptAccount, task: CodexTask, t: CodexCloudTranscript, mdFolder: string, jsonPath: string, files: Record<string, string> = {}): string {
	const extra: [string, string][] = [];
	if (task.originator) extra.push(['started_from', task.originator]);
	const md = renderDesktopTranscript(t.session, {
		source: codexTaskUrl(task.id),
		rawFileName: rawLink(mdFolder, jsonPath),
		appLabel: CODEX_CLOUD_APP_LABEL,
		files: new Map(Object.entries(files)),
		extra,
	});
	const changes = codexChangesSection(t);
	return tagAccount(changes ? `${md.replace(/\n*$/, '\n')}\n${changes}` : md, account.label);
}

/**
 * Saves new and changed Codex cloud tasks, and writes again what was deleted from the vault.
 * `r` is filled as it goes, so a stop keeps what was done.
 */
export async function syncCodexCloud(c: CodexCloudContext, r: CloudSyncResult): Promise<void> {
	const { app, account } = c;
	const index = (account.web.codexCloudIndex ??= {});
	const exists = (p: string) => !!p && findFile(app, p) instanceof TFile;

	const tasks = await listTasks(c);
	r.listed = tasks.length;

	// Tasks the history does not know but the vault holds: taken over by task ID (adopt.ts). The
	// saved raw file says which version it is, so an unchanged task is not fetched again.
	r.adopted = (await adoptSaved<CloudIndexEntry>(app, 'Codex cloud tasks', index, tasks.map((x) => x.id), async (found) => {
		if (!found.raw) return null;
		let version = '';
		try {
			version = versionOf(parseCodexRaw(await app.vault.adapter.read(found.raw)).task);
		} catch {
			// An unreadable raw file: the task is fetched again and written into its own note.
		}
		return { updated: version, md: found.md, json: found.raw, synced: version, ...(found.versions ? { versions: found.versions } : {}) };
	}, c.settings.redrawAll, heldBy(c.settings.chatgpt.filter((a) => a !== account).flatMap((a) => [a.web.index, a.web.codexCloudIndex])))).length;
	if (r.adopted) await c.save();

	// Before anything is written: missing tasks are looked for by ID and relinked; many still
	// missing means a wrong sync history or a vault still syncing, not deletions.
	r.relinked = await relinkMissing(app, 'Codex cloud tasks', webEntries(index), true);

	// Renamed in Codex since: the note and its files take the new name (title-follow.ts). A list
	// title that only starts the saved one is the prompt cut off, not a new name.
	const listTitle = (task: CodexTask, saved: string | undefined): string | undefined => {
		const name = task.title?.replace(/…$/, '').trim();
		return name && saved?.replace(/…$/, '').startsWith(name) ? saved : name;
	};
	const titles = await followTitles(app, c.settings, tasks.map((t) => ({ id: t.id, title: listTitle(t, index[t.id]?.title) })), (id) => index[id], r);
	if (titles.changed) await c.save();

	const todoAll: { task: CodexTask; entry?: CloudIndexEntry }[] = [];
	for (const task of tasks) {
		const entry = index[task.id];
		if (isRunning(task)) {
			if (!entry || entry.updated !== versionOf(task)) r.running++;
			continue;
		}
		if (entry && entry.updated === versionOf(task)) continue;
		todoAll.push({ task, entry });
	}
	// Oldest first, so a per-run limit works through them in order.
	todoAll.sort((a, b) => versionOf(a.task).localeCompare(versionOf(b.task)));
	r.unchanged = tasks.length - todoAll.length - r.running;
	const max = c.settings.maxChatsPerRun;
	const todo = max > 0 ? todoAll.slice(0, max) : todoAll;
	r.leftForLater = todoAll.length - todo.length;
	const done = new Set<string>();

	for (const [i, { task, entry }] of todo.entries()) {
		c.progress(`${i + 1} of ${todo.length} Codex cloud tasks: ${task.title ?? task.id}`, i, todo.length);
		const details = await fetchTask(c, task.id);
		done.add(task.id);
		if (turnsRunning(details)) {
			// The list said done, the turns say still working: saved next time.
			r.running++;
			continue;
		}
		const parsed = parseCodexTask(task, details);
		if (!parsed) {
			// No message from you: remember the version so it is not fetched again until it changes.
			index[task.id] = { ...(entry ?? { md: '', json: '' }), updated: versionOf(task), synced: new Date().toISOString() };
			await c.save();
			continue;
		}
		// A task that goes on keeps its one note, where it is now; only a new one is given a place.
		const before = entry?.md ? entry : undefined;
		if (before) {
			const moved = await followTitle(app, c.settings, before, parsed.session.title, task.id);
			noteRename(r, moved);
		}
		const today = codexCloudFolders(c.settings, account, task);
		const folder = before ? dirOf(before.md) : today.md;
		const stem = before ? stemOf(before.md) : freeStem(app, folder, baseName(parsed.session.created, parsed.session.title), task.id.replace(/-/g, '').slice(-8), today.raw);
		const mdPath = before?.md ?? `${folder}/${stem}.md`;
		const jsonPath = before?.json || `${today.raw}/${stem}.json`;
		await ensureFolder(app, folder);

		const raw = codexRaw(task, details);
		const versions = addVersion(before, before ? await keepVersion(app, [jsonPath], before.updated, raw) : null);
		await writeRaw(app, jsonPath, raw);
		// Pictures Codex made and documents it added, held by the task itself.
		const files = c.settings.desktop.saveFiles ? await saveSessionFiles({ app, fs: NO_DISK, rules: c.settings.fileRules }, parsed.session, folder, stem, before?.files) : { files: {}, saved: 0, ruledOut: 0 };
		r.filesSaved += files.saved;
		r.filesRuledOut = (r.filesRuledOut ?? 0) + files.ruledOut;
		const note = await writeNote(app, mdPath, withVersionInfo(transcript(account, task, parsed, folder, jsonPath, files.files), versions, folder), { policy: c.settings.editedNotes, lastHash: before?.noteHash, lastSynced: before?.synced });
		recordEdit(r.edits, note, mdPath);

		const saved: CloudIndexEntry = { updated: versionOf(task), md: mdPath, json: jsonPath, synced: new Date().toISOString(), files: files.files, versions, noteHash: note.hash, title: parsed.session.title.trim() || undefined, ...(c.settings.redrawAll ? { redrawn: c.settings.redrawAll } : {}) };
		noteRuled(saved, files.ruledOut, c.settings.fileRules);
		index[task.id] = saved;
		await c.save();
		r.written.push(stem);
		if (before) r.changedCount++;
		else r.newCount++;
	}

	// Restore: saved tasks whose .md or .json was deleted from the vault.
	for (const task of tasks) {
		const entry = index[task.id];
		if (!entry?.md || done.has(task.id)) continue;
		const mdOk = exists(entry.md);
		const jsonOk = exists(entry.json);
		if (mdOk && jsonOk) continue;
		let kept: { task: CodexTask; details: CodexTaskDetails };
		if (jsonOk) {
			try {
				kept = parseCodexRaw(await app.vault.adapter.read(entry.json));
			} catch {
				continue; // unreadable saved file: leave it alone
			}
		} else {
			// The .json is gone: fetch the task again (its current version).
			kept = { task, details: await fetchTask(c, task.id) };
		}
		const parsed = parseCodexTask(kept.task, kept.details);
		if (!parsed) continue;
		const jsonPath = entry.json && dirOf(entry.json) ? entry.json : `${codexCloudFolders(c.settings, account, task).raw}/${stemOf(entry.md)}.json`;
		await ensureFolder(app, dirOf(jsonPath));
		await ensureFolder(app, dirOf(entry.md));
		if (!jsonOk) await createNew(app, jsonPath, codexRaw(kept.task, kept.details));
		let hash = entry.noteHash;
		if (!mdOk) {
			const md = asNote(withVersionInfo(transcript(account, kept.task, parsed, dirOf(entry.md), jsonPath, entry.files ?? {}), entry.versions, dirOf(entry.md)));
			await createNew(app, entry.md, md);
			hash = noteHash(md);
		}
		index[task.id] = { ...entry, json: jsonPath, noteHash: hash };
		await c.save();
		r.restored.push(stemOf(entry.md));
	}

	// "Redraw all notes" (issue #119): every saved task's note drawn again from its saved .json, its
	// files copied first (a saved file you deleted comes back). And a task whose files your file rules
	// left out under other rules than today's: its files judged again now, though it did not change,
	// and its note drawn again when one is saved (the same for every provider, file-rules.ts). The
	// task's files are held in its saved .json, so nothing is asked of Codex.
	const request = c.settings.redrawAll;
	const rules = c.settings.fileRules;
	const saveFiles = c.settings.desktop.saveFiles;
	for (const task of tasks) {
		const entry = index[task.id];
		if (!entry?.md || done.has(task.id)) continue;
		const redraw = redrawDue(entry, request);
		const rejudge = saveFiles && ruledAgain(entry, rules);
		if (!redraw && !rejudge) continue;
		const raw = entry.json ? findFile(app, entry.json) : null;
		let saved: { task: CodexTask; parsed: CodexCloudTranscript } | null = null;
		if (raw instanceof TFile) {
			try {
				const kept = parseCodexRaw(await app.vault.read(raw));
				const parsed = parseCodexTask(kept.task, kept.details);
				if (parsed) saved = { task: kept.task, parsed };
			} catch {
				// unreadable saved file: nothing drawn
			}
		}
		const folder = dirOf(entry.md);
		let filesAdded = false;
		if (saved && saveFiles) {
			const got = await saveSessionFiles({ app, fs: NO_DISK, rules }, saved.parsed.session, folder, stemOf(entry.md), entry.files);
			entry.files = { ...entry.files, ...got.files };
			r.filesSaved += got.saved;
			r.filesRuledOut = (r.filesRuledOut ?? 0) + got.ruledOut;
			noteRuled(entry, got.ruledOut, rules);
			filesAdded = got.saved > 0;
		}
		if (saved && exists(entry.md) && (redraw || filesAdded)) {
			const md = withVersionInfo(transcript(account, saved.task, saved.parsed, folder, entry.json, entry.files ?? {}), entry.versions, folder);
			const w = await redrawWith(app, entry, md, c.settings.editedNotes);
			recordEdit(r.edits, w, entry.md);
			if (redraw && w.changed) (r.redrawnAll ??= []).push(stemOf(entry.md));
		}
		if (redraw) entry.redrawn = request;
		await c.save();
	}
}
