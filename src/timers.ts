// Timers for code the browser-safe core reaches (src/core/index.ts). In Obsidian they are the
// window's own, exactly as before; in a browser extension's service worker there is no `window`,
// so they are the worker's own (`self`, its global scope) there. (`globalThis` is not allowed by
// Obsidian's lint; `self` is the window itself in a page and the global scope in a worker.)

type TimerHost = Pick<WindowOrWorkerGlobalScope, 'setTimeout' | 'clearTimeout'>;

function host(): TimerHost {
	return typeof window !== 'undefined' ? window : self;
}

/** Runs `fn` after `ms`; the ID is for `cancelTimer`. */
export function startTimer(fn: () => void, ms: number): number {
	return host().setTimeout(fn, ms);
}

/** Cancels a timer from `startTimer`; nothing for a missing one. */
export function cancelTimer(id: number | null | undefined): void {
	if (id !== null && id !== undefined) host().clearTimeout(id);
}

/** Waits `ms`. */
export function sleepMs(ms: number): Promise<void> {
	return new Promise((r) => startTimer(r, ms));
}
