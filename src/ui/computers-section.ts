// General tab: which computer this is, and the other computers that sync this vault.

import { Setting } from 'obsidian';
import { when } from '../last-run';
import type { PanelContext } from './fields';
import { t } from '../i18n';
import { busyElsewhere } from '../computers/busy';
import { autoRunsOf, isAutoRuns } from '../settings';

export function computersSection(ctx: PanelContext, el: HTMLElement): void {
	const { plugin } = ctx;
	new Setting(el).setName(t('settings.computers.heading')).setHeading();
	const here = new Setting(el)
		.setName(t('settings.computers.here.name'))
		.setDesc(t('settings.computers.here.desc'));
	here.controlEl.createSpan({ cls: 'ccs-computer-name', text: plugin.computers.here });
	// This computer's own choice, kept in its own file (never in data.json): see settings.ts `AutoRuns`.
	new Setting(el)
		.setName(t('settings.computers.autoRuns.name'))
		.setDesc(t('settings.computers.autoRuns.desc'))
		.addDropdown((dd) =>
			dd
				.addOption('all', t('settings.computers.autoRuns.all'))
				.addOption('local', t('settings.computers.autoRuns.local'))
				.addOption('off', t('settings.computers.autoRuns.off'))
				.setValue(autoRunsOf(plugin.settings))
				.onChange(async (v) => {
					if (!isAutoRuns(v)) return;
					plugin.settings.autoRunsHere = v;
					await plugin.saveSettings();
					plugin.restartTimer();
					plugin.restartMemoryTimer();
				}),
		);
	// Chats this computer took over from notes that were in the vault without their history (adopt.ts).
	const adopted = Object.values(plugin.settings.lastRuns).filter((r) => !r.device && r.adopted);
	if (adopted.length) {
		const n = adopted.reduce((sum, r) => sum + (r.adopted ?? 0), 0);
		new Setting(el)
			.setName(t('settings.computers.adopted.name'))
			.setDesc(t('settings.computers.adopted.desc', { n: n.toLocaleString(), when: when(Math.max(...adopted.map((r) => r.at))) }));
	}
	const others = new Setting(el).setName(t('settings.computers.others.name')).setDesc(t('settings.computers.others.looking'));
	void Promise.all([plugin.computers.others(), plugin.computers.busyMarkers()]).then(([files, markers]) => {
		const syncing = new Set(markers.filter((m) => busyElsewhere(m, plugin.computers.here, Date.now())).map((m) => m.device));
		const names = new Map<string, string>();
		for (const f of files) if (f.computer && f.computer !== plugin.computers.here) {
			const seen = names.get(f.computer);
			if (!seen || f.savedAt > seen) names.set(f.computer, f.savedAt);
		}
		if (!names.size) {
			others.setDesc(t('settings.computers.others.none'));
			return;
		}
		others.setDesc('');
		const list = others.descEl.createEl('ul', { cls: 'ccs-computer-list' });
		for (const [name, at] of [...names].sort((a, b) => b[1].localeCompare(a[1]))) {
			const ms = Date.parse(at);
			const line = Number.isNaN(ms) ? name : t('settings.computers.others.lastSynced', { name, when: when(ms) });
			list.createEl('li', { text: syncing.has(name) ? t('settings.computers.others.syncing', { line }) : line });
		}
	});
}
