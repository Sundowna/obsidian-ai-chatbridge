// How a background tab this extension opened is getting on, one look at a time (handle.ts
// `openTab`). Kept apart from the browser calls so it can be tested offline.
//
// The browser only shows a tab's address on the sites this extension may use. A tab that
// Google sends to its sign-in or account-choice page (accounts.google.com) has no address
// for us at all, so it used to look like a page still loading until the time ran out, and
// was reported as "could not open the site" (#170).

/** How long a loaded tab may sit on a page this extension cannot see before it counts as sent away. */
export const HIDDEN_GRACE_MS = 5_000;

export interface TabWatch {
	/** The last site seen in the tab (null: none yet). */
	lastOrigin: string | null;
	/** It once finished loading on the site asked for. */
	loadedThere: boolean;
	/** Since when it has sat, loaded, on a page this extension cannot see (null: it is not). */
	hiddenSince: number | null;
}

export const newWatch = (): TabWatch => ({ lastOrigin: null, loadedThere: false, hiddenSince: null });

function originOf(url: string | undefined): string | null {
	try {
		return url ? new URL(url).origin : null;
	} catch {
		return null;
	}
}

/**
 * One look at the tab. `check`: it is loaded on the site asked for, so run the ready check;
 * `wait`: look again later; `hidden`: it has stayed on a page this extension cannot see for
 * HIDDEN_GRACE_MS (a short stop there on the way back, as Google's sign-in checks do, is not counted).
 */
export function lookAtTab(w: TabWatch, tab: { url?: string; pendingUrl?: string; status?: string }, origin: string, now: number): 'check' | 'wait' | 'hidden' {
	const here = originOf(tab.url);
	if (here) {
		w.lastOrigin = here;
		w.hiddenSince = null;
	} else if (tab.status === 'complete' && !tab.pendingUrl) {
		w.hiddenSince ??= now;
		if (now - w.hiddenSince >= HIDDEN_GRACE_MS) return 'hidden';
		return 'wait';
	}
	if (here !== origin || tab.status !== 'complete') return 'wait'; // loading, or sent to another site
	w.loadedThere = true;
	return 'check';
}
