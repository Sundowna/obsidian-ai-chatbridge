// What the last sync of each account surface did, so the settings can say it without a notice.
// Saved in data.json (no chat text, only counts and the stop reason).

import { setIcon } from 'obsidian';
import { t } from './i18n';

export type RunOutcome = 'ok' | 'stopped' | 'waiting' | 'error' | 'nothing-selected';

export interface LastRun {
	/** When the run ended (ms). */
	at: number;
	trigger: 'manual' | 'auto' | 'resume';
	outcome: RunOutcome;
	/** What the run was called in its notice, such as "claude.ai (Work)". */
	label: string;
	newCount: number;
	changedCount: number;
	unchanged: number;
	restored: number;
	leftForLater: number;
	/** Chats the history did not know whose notes were in the vault already: taken over, not saved again (adopt.ts). */
	adopted?: number;
	/** The stop or error reason, or a short extra (Hermes profiles not found). */
	note?: string;
	/** The computer that ran it, when that was another one (see computers/merge.ts). */
	device?: string;
}

/** The last "Sync all": its own start and end; the runs in between are its parts. */
export interface LastAll {
	start: number;
	at: number;
	trigger: 'manual' | 'auto' | 'resume';
	stopped: boolean;
}

export type RunSurface = 'web' | 'desktop' | 'studio';

/** Where a run is filed: one account's surface, all desktop apps at once, or Hermes. */
export const runKey = (surface: RunSurface, provider: string, id: string): string => `${surface}:${provider}:${id}`;
export const DESKTOP_ALL = 'desktop:all';
/** Account part of the key for one provider's desktop app over all its accounts (its toolbar button). */
export const DESKTOP_EVERY_ACCOUNT = '*';
export const HERMES = 'hermes';
export const MEMORY = 'memory';

/** The newer of two runs (either may be missing). */
export function newer(a: LastRun | undefined, b: LastRun | undefined): LastRun | undefined {
	if (!a) return b;
	if (!b) return a;
	return b.at > a.at ? b : a;
}

/** A desktop surface's last run: its own, its provider's (all accounts), or the "all desktop apps" run, whichever came last. */
export function desktopRun(runs: Record<string, LastRun>, provider: string, id: string): LastRun | undefined {
	return newer(newer(runs[runKey('desktop', provider, id)], runs[runKey('desktop', provider, DESKTOP_EVERY_ACCOUNT)]), runs[DESKTOP_ALL]);
}

/** "today 14:02", "yesterday 09:10" or "12 Nov, 14:02". */
export function when(ms: number, now = Date.now()): string {
	const d = new Date(ms);
	const clock = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
	const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
	const diff = Math.round((day(new Date(now)) - day(d)) / 86_400_000);
	if (diff === 0) return t('lastRun.today', { time: clock });
	if (diff === 1) return t('lastRun.yesterday', { time: clock });
	return t('lastRun.date', { date: d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }), time: clock });
}

/** The counts in words, leaving out what is zero: "3 new, 1 changed, 240 unchanged". */
export function countsText(r: Pick<LastRun, 'newCount' | 'changedCount' | 'unchanged' | 'restored' | 'leftForLater' | 'adopted'>): string {
	const parts: string[] = [];
	if (r.newCount) parts.push(t('lastRun.counts.new', { n: r.newCount.toLocaleString() }));
	if (r.changedCount) parts.push(t('lastRun.counts.changed', { n: r.changedCount.toLocaleString() }));
	if (r.restored) parts.push(t('lastRun.counts.restored', { n: r.restored.toLocaleString() }));
	if (r.adopted) parts.push(t('lastRun.counts.adopted', { n: r.adopted.toLocaleString() }));
	if (r.leftForLater) parts.push(t('lastRun.counts.leftForLater', { n: r.leftForLater.toLocaleString() }));
	if (r.unchanged || !parts.length) parts.push(t('lastRun.counts.unchanged', { n: r.unchanged.toLocaleString() }));
	return parts.join(t('lastRun.counts.separator'));
}

export type Tone = 'ok' | 'warn' | 'bad';

/** One line about a run, and how it went. */
export function runText(r: LastRun, now = Date.now()): { text: string; tone: Tone } {
	let head = when(r.at, now);
	if (r.device) head = t('lastRun.onDevice', { when: head, device: r.device });
	if (r.trigger !== 'manual') head = t('lastRun.automatic', { head });
	const saved = r.newCount + r.changedCount + r.restored;
	switch (r.outcome) {
		case 'ok': {
			const counts = countsText(r);
			return { text: r.note ? t('lastRun.okNote', { head, counts, note: r.note }) : t('lastRun.ok', { head, counts }), tone: r.note ? 'warn' : 'ok' };
		}
		case 'nothing-selected':
			return { text: t('lastRun.nothingSelected', { head }), tone: 'warn' };
		case 'stopped':
			return { text: saved ? t('lastRun.stoppedSaved', { head, saved: saved.toLocaleString() }) : t('lastRun.stopped', { head }), tone: 'warn' };
		case 'waiting':
			return { text: t('lastRun.waiting', { head, note: r.note ?? '' }).trim(), tone: 'warn' };
		case 'error':
			return { text: t('lastRun.failed', { head, note: r.note ?? '' }).trim(), tone: 'bad' };
	}
}

/** A small "Last sync" line with a coloured dot; "Not synced yet" when there is no run. */
export function lastRunLine(parent: HTMLElement, r: LastRun | undefined, prefix = t('lastRun.lastSync')): HTMLElement {
	const line = parent.createDiv({ cls: 'ccs-last-run' });
	setIcon(line.createSpan({ cls: 'ccs-glyph' }), 'history');
	if (!r) {
		line.createSpan({ cls: 'ccs-last-run-text', text: t('lastRun.notSynced', { prefix }) });
		return line;
	}
	const { text, tone } = runText(r);
	line.addClass(`is-${tone}`);
	line.createSpan({ cls: 'ccs-dot' });
	line.createSpan({ cls: 'ccs-last-run-text', text: t('lastRun.line', { prefix, text }) });
	line.setAttr('title', t('lastRun.title', { label: r.label, text }));
	return line;
}

/** "Sync all" in one line: when, what the parts saved, and which parts had a problem. */
export function allText(all: LastAll, runs: Record<string, LastRun>, now = Date.now()): { text: string; tone: Tone } {
	const parts = Object.values(runs).filter((r) => r.at >= all.start && r.at <= all.at + 1000);
	const sum = (f: (r: LastRun) => number) => parts.reduce((n, r) => n + f(r), 0);
	const problems = parts.filter((r) => r.outcome === 'error' || r.outcome === 'waiting');
	let head = t('lastRun.all.head', { when: when(all.at, now) });
	if (all.trigger !== 'manual') head = t('lastRun.automatic', { head });
	if (!parts.length) return { text: t('lastRun.all.nothing', { head }), tone: 'warn' };
	const counts = countsText({ newCount: sum((r) => r.newCount), changedCount: sum((r) => r.changedCount), unchanged: sum((r) => r.unchanged), restored: sum((r) => r.restored), leftForLater: sum((r) => r.leftForLater), adopted: sum((r) => r.adopted ?? 0) });
	const sentences = [t('lastRun.all.result', { head, counts })];
	if (all.stopped) sentences.push(t('lastRun.all.stopped'));
	if (problems.length) sentences.push(t('lastRun.all.problems', { count: problems.length, labels: problems.map((r) => r.label).join(', ') }));
	const tone: Tone = problems.some((r) => r.outcome === 'error') ? 'bad' : problems.length || all.stopped ? 'warn' : 'ok';
	return { text: sentences.join(' '), tone };
}
