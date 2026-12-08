// Brings saved chat notes in line with "Show your messages in a box": puts your messages in boxes
// (or takes them out again) in every note the plugin has saved, in place. Only the text under the
// "## You" headings changes; nothing is fetched, files and their links stay as they are. A note
// that was as the plugin wrote it keeps counting as unedited (its fingerprint follows the change).
//
// The fingerprints of a batch are saved BEFORE its notes are written: a pass cut short (Obsidian
// closed, the plugin reloaded) then leaves no boxed note with its old fingerprint. Seen in Brain
// 2026-12-08: such notes counted as edited by you, and a redraw saved "(my edits …)" copies of them.

import { TFile, type App } from 'obsidian';
import { boxPrompts, unboxPrompts } from './prompt-box';
import { allEntries } from './reindex';
import type { Settings } from './settings';
import { findFile } from './vaultio';
import { noteHash, wasEdited } from './versions';

export interface RetrofitResult {
	/** Saved notes looked at. */
	checked: number;
	/** Notes that changed. */
	changed: number;
}

/** Notes read, fingerprinted and saved together before they are written. */
const BATCH = 50;

const plain = (t: string): string => t.replace(/\r\n/g, '\n');

/** When the plugin last wrote the note (web and desktop entries keep it), or undefined. */
const syncedOf = (state: object): string | undefined => ('synced' in state && typeof state.synced === 'string' ? state.synced : undefined);

/**
 * Puts every saved note's messages in boxes (`on`) or takes them out. `save` keeps the index
 * (with the new fingerprints); it is called before each batch of notes is written.
 */
export async function retrofitPromptBoxes(app: App, s: Settings, on: boolean, stop: () => boolean = () => false, save: () => Promise<void> = async () => undefined): Promise<RetrofitResult> {
	const change = on ? boxPrompts : unboxPrompts;
	const r: RetrofitResult = { checked: 0, changed: 0 };
	const seen = new Set<string>();
	const entries = allEntries(s).filter((e) => !seen.has(e.md) && !!seen.add(e.md));
	let stopped = false;
	for (let at = 0; at < entries.length && !stopped; at += BATCH) {
		// 1. Read the batch and work out each note's new text and fingerprint.
		const plan: { file: TFile; current: string; next: string; state?: { noteHash?: string }; before?: string }[] = [];
		for (const entry of entries.slice(at, at + BATCH)) {
			if (stop()) {
				stopped = true;
				break;
			}
			const file = findFile(app, entry.md);
			if (!(file instanceof TFile)) continue;
			r.checked++;
			const current = plain(await app.vault.read(file));
			const next = change(current);
			if (next === current) continue;
			const state = entry.state;
			const before = state?.noteHash;
			// As the plugin left it: its fingerprint matches, or (an older note without one) it was not
			// changed after the plugin last wrote it.
			const asLeft = state && (before ? before === noteHash(current) : !wasEdited(current, file.stat?.mtime, { lastSynced: syncedOf(state) }));
			if (state && asLeft) state.noteHash = noteHash(next);
			plan.push({ file, current, next, state, before });
		}
		if (!plan.length) continue;
		// 2. Keep the new fingerprints first, 3. then write the notes.
		await save();
		let undone = false;
		for (const p of plan) {
			await app.vault.process(p.file, (text) => {
				if (plain(text) !== p.current) {
					// Changed since it was read (you are typing in it): left as it is, fingerprint as before.
					if (p.state) p.state.noteHash = p.before;
					undone = true;
					return text;
				}
				return p.next;
			});
			r.changed++;
		}
		if (undone) await save();
		// Let Obsidian breathe between batches on a big vault.
		if (at + BATCH < entries.length) await new Promise((resolve) => window.setTimeout(resolve, 0));
	}
	return r;
}
