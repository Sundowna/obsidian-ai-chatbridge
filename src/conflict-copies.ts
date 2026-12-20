// Copies a file-syncing tool leaves when two devices changed the same file. They carry the chat's
// ID like the note itself, so a look-up by chat ID must never take one for the note.
// Pure functions, no Obsidian.

/**
 * Names a sync tool gives the second copy of a file, without the file ending:
 * - Proton-SDK-Sync: "note (conflict 2026-12-19 1200 from Laptop)" or the older device-first form.
 * - Proton Drive's own apps: "note (# Name clash 2026-01-31 … #)"
 * - Dropbox, Nextcloud, pCloud: "note (Laptop's conflicted copy 2026-01-31)", "note (conflicted copy …)"
 * - Syncthing: "note.sync-conflict-20260131-120000-ABCDEFG"
 * OneDrive ("note-LAPTOP") and iCloud ("note 2") only add a word to the name; `preferOriginal`
 * covers those: of several notes with one chat ID, the shortest name is the note.
 */
const PATTERNS: RegExp[] = [
	/ \(conflict from [^)]*\)(?: \d+)?$/i,
	// Proton may omit the device, include parentheses in it, or number a collision.
	/ \(conflict \d{4}-\d{2}-\d{2} \d{4}(?: from [^/]*)?\)(?: \d+)?$/i,
	/\(#\s*name clash[^)]*\)$/i,
	/ \([^)]*conflicted copy[^)]*\)$/i,
	/\.sync-conflict-\d{8}-\d{6}(-[A-Z0-9]+)?$/i,
];

/** True when this file name (without its ending) is a sync tool's conflict copy. */
export function isConflictCopy(basename: string): boolean {
	return PATTERNS.some((p) => p.test(basename));
}

/**
 * Of two notes that carry the same chat ID, the one that is the chat's note: a sync tool's copy
 * has the longer name (it adds to it); the same length keeps the first one found.
 */
export function preferOriginal(a: string, b: string): string {
	const name = (p: string) => p.slice(p.lastIndexOf('/') + 1);
	return name(b).length < name(a).length ? b : a;
}
