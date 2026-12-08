// "Files to save": which downloaded files a sync keeps, for every provider (file-rules.ts).

import { Setting } from 'obsidian';
import { cleanFileRules, FILE_GROUPS, parseEndings, type FileGroup, type FileRules } from '../file-rules';
import { t, type TextKey } from '../i18n';
import type { PanelContext } from './fields';

/** Each group's name and description (written out, so the text check sees every key). */
const GROUP_TEXT: Record<FileGroup, { name: TextKey; desc: TextKey }> = {
	pictures: { name: 'settings.general.files.group.pictures.name', desc: 'settings.general.files.group.pictures.desc' },
	documents: { name: 'settings.general.files.group.documents.name', desc: 'settings.general.files.group.documents.desc' },
	text: { name: 'settings.general.files.group.text.name', desc: 'settings.general.files.group.text.desc' },
	media: { name: 'settings.general.files.group.media.name', desc: 'settings.general.files.group.media.desc' },
	archives: { name: 'settings.general.files.group.archives.name', desc: 'settings.general.files.group.archives.desc' },
	cad: { name: 'settings.general.files.group.cad.name', desc: 'settings.general.files.group.cad.desc' },
	other: { name: 'settings.general.files.group.other.name', desc: 'settings.general.files.group.other.desc' },
};

export function fileRulesSection(ctx: PanelContext, el: HTMLElement): void {
	const { plugin } = ctx;
	const s = plugin.settings;
	const rules = (): FileRules => (s.fileRules ??= {});
	const save = async (): Promise<void> => {
		// Nothing left out: no rules at all, as before this setting existed.
		const clean = cleanFileRules(s.fileRules);
		if (Object.keys(clean).length) s.fileRules = clean;
		else delete s.fileRules;
		await plugin.saveSettings();
	};

	new Setting(el).setName(t('settings.general.files.heading')).setHeading();
	new Setting(el).setDesc(t('settings.general.files.intro'));
	for (const group of FILE_GROUPS) {
		new Setting(el)
			.setName(t(GROUP_TEXT[group].name))
			.setDesc(t(GROUP_TEXT[group].desc))
			.addToggle((tg) =>
				tg.setValue(!(s.fileRules?.skipGroups ?? []).includes(group)).onChange(async (keep) => {
					const skip = new Set<FileGroup>(rules().skipGroups ?? []);
					if (keep) skip.delete(group);
					else skip.add(group);
					rules().skipGroups = FILE_GROUPS.filter((g) => skip.has(g));
					await save();
				}),
			);
	}
	new Setting(el)
		.setName(t('settings.general.files.endings.name'))
		.setDesc(t('settings.general.files.endings.desc'))
		.addText((tc) =>
			tc.setValue(s.fileRules?.skipEndings ?? '').onChange(async (v) => {
				rules().skipEndings = parseEndings(v).size ? v : '';
				await save();
			}),
		);
	new Setting(el)
		.setName(t('settings.general.files.maxMb.name'))
		.setDesc(t('settings.general.files.maxMb.desc'))
		.addText((tc) =>
			tc.setPlaceholder('0').setValue(String(s.fileRules?.maxMb ?? 0)).onChange(async (v) => {
				const n = Number(v.trim() || '0');
				if (!Number.isFinite(n) || n < 0) return;
				rules().maxMb = n;
				await save();
			}),
		);
}
