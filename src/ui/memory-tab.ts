// The Memory tab: which AI's memories are saved, where, and how often. Every source is off
// until you turn it on.

import { Setting } from 'obsidian';
import { computerName } from '../computer';
import { claudeHome, codexHome, nodeDesktopFs } from '../desktop/scan';
import { MEMORY, lastRunLine, when } from '../last-run';
import { anyMemoryEnabled } from '../memory/sync';
import { MIN_INTERVAL_MINUTES } from '../settings';
import { bindSyncButton, folderSetting, type PanelContext } from './fields';
import { t } from '../i18n';

export function memoryTab(ctx: PanelContext, el: HTMLElement): void {
	const { plugin } = ctx;
	const m = plugin.settings.memory;
	const save = () => plugin.saveSettings();
	const fs = nodeDesktopFs();

	if (!fs) {
		new Setting(el).setName(t('settings.memory.name')).setDesc(t('settings.memory.desktopOnly'));
		return;
	}

	const anyOn = anyMemoryEnabled(plugin);
	const top = new Setting(el)
		.setName(t('settings.memory.name'))
		.setDesc(t('settings.memory.intro'));
	top.settingEl.addClass('ccs-primary-row');
	if (anyOn) {
		lastRunLine(top.infoEl, plugin.settings.lastRuns[MEMORY]);
		top.addButton((b) =>
			bindSyncButton(ctx, b.setButtonText(t('settings.memory.syncNow')).setCta().buttonEl, () => plugin.isSyncingMemory(), () => void plugin.syncMemory('manual').then(ctx.refresh)),
		);
	}

	folderSetting(ctx, el, t('settings.memory.folder.name'), t('settings.memory.folder.desc'), () => m.folder, (p) => (m.folder = p));

	const account = computerName();
	new Setting(el).setName(t('settings.memory.local.heading')).setDesc(t('settings.memory.local.desc', { account })).setHeading();

	const source = (name: string, key: 'codexLocal' | 'claudeCodeLocal', provider: string, reads: string) => {
		const state = m.states[`${provider}/${account}`];
		const last = state ? t('settings.memory.lastSnapshotFiles', { when: when(Date.parse(state.synced)), count: state.files, n: state.files.toLocaleString() }) : '';
		new Setting(el)
			.setName(name)
			.setDesc(`${reads}${last}`)
			.addToggle((toggle) =>
				toggle.setValue(m[key]).onChange(async (v) => {
					m[key] = v;
					await save();
					ctx.refresh(); // shows or hides Sync now
				}),
			);
	};
	source('Codex', 'codexLocal', 'Codex', t('settings.memory.codex.reads', { folder: codexHome(fs) }));
	source('Claude Code', 'claudeCodeLocal', 'Claude Code', t('settings.memory.claudeCode.reads', { folder: claudeHome(fs) }));

	new Setting(el).setName(t('settings.memory.web.heading')).setDesc(t('settings.memory.web.desc')).setHeading();
	for (const acc of plugin.settings.claude) {
		const state = m.states[`Claude/${acc.label}`];
		const last = state ? t('settings.memory.lastSnapshotFiles', { when: when(Date.parse(state.synced)), count: state.files, n: state.files.toLocaleString() }) : '';
		new Setting(el)
			.setName(plugin.settings.claude.length > 1 ? `Claude (${acc.label})` : 'Claude')
			.setDesc(t('settings.memory.claude.desc', { account: acc.label, last }))
			.addToggle((toggle) =>
				toggle.setValue(m.claudeWeb[acc.id] === true).onChange(async (v) => {
					m.claudeWeb[acc.id] = v;
					await save();
					ctx.refresh();
				}),
			);
	}
	for (const acc of plugin.settings.chatgpt) {
		const state = m.states[`ChatGPT/${acc.label}`];
		const last = state ? t('settings.memory.lastSnapshot', { when: when(Date.parse(state.synced)) }) : '';
		new Setting(el)
			.setName(plugin.settings.chatgpt.length > 1 ? `ChatGPT (${acc.label})` : 'ChatGPT')
			.setDesc(t('settings.memory.chatgpt.desc', { account: acc.label, last }))
			.addToggle((toggle) =>
				toggle.setValue(m.chatgptWeb[acc.id] === true).onChange(async (v) => {
					m.chatgptWeb[acc.id] = v;
					await save();
					ctx.refresh();
				}),
			);
	}

	for (const acc of plugin.settings.lumo) {
		const state = m.states[`Lumo/${acc.label}`];
		const last = state ? t('settings.memory.lastSnapshot', { when: when(Date.parse(state.synced)) }) : '';
		new Setting(el)
			.setName(plugin.settings.lumo.length > 1 ? `Lumo (${acc.label})` : 'Lumo')
			.setDesc(t('settings.memory.lumo.desc', { account: acc.label, last }))
			.addToggle((toggle) =>
				toggle.setValue(m.lumoWeb?.[acc.id] === true).onChange(async (v) => {
					m.lumoWeb = { ...(m.lumoWeb ?? {}), [acc.id]: v };
					await save();
					ctx.refresh();
				}),
			);
	}

	for (const acc of plugin.settings.gemini) {
		const state = m.states[`Gemini/${acc.label}`];
		const last = state ? t('settings.memory.lastSnapshot', { when: when(Date.parse(state.synced)) }) : '';
		new Setting(el)
			.setName(plugin.settings.gemini.length > 1 ? `Gemini (${acc.label})` : 'Gemini')
			.setDesc(t('settings.memory.gemini.desc', { account: acc.label, last }))
			.addToggle((toggle) =>
				toggle.setValue(m.geminiWeb?.[acc.id] === true).onChange(async (v) => {
					m.geminiWeb = { ...(m.geminiWeb ?? {}), [acc.id]: v };
					await save();
					ctx.refresh();
				}),
			);
	}

	new Setting(el).setName(t('settings.memory.schedule.heading')).setHeading();
	new Setting(el)
		.setName(t('settings.memory.schedule.interval.name'))
		.setDesc(t('settings.memory.schedule.interval.desc', { min: MIN_INTERVAL_MINUTES }))
		.addText((field) =>
			field.setValue(String(m.intervalMinutes)).onChange(async (v) => {
				const n = Number(v);
				if (!Number.isInteger(n) || (n !== 0 && n < MIN_INTERVAL_MINUTES)) return;
				m.intervalMinutes = n;
				await save();
				plugin.restartMemoryTimer();
			}),
		);

	new Setting(el).setName(t('settings.memory.privacy.heading')).setHeading();
	new Setting(el)
		.setName(t('settings.memory.privacy.filter.name'))
		.setDesc(t('settings.memory.privacy.filter.desc'))
		.addToggle((toggle) =>
			toggle.setValue(m.redact).onChange(async (v) => {
				m.redact = v;
				await save();
			}),
		);

	new Setting(el)
		.setName(t('settings.memory.whatIsSaved.name'))
		.setDesc(t('settings.memory.whatIsSaved.desc'));
}
