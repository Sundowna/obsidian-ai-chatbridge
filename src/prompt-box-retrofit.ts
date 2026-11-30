// Brings saved chat notes in line with "Show your messages in a box": puts your messages in boxes
// (or takes them out again) in every note the plugin has saved, in place. Only the text under the
// "## You" headings changes; nothing is fetched, files and their links stay as they are. A note
// that was as the plugin wrote it keeps counting as unedited (its fingerprint follows the change).

import { TFile, type App } from 'obsidian';
import { boxPrompts, unboxPrompts } from './prompt-box';
import { allEntries } from './reindex';
import type { Settings } from './settings';
import { findFile } from './vaultio';
import { noteHash } from './versions';

export interface RetrofitResult {
	/** Saved notes looked at. */
	checked: number;
	/** Notes that changed. */
	changed: number;
}

/** Puts every saved note's messages in boxes (`on`) or takes them out. */
export async function retrofitPromptBoxes(app: App, s: Settings, on: boolean, stop: () => boolean = () => false): Promise<RetrofitResult> {
	const change = on ? boxPrompts : unboxPrompts;
	const r: RetrofitResult = { checked: 0, changed: 0 };
	const seen = new Set<string>();
	for (const entry of allEntries(s)) {
		if (stop()) break;
		if (seen.has(entry.md)) continue;
		seen.add(entry.md);
		const file = findFile(app, entry.md);
		if (!(file instanceof TFile)) continue;
		r.checked++;
		const current = await app.vault.read(file);
		if (change(current) === current.replace(/\r\n/g, '\n')) continue;
		await app.vault.process(file, (text) => {
			const next = change(text);
			const state = entry.state;
			if (state?.noteHash && state.noteHash === noteHash(text)) state.noteHash = noteHash(next);
			return next;
		});
		r.changed++;
		// Let Obsidian breathe between batches on a big vault.
		if (r.changed % 50 === 0) await new Promise((resolve) => window.setTimeout(resolve, 0));
	}
	return r;
}
