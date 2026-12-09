// Earlier versions that hold nothing of their own (user decision 2026-12-08). Every time a chat
// changes, its raw file before the change is kept as "<name> (version <stamp>)" (versions.ts).
// A chat that only grows makes each of those a part of the next: the newest raw file already
// holds every message they hold. Such a version is moved to Obsidian's trash after the sync, and
// the note's `earlier_versions`/`earlier_raw` properties follow. A version that holds something
// the newest raw file does not (a ChatGPT reply you regenerated, a prompt you edited, a message
// removed at the provider, an older layout of the same message) stays, whatever its age.

import { normalizePath, TFile, type App } from 'obsidian';
import type { Settings } from './settings';
import type { NoteState, RawVersion } from './types';
import { findFile } from './vaultio';
import { dirOf } from './raw-folders';
import { withVersionInfo } from './versions';
import { covers, itemsOf } from './raw-items';
import { dailyNoteName } from './naming';

/** One chat as this pass needs it: its index entry, note and current raw files (main first). */
export interface ChatRaws {
	state: NoteState & { md: string; synced?: string };
	raws: string[];
}

const fileAt = (app: App, path: string): TFile | null => {
	const f = findFile(app, normalizePath(path));
	return f instanceof TFile ? f : null;
};

/** The messages of several files together; null if one is missing or of an unknown shape. */
async function itemsOfFiles(app: App, paths: readonly string[]): Promise<string[] | null> {
	const out: string[] = [];
	for (const path of paths) {
		const f = fileAt(app, path);
		if (!f) return null;
		const items = itemsOf(await app.vault.read(f), path);
		if (!items) return null;
		out.push(...items);
	}
	return out;
}

/** What this pass last looked at for a chat: its versions and its main raw file as it was then. */
export function checkKey(app: App, chat: ChatRaws): string {
	const main = chat.raws[0] ? fileAt(app, chat.raws[0]) : null;
	const versions = (chat.state.versions ?? []).map((v) => v.files.join('|')).join('\n');
	return `${versions}#${main ? `${main.stat.size}:${main.stat.mtime}` : '-'}`;
}

/**
 * Moves this chat's covered earlier versions to Obsidian's trash and updates its index entry
 * and note. Returns how many versions went. Nothing is read again while the versions and the
 * main raw file stay as they were at the last look (`versionsChecked`).
 */
export async function trimCovered(app: App, chat: ChatRaws, now: Date): Promise<number> {
	const { state } = chat;
	if (!state.versions?.length || !chat.raws.length) return 0;
	const key = checkKey(app, chat);
	if (state.versionsChecked === key) return 0;
	const current = await itemsOfFiles(app, chat.raws);
	if (!current?.length) return 0; // No readable raw file now: nothing to compare with.
	const keep: RawVersion[] = [];
	const gone: RawVersion[] = [];
	for (const v of state.versions) {
		const earlier = await itemsOfFiles(app, v.files);
		(earlier && covers(current, earlier) ? gone : keep).push(v);
	}
	if (gone.length) {
		for (const v of gone) {
			for (const path of v.files) {
				const f = fileAt(app, path);
				if (f) await app.fileManager.trashFile(f);
			}
		}
		state.versions = keep.length ? keep : undefined;
		const note = fileAt(app, state.md);
		if (note) {
			const text = await app.vault.read(note);
			const next = withVersionInfo(text, state.versions, dirOf(state.md));
			if (next !== text) await app.vault.modify(note, next);
		}
		// Newer than what another computer remembers, so its list with these versions does not win.
		state.synced = now.toISOString();
	}
	state.versionsChecked = checkKey(app, chat);
	return gone.length;
}

/** Every chat of one sync part, with its current raw files. */
export function chatsOf(s: Settings, part: 'claude' | 'chatgpt' | 'lumo' | 'gemini' | 'studio' | 'desktop' | 'hermes', accountId?: string): ChatRaws[] {
	type Web = NoteState & { md: string; json: string; older?: string[]; synced?: string };
	const web = (index: Record<string, Web> | undefined): ChatRaws[] => Object.values(index ?? {}).filter((e) => e.md && e.json).map((e) => ({ state: e, raws: [e.json, ...(e.older ?? [])] }));
	const mine = <A extends { id: string }>(list: A[]): A[] => list.filter((a) => accountId === undefined || a.id === accountId);
	switch (part) {
		case 'claude': return mine(s.claude).flatMap((a) => [...web(a.web.index), ...web(a.web.cloudIndex)]);
		case 'chatgpt': return mine(s.chatgpt).flatMap((a) => [...web(a.web.index), ...web(a.web.codexCloudIndex)]);
		case 'lumo': return mine(s.lumo).flatMap((a) => web(a.web.index));
		case 'gemini': return mine(s.gemini).flatMap((a) => web(a.web.index));
		case 'studio': return mine(s.gemini).flatMap((a) => web(a.studio.index));
		case 'desktop': return [...s.claude, ...s.chatgpt].flatMap((a) => Object.values(a.desktop.index).filter((e) => e.md && e.raw).map((e) => ({ state: e, raws: [e.raw!] })));
		case 'hermes': return s.hermes.profiles.flatMap((p) => Object.values(p.index).filter((e) => e.md && e.json).map((e) => ({ state: e, raws: [e.json!] })));
	}
}

/**
 * Every chat of every account and app, whether it synced this time or not (user request
 * 2026-12-09: an account not logged in, a closed browser or a paused account still gets its
 * covered versions trashed; only the vault is needed for that).
 */
export function everyChat(s: Settings): ChatRaws[] {
	return (['claude', 'chatgpt', 'lumo', 'gemini', 'studio', 'desktop', 'hermes'] as const).flatMap((part) => chatsOf(s, part));
}

/** The covered versions of all these chats, moved to the trash: how many, the notes that changed, and how many chats were compared. */
export async function trimAll(app: App, chats: ChatRaws[], now = new Date(), stop: () => boolean = () => false): Promise<{ versions: number; notes: string[]; looked: number }> {
	let versions = 0;
	let looked = 0;
	const notes: string[] = [];
	for (const chat of chats) {
		// Your Stop ends the pass between two chats; the rest are looked at next time.
		if (stop()) break;
		const before = chat.state.versionsChecked;
		let n = 0;
		try {
			n = await trimCovered(app, chat, now);
		} catch (e) {
			// One chat that cannot be read (a file locked, say) never keeps the others from their turn.
			console.error(`AI ChatBridge: earlier versions of ${chat.state.md} not compared`, e instanceof Error ? e.message : e);
		}
		if (chat.state.versionsChecked !== before) looked++;
		if (n) {
			versions += n;
			notes.push(chat.state.md);
		}
	}
	return { versions, notes, looked };
}

/** The log line for one sync part, or null when no version went. */
export function trimLogLine(label: string, r: { versions: number; notes: string[] }, now: Date): string | null {
	if (!r.versions) return null;
	const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
	const names = r.notes.map((p) => (p.split('/').pop() ?? p).replace(/\.md$/, ''));
	const list = names.slice(0, 20).map((n) => `[[${n}]]`).join(', ') + (names.length > 20 ? ` +${names.length - 20} more` : '');
	return `- [[${dailyNoteName(now)}]] ${time} – **${label}:** ${r.versions} earlier version${r.versions === 1 ? '' : 's'} moved to the trash, already all in the newest raw file: ${list}`;
}
