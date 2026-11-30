// The Hermes tab: where the chats go, and one row per Hermes profile with its own switch.
// Profiles whose state.db is gone are listed apart at the bottom: still switchable, never removed
// without you, and removing one never touches its notes in the vault.

import { setIcon, Setting } from 'obsidian';
import type { HermesProfile } from '../hermes/types';
import {
	addFoundProfiles, discoverProfiles, newProfile, nodeFs, profileGone, profileId, refreshProfiles, refreshSummary, removeProfile, uniqueLabel, type ProfileGone,
} from '../hermes/profiles';
import { homeFolder, isPrivatePath, nodeRequire } from '../hermes/reader';
import { expandHome, hostPlatform } from '../platform';
import { hermesIcon } from './icons';
import { HERMES, lastRunLine } from '../last-run';
import { advanced, bindSyncButton, type PanelContext } from './fields';
import { chatFolderSetting } from './chat-folder';
import { ConfirmModal, NameModal } from './modals';
import { appendText, t } from '../i18n';

// Kept between redraws (every switch redraws the tab), so the last Refresh result and the
// "New" tags stay until the next Refresh or until Obsidian restarts.
let lastRefresh: { text: string; time: string } | null = null;
const freshIds = new Set<string>();

/** Long enough to see "Refreshing…": the scan itself takes a few milliseconds. */
const MIN_REFRESH_MS = 400;

export function hermesTab(ctx: PanelContext, el: HTMLElement): void {
	const h = ctx.plugin.settings.hermes;
	const save = () => ctx.plugin.saveSettings();

	if (!nodeRequire()) {
		new Setting(el).setName(t('settings.hermes.name')).setDesc(t('settings.hermes.desktopOnly'));
		return;
	}

	const total = h.profiles.reduce((n, p) => n + Object.keys(p.index).length, 0);
	const top = new Setting(el)
		.setName('')
		.setDesc(t('settings.hermes.intro', { count: total, n: total.toLocaleString() }));
	top.settingEl.addClass('ccs-primary-row');
	top.nameEl.addClass('ccs-name-with-icon');
	hermesIcon(top.nameEl);
	top.nameEl.createSpan({ text: t('settings.hermes.name') });
	if (h.profiles.some((p) => p.enabled)) {
		lastRunLine(top.infoEl, ctx.plugin.settings.lastRuns[HERMES]);
		top.addButton((b) =>
			bindSyncButton(ctx, b.setButtonText(t('settings.hermes.syncNow')).setCta().buttonEl, () => ctx.plugin.isSyncingHermes(), () => void ctx.plugin.syncHermes('manual').then(ctx.refresh)),
		);
	}

	chatFolderSetting(ctx, el, t('settings.hermes.folder.name'), t('settings.hermes.folder.desc'), { kind: 'hermes' });

	profileList(ctx, el);

	const more = advanced(ctx, el, 'hermes');
	new Setting(more)
		.setName('Python') // i18n-ignore: product name
		.setDesc(t('settings.hermes.python.desc'))
		.addText((field) =>
			field.setPlaceholder(hostPlatform() === 'win32' ? 'D:/AI/Hermes/tools/python-…/python.exe' : '/usr/bin/python3').setValue(h.pythonPath).onChange(async (v) => {
				h.pythonPath = v.trim();
				await save();
			}),
		);
	new Setting(more)
		.setName(t('settings.hermes.howItReads.name'))
		.setDesc(t('settings.hermes.howItReads.desc'));
}

const sessionsOf = (p: HermesProfile): number => Object.keys(p.index).length;

const GONE_TEXT: Record<ProfileGone, () => string> = {
	folder: () => t('settings.hermes.gone.folder'),
	database: () => t('settings.hermes.gone.database'),
};

const clock = (d: Date): string => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

/** The profiles: found ones first, then the ones whose state.db is gone. */
function profileList(ctx: PanelContext, el: HTMLElement): void {
	const h = ctx.plugin.settings.hermes;
	const save = () => ctx.plugin.saveSettings();
	const fs = nodeFs();

	// The first visit finds what is there, the same way Refresh does.
	if (!h.profiles.length && addFoundProfiles(h.profiles, discoverProfiles())) void save();

	const head = new Setting(el).setName(t('settings.hermes.profiles.heading')).setHeading();
	head.settingEl.addClass('ccs-hermes-profiles-head');
	const status = head.descEl.createSpan({ cls: 'ccs-hermes-refresh-status', attr: { 'aria-live': 'polite' } });
	if (lastRefresh) status.setText(t('settings.hermes.profiles.checkedAt', { summary: lastRefresh.text, time: lastRefresh.time }));
	head.addButton((b) => b.setButtonText(t('settings.hermes.profiles.addByPath.button')).setTooltip(t('settings.hermes.profiles.addByPath.tooltip')).onClick(() => addByPath(ctx)));
	head.addButton((b) => {
		const button = b.buttonEl;
		button.addClass('ccs-hermes-refresh');
		b.setTooltip(t('settings.hermes.profiles.refresh.tooltip'));
		const icon = button.createSpan({ cls: 'ccs-glyph', attr: { 'aria-hidden': 'true' } });
		setIcon(icon, 'refresh-cw');
		const text = button.createSpan({ text: t('settings.hermes.profiles.refresh.button') });
		b.onClick(async () => {
			if (button.disabled) return;
			button.disabled = true;
			button.addClass('is-busy');
			text.setText(t('settings.hermes.profiles.refresh.busy'));
			status.setText(t('settings.hermes.profiles.refresh.looking'));
			const started = Date.now();
			// Let "Refreshing…" paint before the folder scan, which blocks while it runs.
			await new Promise((r) => window.setTimeout(r, 0));
			const r = refreshProfiles(h.profiles, discoverProfiles(), fs);
			freshIds.clear();
			for (const p of r.added) freshIds.add(p.id);
			if (r.added.length) await save();
			lastRefresh = { text: refreshSummary(r), time: clock(new Date()) };
			await new Promise((res) => window.setTimeout(res, Math.max(0, MIN_REFRESH_MS - (Date.now() - started))));
			ctx.refresh();
		});
	});

	const gone = new Map<HermesProfile, ProfileGone>();
	for (const p of h.profiles) {
		const why = profileGone(p, fs);
		if (why) gone.set(p, why);
	}
	const found = h.profiles.filter((p) => !gone.has(p));

	if (!found.length) {
		new Setting(el).setDesc(gone.size
			? t('settings.hermes.profiles.allGone')
			: t('settings.hermes.profiles.none'));
	}

	for (const profile of found) {
		const row = new Setting(el)
			.setName(profile.label)
			.setDesc(t('settings.hermes.profile.desc', { path: profile.path, count: sessionsOf(profile), n: sessionsOf(profile).toLocaleString() }))
			.addToggle((toggle) =>
				toggle.setValue(profile.enabled).onChange(async (v) => {
					profile.enabled = v;
					await save();
					ctx.refresh();
				}),
			);
		if (freshIds.has(profile.id)) row.nameEl.createSpan({ cls: 'ccs-picker-tag is-new', text: t('settings.hermes.profile.new') });
		if (profile.enabled) {
			row.addButton((b) =>
				bindSyncButton(ctx, b.setButtonText(t('settings.hermes.profile.sync')).buttonEl, () => ctx.plugin.isSyncingHermes(profile.id), () => void ctx.plugin.syncHermes('manual', profile.id).then(ctx.refresh)),
			);
		}
		if (!sessionsOf(profile)) {
			row.addExtraButton((b) =>
				b.setIcon('trash-2').setTooltip(t('settings.hermes.profile.forget.tooltip')).onClick(async () => {
					removeProfile(h.profiles, profile);
					freshIds.delete(profile.id);
					await save();
					ctx.refresh();
				}),
			);
		}
	}

	if (gone.size) missingProfiles(ctx, el, gone);
}

/**
 * Profiles whose state.db is gone, at the bottom. They keep their switch (on = synced again as
 * soon as they are back) and get a Remove button; nothing here deletes a file anywhere.
 */
function missingProfiles(ctx: PanelContext, el: HTMLElement, gone: Map<HermesProfile, ProfileGone>): void {
	const h = ctx.plugin.settings.hermes;
	const save = () => ctx.plugin.saveSettings();
	const head = new Setting(el)
		.setName(t('settings.hermes.missing.heading'))
		.setDesc(t('settings.hermes.missing.desc'))
		.setHeading();
	head.settingEl.addClass('ccs-hermes-missing-head');

	for (const [profile, why] of gone) {
		const saved = sessionsOf(profile);
		const row = new Setting(el).setName(profile.label);
		row.settingEl.addClass('ccs-hermes-missing');
		const whyEl = createSpan({ cls: 'ccs-hermes-missing-why', text: GONE_TEXT[why]() });
		appendText(row.descEl, 'settings.hermes.missing.row', { path: profile.path, why: whyEl, count: saved, n: saved.toLocaleString() });
		row.addToggle((toggle) =>
			toggle
				.setTooltip(profile.enabled ? t('settings.hermes.missing.toggle.on') : t('settings.hermes.missing.toggle.off'))
				.setValue(profile.enabled)
				.onChange(async (v) => {
					profile.enabled = v;
					await save();
					ctx.refresh();
				}),
		);
		row.addButton((b) =>
			b.setButtonText(t('settings.hermes.missing.remove.button')).setTooltip(t('settings.hermes.missing.remove.tooltip')).onClick(() => {
				const remove = async () => {
					removeProfile(h.profiles, profile);
					await save();
					ctx.refresh();
				};
				if (!saved) {
					void remove();
					return;
				}
				new ConfirmModal(
					ctx.app,
					t('settings.hermes.missing.confirm.title', { profile: profile.label }),
					t('settings.hermes.missing.confirm.body', { count: saved, n: saved.toLocaleString(), folder: h.folder }),
					t('settings.hermes.missing.remove.button'),
					remove,
				).open();
			}),
		);
	}
}

function addByPath(ctx: PanelContext): void {
	const h = ctx.plugin.settings.hermes;
	// "~" is the home folder, as a shell on macOS or Linux reads it.
	const folderOf = (typed: string) => expandHome(typed, homeFolder()).replace(/[\\/]state\.db$/i, '');
	new NameModal(ctx.app, {
		title: t('settings.hermes.add.title'),
		hint: t('settings.hermes.add.hint', { example: hostPlatform() === 'win32' ? 'D:/AI/Hermes/profiles/coder' : '~/.hermes/profiles/coder' }),
		action: t('settings.hermes.add.action'),
		problem: (p) => {
			const path = folderOf(p);
			if (!path) return t('settings.hermes.add.problem.empty');
			if (isPrivatePath(path)) return t('settings.hermes.add.problem.private');
			if (h.profiles.some((x) => x.id === profileId(path))) return t('settings.hermes.add.problem.duplicate');
			return null;
		},
		submit: async (p) => {
			const path = folderOf(p);
			const name = path.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop() || 'Hermes';
			h.profiles.push(newProfile(uniqueLabel(h.profiles, name), path));
			await ctx.plugin.saveSettings();
			ctx.refresh();
		},
	}).open();
}
