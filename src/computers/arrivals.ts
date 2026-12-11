// A quiet vault before an automatic sync. A file-syncing tool (Proton Drive, Syncthing, iCloud,
// Obsidian Sync…) brings another device's notes and history a few files at a time. A sync that
// starts in the middle of that sees chats without their history, or history without its chats.
// So the automatic sync waits while files are arriving. Pure, no Obsidian.

/** No file event for this long = nothing is arriving any more. */
export const QUIET_MS = 20_000;
/** This many different files changed without this plugin doing it = a delivery, not you typing. */
export const ARRIVING_FILES = 3;
/** The automatic sync never waits longer than this for the vault to become quiet. */
export const MAX_WAIT_MS = 5 * 60_000;

export class Arrivals {
	/** Path -> when it last changed (ms), for changes this plugin did not make. */
	private readonly seen = new Map<string, number>();
	/** A delivery was noticed and has not been followed by `QUIET_MS` without any change yet. */
	private delivering = false;
	private lastAt = 0;

	/** A file was created, changed, renamed or deleted by something other than a running sync. */
	note(path: string, now: number): void {
		this.forget(now);
		this.seen.set(path, now);
		this.lastAt = now;
		if (this.seen.size >= ARRIVING_FILES) this.delivering = true;
	}

	private forget(now: number): void {
		for (const [p, at] of this.seen) if (now - at >= QUIET_MS) this.seen.delete(p);
	}

	/**
	 * How long until the vault counts as quiet (ms), 0 = it is. A delivery starts when
	 * `ARRIVING_FILES` different files changed within `QUIET_MS`, and it lasts until `QUIET_MS`
	 * pass without any change at all (one more file, even a single one, moves the wait on).
	 */
	waitMs(now: number): number {
		this.forget(now);
		if (!this.delivering) return 0;
		const left = this.lastAt + QUIET_MS - now;
		if (left <= 0) {
			this.delivering = false;
			return 0;
		}
		return left;
	}
}
