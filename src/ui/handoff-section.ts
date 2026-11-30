// General tab: keeping the vault's Active Context note up to date (see handoff/).

import { Setting } from 'obsidian';
import { HANDOFF_ARCHIVE, HANDOFF_NOTE } from '../settings';
import { folderSetting, type PanelContext } from './fields';
import { t } from '../i18n';

/** A whole number field: bad input or a number below `min` is ignored. */
function numberSetting(el: HTMLElement, name: string, desc: string, get: () => number, set: (n: number) => void, save: () => Promise<void>, min: number): void {
	new Setting(el)
		.setName(name)
		.setDesc(desc)
		.addText((text) =>
			text.setValue(String(get())).onChange(async (v) => {
				const n = Number(v);
				if (!Number.isInteger(n) || n < min) return;
				set(n);
				await save();
			}),
		);
}

export function handoffSection(ctx: PanelContext, el: HTMLElement): void {
	const { plugin } = ctx;
	const h = plugin.settings.handoff;
	const save = () => plugin.saveSettings();

	new Setting(el).setName(t('handoff.heading')).setHeading();
	new Setting(el)
		.setName(t('handoff.enabled.name'))
		.setDesc(t('handoff.enabled.desc'))
		.addToggle((toggle) =>
			toggle.setValue(h.enabled).onChange(async (v) => {
				h.enabled = v;
				await save();
				ctx.refresh();
				if (v) void plugin.upkeepHandoff(false);
			}),
		);
	if (!h.enabled) return;
	folderSetting(
		ctx,
		el,
		t('handoff.folder.name'),
		t('handoff.folder.desc', { note: HANDOFF_NOTE, archive: HANDOFF_ARCHIVE }),
		() => h.folder,
		(p) => {
			// Another folder, another note: its daily pass and "Now" lines start fresh.
			if (p !== h.folder) {
				h.lastDaily = undefined;
				h.nowSeen = {};
			}
			h.folder = p;
		},
	);
	numberSetting(el, t('handoff.liveHours.name'), t('handoff.liveHours.desc'), () => h.liveHours, (n) => (h.liveHours = n), save, 1);
	numberSetting(el, t('handoff.keepDays.name'), t('handoff.keepDays.desc'), () => h.keepDays, (n) => (h.keepDays = n), save, 1);
	numberSetting(el, t('handoff.staleDays.name'), t('handoff.staleDays.desc'), () => h.staleDays, (n) => (h.staleDays = n), save, 0);
	new Setting(el)
		.setName(t('handoff.updateNow.name'))
		.setDesc(t('handoff.updateNow.desc', { daily: h.lastDaily ? t('handoff.updateNow.lastRan', { date: h.lastDaily }) : t('handoff.updateNow.notRun'), note: HANDOFF_NOTE }))
		.addButton((b) =>
			b.setButtonText(t('handoff.updateNow.button')).onClick(async () => {
				await plugin.upkeepHandoff(true);
				ctx.refresh();
			}),
		);
}
