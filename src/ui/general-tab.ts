// Settings that apply to every account.

import { Setting } from 'obsidian';
import { folderExists, layoutMoves, layoutRoot } from '../desktop/layout';
import { formatClock, reindexText } from '../main';
import { ConfirmModal } from './modals';
import { DEFAULT_SETTINGS, MIN_DELAY_SECONDS, MIN_INTERVAL_MINUTES } from '../settings';
import { allRawMoves } from '../raw-move';
import { setPromptBox } from '../prompt-box';
import { rawFolderSetting, rawMoveRow, type PanelContext } from './fields';
import type { EditedPolicy } from '../versions';
import { remoteSection } from './remote-section';
import { computersSection } from './computers-section';
import { handoffSection } from './handoff-section';
import { fileRulesSection } from './file-rules-section';
import { t } from '../i18n';

export function generalTab(ctx: PanelContext, el: HTMLElement): void {
	const { plugin } = ctx;
	const s = plugin.settings;
	const d = s.desktop;
	const save = () => plugin.saveSettings();

	new Setting(el).setName(t('settings.general.sync.heading')).setHeading();
	new Setting(el)
		.setName(t('settings.general.sync.maxChats.name'))
		.setDesc(t('settings.general.sync.maxChats.desc'))
		.addText((tc) =>
			tc.setValue(String(s.maxChatsPerRun)).onChange(async (v) => {
				const n = Number(v);
				if (!Number.isInteger(n) || n < 0) return;
				s.maxChatsPerRun = n;
				await save();
			}),
		);
	new Setting(el)
		.setName(t('settings.general.sync.delay.name'))
		.setDesc(t('settings.general.sync.delay.desc', { min: MIN_DELAY_SECONDS }))
		.addText((tc) =>
			tc.setValue(String(s.delaySeconds)).onChange(async (v) => {
				const n = Number(v);
				if (!Number.isFinite(n) || n < MIN_DELAY_SECONDS) return;
				s.delaySeconds = n;
				await save();
			}),
		);
	new Setting(el)
		.setName(t('settings.general.sync.onStartup.name'))
		.setDesc(t('settings.general.sync.onStartup.desc'))
		.addToggle((tg) =>
			tg.setValue(s.syncOnStartup).onChange(async (v) => {
				s.syncOnStartup = v;
				await save();
			}),
		);
	new Setting(el)
		.setName(t('settings.general.sync.interval.name'))
		.setDesc(t('settings.general.sync.interval.desc', { min: MIN_INTERVAL_MINUTES }))
		.addText((tc) =>
			tc.setValue(String(s.intervalMinutes)).onChange(async (v) => {
				const n = Number(v);
				if (!Number.isInteger(n) || (n !== 0 && n < MIN_INTERVAL_MINUTES)) return;
				s.intervalMinutes = n;
				await save();
				plugin.restartTimer();
			}),
		);

	computersSection(ctx, el);
	remoteSection(ctx, el);
	handoffSection(ctx, el);

	new Setting(el).setName(t('settings.general.notes.heading')).setHeading();
	new Setting(el)
		.setName(t('settings.general.notes.edited.name'))
		.setDesc(t('settings.general.notes.edited.desc'))
		.addDropdown((dd) =>
			dd
				.addOption('copy', t('settings.general.notes.edited.copy'))
				.addOption('keep', t('settings.general.notes.edited.keep'))
				.addOption('overwrite', t('settings.general.notes.edited.overwrite'))
				.setValue(s.editedNotes)
				.onChange(async (v) => {
					s.editedNotes = v as EditedPolicy;
					await save();
				}),
		);

	new Setting(el)
		.setName(t('settings.general.notes.promptBox.name'))
		.setDesc(t('settings.general.notes.promptBox.desc'))
		.addToggle((tg) =>
			tg.setValue(s.promptBox).onChange(async (on) => {
				s.promptBox = on;
				setPromptBox(on);
				await save();
				void plugin.applyPromptBoxToNotes();
			}),
		);

	fileRulesSection(ctx, el);

	new Setting(el).setName(t('settings.general.raw.heading')).setHeading();
	const raw = el.createDiv();
	rawFolderSetting(ctx, raw, {
		name: t('settings.general.raw.folder.name'),
		what: t('settings.general.raw.folder.what'),
		partner: t('settings.general.raw.folder.partner'),
		placeholder: t('settings.general.raw.folder.placeholder'),
		resetTo: DEFAULT_SETTINGS.rawRoot,
		standalone: true,
		toggle: { get: () => s.rawRootOn, set: (on) => (s.rawRootOn = on) },
		get: () => s.rawRoot || undefined,
		set: (p) => (s.rawRoot = p ?? ''),
		describe: (where, on) => !on
			? t('settings.general.raw.folder.off')
			: where
				? t('settings.general.raw.folder.on', { example: `${where}/${s.claude[0]!.web.chatFolder}/Recent` })
				: t('settings.general.raw.folder.empty'),
	});
	rawMoveRow(ctx, raw, () => allRawMoves(ctx.app, s), 'raw file');

	new Setting(el).setName(t('settings.general.desktop.heading')).setHeading();
	new Setting(el)
		.setName(t('settings.general.desktop.subfolders.name'))
		.setDesc(t('settings.general.desktop.subfolders.desc'))
		.addToggle((tg) =>
			tg.setValue(d.projectSubfolders).onChange(async (v) => {
				d.projectSubfolders = v;
				await save();
			}),
		);
	new Setting(el)
		.setName(t('settings.general.desktop.quiet.name'))
		.setDesc(t('settings.general.desktop.quiet.desc'))
		.addText((tc) =>
			tc.setValue(String(d.quietMinutes)).onChange(async (v) => {
				const n = Number(v);
				if (!Number.isInteger(n) || n < 0 || n > 1440) return;
				d.quietMinutes = n;
				await save();
			}),
		);
	new Setting(el)
		.setName(t('settings.general.desktop.keepRaw.name'))
		.setDesc(t('settings.general.desktop.keepRaw.desc'))
		.addToggle((tg) =>
			tg.setValue(d.keepRaw).onChange(async (v) => {
				d.keepRaw = v;
				await save();
			}),
		);
	new Setting(el)
		.setName(t('settings.general.desktop.helpers.name'))
		.setDesc(t('settings.general.desktop.helpers.desc'))
		.addToggle((tg) =>
			tg.setValue(d.includeSubagents).onChange(async (v) => {
				d.includeSubagents = v;
				// Look at skipped helper sessions again.
				for (const a of [...s.claude, ...s.chatgpt]) a.desktop.ignored = {};
				await save();
			}),
		);
	new Setting(el)
		.setName(t('settings.general.desktop.saveFiles.name'))
		.setDesc(t('settings.general.desktop.saveFiles.desc'))
		.addToggle((tg) =>
			tg.setValue(d.saveFiles).onChange(async (v) => {
				d.saveFiles = v;
				await save();
			}),
		);
	new Setting(el)
		.setName(t('settings.general.desktop.toolPictures.name'))
		.setDesc(t('settings.general.desktop.toolPictures.desc'))
		.addToggle((tg) =>
			tg.setValue(d.toolPictures).onChange(async (v) => {
				d.toolPictures = v;
				await save();
			}),
		);

	new Setting(el).setName(t('settings.general.index.heading')).setHeading();
	const last = plugin.lastReindex;
	const reindex = new Setting(el)
		.setName(t('settings.general.index.refresh.name'))
		.setDesc(last
			? t('settings.general.index.refresh.last', { result: reindexText(last), time: formatClock(last.at) })
			: t('settings.general.index.refresh.desc'))
		.addButton((b) =>
			b.setButtonText(t('settings.general.index.refresh.button')).onClick(async () => {
				b.setDisabled(true).setButtonText(t('settings.general.index.refresh.running'));
				await plugin.refreshIndexNow();
				ctx.refresh();
			}),
		);
	reindex.descEl.toggleClass('ccs-result', !!last);
	const asked = s.redrawAll;
	new Setting(el)
		.setName(t('settings.general.index.redraw.name'))
		.setDesc(t('settings.general.index.redraw.desc') + (asked ? ` ${t('settings.general.index.redraw.asked', { time: new Date(asked).toLocaleString() })}` : ''))
		.addButton((b) =>
			b.setButtonText(t('settings.general.index.redraw.button')).onClick(async () => {
				b.setDisabled(true);
				await plugin.redrawAllNotes();
				ctx.refresh();
			}),
		);
	new Setting(el)
		.setName(t('settings.general.index.merge.name'))
		.setDesc(t('settings.general.index.merge.desc'))
		.addButton((b) => b.setButtonText(t('settings.general.index.merge.button')).onClick(() => plugin.openMergePreview()));

	const moves = layoutMoves(s, folderExists(ctx.app));
	if (!moves.length) return;
	const root = layoutRoot(s.claude[0]!.web.chatFolder);
	const short = (p: string) => (root && p.startsWith(`${root}/`) ? p.slice(root.length + 1) : p);
	// A folder two settings shared (older versions' "Code") moves once; the second only switches its setting.
	const shown = moves.filter((m, i) => moves.findIndex((x) => x.from === m.from) === i);
	new Setting(el).setName(t('settings.general.layout.heading')).setHeading();
	const layout = new Setting(el)
		.setName(t('settings.general.layout.move.name'))
		.setDesc(createFragment((f) => {
			f.appendText(root ? t('settings.general.layout.move.intro', { root }) : t('settings.general.layout.move.introVault'));
			const list = f.createEl('ul', { cls: 'ccs-move-list' });
			for (const m of shown) {
				const li = list.createEl('li');
				li.createSpan({ cls: 'ccs-move-label', text: `${m.label}: ` });
				li.createEl('code', { text: short(m.from) });
				li.appendText(' → ');
				li.createEl('code', { text: short(m.to) });
			}
			f.appendText(t('settings.general.layout.move.outro'));
		}))
		.addButton((b) =>
			b.setButtonText(t('settings.general.layout.move.button')).setWarning().onClick(() => {
				new ConfirmModal(
					ctx.app,
					t('settings.general.layout.confirm.title'),
					t('settings.general.layout.confirm.body', { count: shown.length }),
					t('settings.general.layout.confirm.action'),
					async () => {
						await plugin.moveToAppLayout();
						ctx.refresh();
					},
				).open();
			}),
		);
	layout.settingEl.addClass('ccs-layout-move');
}
