// Progress while a sync runs: a notice with a text line and a bar (manual syncs),
// and a short text in Obsidian's status bar (all syncs).

import { Notice } from 'obsidian';
import { t } from './i18n';

/** What a sync reports: a text, and optionally how far along the current step is. */
export type ProgressFn = (msg: string, done?: number, total?: number, status?: string) => void;

export interface ChatCounts {
	saved: number;
	total: number;
}

export function chatCountStatus(counts?: ChatCounts, label = 'ChatGPT'): string | undefined {
	return counts ? t('progress.chatCount', { label, saved: counts.saved, total: counts.total }) : undefined;
}

export class SyncProgress {
	private notice: Notice | null = null;
	private textEl: HTMLElement | null = null;
	private fillEl: HTMLElement | null = null;
	private stopEl: HTMLButtonElement | null = null;

	constructor(
		private readonly label: string,
		private readonly statusEl: HTMLElement | null,
		showNotice: boolean,
		private readonly statusPrefix?: () => string | undefined,
		/** Shows a Stop button in the notice. */
		onStop?: () => void,
	) {
		if (showNotice) {
			const frag = createFragment((f) => {
				this.textEl = f.createDiv({ text: t('progress.starting', { label }) });
				const bar = f.createDiv({ cls: 'ccs-progress is-indeterminate' });
				this.fillEl = bar.createDiv({ cls: 'ccs-progress-fill' });
				if (onStop) {
					const row = f.createDiv({ cls: 'ccs-progress-actions' });
					this.stopEl = row.createEl('button', { text: t('progress.stop'), cls: 'mod-warning' });
					this.stopEl.addEventListener('click', (e) => {
						e.stopPropagation(); // a click on a notice closes it; this one should stay
						onStop();
					});
				}
			});
			this.notice = new Notice(frag, 0);
		}
		const prefix = this.statusPrefix?.();
		this.statusEl?.setText(prefix ? t('progress.statusStarting', { prefix }) : t('progress.statusSyncing', { label }));
	}

	readonly update: ProgressFn = (msg, done, total, status) => {
		const known = typeof done === 'number' && typeof total === 'number' && total > 0;
		const pct = known ? Math.min(100, Math.round((done / total) * 100)) : null;
		this.textEl?.setText(t('progress.line', { label: this.label, message: msg }));
		if (this.fillEl) {
			this.fillEl.parentElement?.toggleClass('is-indeterminate', pct === null);
			this.fillEl.style.width = pct === null ? '' : `${pct}%`;
		}
		// Status bar: the same words, without the chat title (e.g. "ChatGPT: 45 of 900 chats").
		const short = status ?? msg.split(': ')[0] ?? msg;
		const prefix = this.statusPrefix?.();
		this.statusEl?.setText(prefix ? t('progress.statusPrefixed', { prefix, status: short })
			: pct === null ? t('progress.status', { label: this.label, status: short })
			: t('progress.statusPercent', { label: this.label, status: short, percent: pct }));
	};

	/** A stop was asked for: the current chat finishes first. */
	stopping(): void {
		if (this.stopEl) {
			this.stopEl.disabled = true;
			this.stopEl.setText(t('progress.stopping'));
		}
		this.textEl?.setText(t('progress.stoppingLine', { label: this.label }));
	}

	finish(): void {
		this.notice?.hide();
		this.statusEl?.setText('');
	}
}
