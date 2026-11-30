// General tab: which computer this is, and the other computers that sync this vault.

import { Setting } from 'obsidian';
import { when } from '../last-run';
import type { PanelContext } from './fields';
import { t } from '../i18n';

export function computersSection(ctx: PanelContext, el: HTMLElement): void {
	const { plugin } = ctx;
	new Setting(el).setName(t('settings.computers.heading')).setHeading();
	const here = new Setting(el)
		.setName(t('settings.computers.here.name'))
		.setDesc(t('settings.computers.here.desc'));
	here.controlEl.createSpan({ cls: 'ccs-computer-name', text: plugin.computers.here });
	const others = new Setting(el).setName(t('settings.computers.others.name')).setDesc(t('settings.computers.others.looking'));
	void plugin.computers.others().then((files) => {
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
			list.createEl('li', { text: Number.isNaN(ms) ? name : t('settings.computers.others.lastSynced', { name, when: when(ms) }) });
		}
	});
}
