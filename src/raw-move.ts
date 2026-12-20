// Moving raw files saved earlier into the JSON folders the settings name today, so changing a
// JSON folder never leaves old files scattered. Uses Obsidian's own move: links and the index follow.

import { localFolder } from './computer';
import { normalizePath, TFile, type App } from 'obsidian';
import type { DesktopAccount } from './accounts';
import { followRename } from './follow';
import { archivedRaw, pathKey } from './archive-folders';
import type { Provider } from './login';
import { baseRoot, dirOf, masterRaw, mirrorRaw, projectRoots, rawMoves, rawTarget, type RawMove, type RawRoot, type SavedChat } from './raw-folders';
import { DEFAULT_RECENT, plainFolder } from './select';
import type { ChatgptAccount, ClaudeAccount, GeminiAccount, LumoAccount, Settings } from './settings';
import type { ProjectCatalog } from './project-catalog';
import { ensureFolder, findFile } from './vaultio';
import { versionFiles } from './versions';

const fileExists = (app: App) => (path: string): boolean => findFile(app, normalizePath(path)) instanceof TFile;

const namesIn = (catalog: ProjectCatalog | undefined) => {
	const byId = new Map((catalog?.rows ?? []).map((r) => [r.id, r.name]));
	return (id: string) => byId.get(id);
};

const roots = (rawRoot: string | undefined, ...bases: [string, string | undefined][]): RawRoot[] =>
	bases.flatMap(([base, raw]) => {
		const b = plainFolder(base);
		return b ? [baseRoot(b, raw, rawRoot)] : [];
	});

/** Raw files of this account's web chats that are not in today's JSON folders. */
export function webRawMoves(app: App, provider: Provider, account: ClaudeAccount | ChatgptAccount | LumoAccount, rawRoot?: string): RawMove[] {
	const w = account.web;
	const recent = w.recentFolderName || DEFAULT_RECENT;
	const names = namesIn(w.projectCatalog);
	let r: RawRoot[];
	if (provider === 'claude') {
		const c = (account as ClaudeAccount).web;
		r = roots(rawRoot, [c.chatFolder, c.chatRawFolder], [c.codeFolder, c.codeRawFolder]);
		const chat = plainFolder(c.chatFolder);
		if (chat) r.push(...projectRoots(c, chat, c.chatRawFolder, names, recent, rawRoot));
	} else {
		const g = (account as ChatgptAccount | LumoAccount).web;
		r = roots(rawRoot, [g.folder, g.rawFolder]);
		if (provider === 'chatgpt') {
			const c = (account as ChatgptAccount).web;
			r.push(...roots(rawRoot, [c.codexCloudFolder, c.codexCloudRawFolder]));
		}
		const base = plainFolder(g.folder);
		if (base) r.push(...projectRoots(g, base, g.rawFolder, names, recent, rawRoot));
	}
	const entries = Object.values(w.index).filter((e) => !e.archiveMove);
	const bundle = (e: typeof entries[number]): SavedChat => ({ md: e.md, raws: [e.json, ...(e.older ?? []), ...versionFiles(e)] });
	const chats = entries.filter((e) => !e.archive).map(bundle);
	const cloud = provider === 'claude' ? (account as ClaudeAccount).web.cloudIndex : provider === 'chatgpt' ? (account as ChatgptAccount).web.codexCloudIndex : undefined;
	chats.push(...Object.values(cloud ?? {}).flatMap((e) => (e.md ? [{ md: e.md, raws: [e.json, ...versionFiles(e)] }] : [])));
	const exists = fileExists(app);
	const base = plainFolder('chatFolder' in w ? w.chatFolder : w.folder);
	const rawSetting = 'chatFolder' in w ? w.chatRawFolder : w.rawFolder;
	const projectOverrides = new Set(w.onlyProjects && w.customProjectFolders
		? Object.values(w.projectRawFolders ?? {}).map((p) => pathKey(plainFolder(p) ?? '')) : []);
	const archived = entries.flatMap((e) => {
		if (!e.archive || !base) return [];
		const chat = bundle(e);
		const md = dirOf(e.md);
		const activeMd = e.archive.active.md;
		const activeRawPath = rawTarget({ md: `${activeMd}/chat.md`, raws: [] }, e.json, r);
		const activeRaw = activeRawPath === null ? e.archive.active.raw : dirOf(activeRawPath);
		const raw = rawRoot !== undefined ? mirrorRaw(md, rawRoot)
			: archivedRaw({ md: activeMd, raw: activeRaw }, md, base, e.archive.root, rawSetting, rawRoot, projectOverrides.has(pathKey(activeRaw)));
		return rawMoves([chat], [{ md, raw }], exists);
	});
	return [...rawMoves(chats, r, exists), ...archived];
}

/** Gemini chats or AI Studio prompts. */
export function googleRawMoves(app: App, account: GeminiAccount, surface: 'web' | 'studio', rawRoot?: string): RawMove[] {
	const s = surface === 'web' ? account.web : account.studio;
	const chats: SavedChat[] = Object.values(s.index).map((e) => ({ md: e.md, raws: [e.json, ...versionFiles(e)] }));
	return rawMoves(chats, roots(rawRoot, [s.folder, s.rawFolder]), fileExists(app));
}

/** Desktop sessions' raw .jsonl copies. */
export function desktopRawMoves(app: App, account: DesktopAccount, rawRoot?: string): RawMove[] {
	const d = account.desktop;
	const chats: SavedChat[] = Object.values(d.index).flatMap((e) => (e.raw ? [{ md: e.md, raws: [e.raw, ...versionFiles(e)] }] : []));
	return rawMoves(chats, roots(rawRoot, [localFolder(d.folder), d.rawFolder]), fileExists(app));
}

/** Hermes sessions' raw .json files (they follow the raw files folder; Hermes has no JSON folder of its own). */
export function hermesRawMoves(app: App, s: Settings, rawRoot?: string): RawMove[] {
	const chats: SavedChat[] = s.hermes.profiles.flatMap((p) => Object.values(p.index)).map((e) => ({ md: e.md, raws: [...(e.json ? [e.json] : []), ...versionFiles(e)] }));
	return rawMoves(chats, roots(rawRoot, [s.hermes.folder, undefined]), fileExists(app));
}

/** Every account's raw files that are not where today's settings put them (for the master raw folder). */
export function allRawMoves(app: App, s: Settings): RawMove[] {
	const root = masterRaw(s);
	return [
		...s.claude.flatMap((a) => [...webRawMoves(app, 'claude', a, root), ...desktopRawMoves(app, a, root)]),
		...s.chatgpt.flatMap((a) => [...webRawMoves(app, 'chatgpt', a, root), ...desktopRawMoves(app, a, root)]),
		...s.lumo.flatMap((a) => webRawMoves(app, 'lumo', a, root)),
		...s.gemini.flatMap((a) => [...googleRawMoves(app, a, 'web', root), ...googleRawMoves(app, a, 'studio', root)]),
		...hermesRawMoves(app, s, root),
	];
}

export interface RawMoveResult {
	moved: number;
	skipped: string[];
}

/** Moves each file, creating folders as needed. A file whose place got taken meanwhile stays. */
export async function moveRawFiles(app: App, settings: Settings, moves: readonly RawMove[], save: () => Promise<void>): Promise<RawMoveResult> {
	const r: RawMoveResult = { moved: 0, skipped: [] };
	for (const m of moves) {
		const src = findFile(app, normalizePath(m.from));
		const to = normalizePath(m.to);
		if (!(src instanceof TFile) || findFile(app, to)) {
			r.skipped.push(m.from);
			continue;
		}
		await ensureFolder(app, dirOf(to));
		await app.fileManager.renameFile(src, to);
		followRename(settings, m.from, to); // also done by the rename event; repeating it changes nothing
		r.moved++;
	}
	await save();
	return r;
}
