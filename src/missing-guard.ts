// A safety stop before a sync restores or downloads again the chats it cannot find.
//
// One or two missing chats are normal (you deleted a note; the sync puts it back). Many at
// once means the sync history points at the wrong place: chats moved outside Obsidian, or an
// older copy of the settings. Restoring them all would fill the old folders with duplicates
// (and, for ChatGPT, download every chat again), so the sync stops and says what to do.
// Before counting, each sync looks for the missing ones by chat ID (renamed or moved on another
// device, where Obsidian Sync shows a rename as a delete plus a new file) and relinks them.

export class MassMissingError extends Error {}

/** Many missing at once: at least 10, and more than a fifth of what was saved. */
export function massMissing(saved: number, missing: number): boolean {
	return missing >= 10 && missing > saved * 0.2;
}

/**
 * Stops the sync (throws) when too many saved chats are missing. Called after the sync looked
 * for them by chat ID (reindex.ts `relinkMissing`, the same lookup as Refresh index), so the
 * ones counted here are not in this vault at all.
 */
export function guardMissing(label: string, saved: number, missing: number): void {
	if (!massMissing(saved, missing)) return;
	throw new MassMissingError(
		`${missing} of ${saved} saved ${label} are not in this vault, so nothing was restored or downloaded again. ` +
		'They were looked for by chat ID, as Refresh index does, and not found. ' +
		'If this vault is still syncing from another device, wait until it is done; otherwise check the folder, then sync again.',
	);
}
