// Small pieces shared by the settings panels.

import { Notice, setIcon, Setting, type App, type TextComponent } from 'obsidian';
import type AIChatBridge from '../main';
import type { Provider } from '../login';
import type { AnyAccount } from '../accounts';
import type { ChatgptAccount, ClaudeAccount } from '../settings';
import { browseForVaultFolder, browseMessage } from '../folder-dialog';
import { FolderSuggest } from '../folder-suggest';
import type { ProjectCatalog } from '../project-catalog';
import { cleanFolder } from '../settings';
import { defaultProjectFolder, NO_PROJECT, plainFolder } from '../select';
import { projectPicker } from './project-picker';
import { masterRaw, projectRawDefault, type RawMove } from '../raw-folders';
import { moveRawFiles } from '../raw-move';
import { ConfirmModal } from './modals';
import { t } from '../i18n';

export interface PanelContext {
	app: App;
	plugin: AIChatBridge;
	/** Draws the settings again, staying where you are. */
	refresh: () => void;
	openAccount: (provider: Provider, account: AnyAccount) => void;
	/** Switches to the Hermes tab. */
	openHermes: () => void;
	/** Collapsible sections that are open, so a redraw leaves them open. */
	openSections: Set<string>;
}

/**
 * Makes a Sync button follow the running sync: "Stop" while `mine` is the one syncing,
 * greyed out while another sync runs, and back to `idle` when nothing runs.
 */
export function bindSyncButton(ctx: PanelContext, button: HTMLButtonElement, mine: () => boolean, start: () => void, idle = button.getText()): void {
	const { plugin } = ctx;
	const cta = button.hasClass('mod-cta');
	const draw = () => {
		const running = plugin.syncing;
		const stoppable = running && mine();
		button.setText(stoppable ? (plugin.stopping ? t('settings.fields.sync.stopping') : t('settings.fields.sync.stop')) : idle);
		button.toggleClass('mod-warning', stoppable);
		button.toggleClass('mod-cta', cta && !stoppable);
		button.disabled = (running && !stoppable) || (stoppable && plugin.stopping);
		if (running && !stoppable) button.setAttr('title', t('settings.fields.sync.otherRunning'));
		else if (stoppable) button.setAttr('title', t('settings.fields.sync.stopHint'));
		else button.removeAttribute('title');
	};
	const off = plugin.onBusyChange(() => {
		if (!button.isConnected) {
			off();
			return;
		}
		draw();
	});
	button.addEventListener('click', () => {
		if (plugin.syncing && mine()) plugin.requestStop();
		else if (!plugin.syncing) start();
	});
	draw();
}

export const count =(n: number, noun: string): string => `${n.toLocaleString()} ${noun}${n === 1 ? '' : 's'}`;

/** Fired (bubbling) when a folder setting was committed, so the "move saved files" row recounts. */
export const FOLDERS_CHANGED = 'ccs-folders-changed';
export const foldersChanged = (from: HTMLElement): boolean => from.dispatchEvent(new CustomEvent(FOLDERS_CHANGED, { bubbles: true }));

export function folderSetting(ctx: PanelContext, el: HTMLElement, name: string, desc: string, get: () => string, setter: ((p: string) => void) | { commit: (p: string) => Promise<void> }): void {
	const commit = typeof setter === 'function' ? undefined : setter.commit;
	let text: TextComponent | null = null;
	let committing = false;
	const save = async (v: string) => {
		const p = cleanFolder(v);
		if (commit) {
			if (committing) return;
			committing = true;
			try {
				if (p && p !== get()) await commit(p);
			} finally {
				committing = false;
				text?.setValue(get());
				foldersChanged(el);
			}
			return;
		}
		if (p && typeof setter === 'function') {
			setter(p);
			await ctx.plugin.saveSettings();
		}
	};
	new Setting(el)
		.setName(name)
		.setDesc(desc)
		.addText((tc) => {
			text = tc;
			tc.setPlaceholder(t('settings.fields.folder.placeholder')).setValue(get());
			if (commit) {
				tc.inputEl.addEventListener('change', () => void save(tc.getValue()));
				tc.inputEl.addEventListener('keydown', (e) => {
					if (e.key === 'Enter' && !e.defaultPrevented) tc.inputEl.blur();
				});
			} else {
				tc.onChange(save);
				tc.inputEl.addEventListener('change', () => foldersChanged(tc.inputEl));
			}
			new FolderSuggest(ctx.app, tc.inputEl, (path) => void save(path).then(() => {
				if (!commit) foldersChanged(tc.inputEl);
			}));
		})
		.addButton((b) =>
			b
				.setButtonText(t('settings.fields.browse.button'))
				.setTooltip(t('settings.fields.browse.tooltip'))
				.onClick(async () => {
					const r = browseForVaultFolder(ctx.app, get(), t('settings.fields.browse.title', { name: name.toLowerCase() }));
					if (!r.ok) {
						const msg = browseMessage(r.reason);
						if (msg) new Notice(msg, 8000);
						return;
					}
					text?.setValue(r.path);
					await save(r.path);
					if (!commit) foldersChanged(el);
				}),
		);
}

export interface RawFolderOptions {
	/** E.g. "JSON folder". */
	name: string;
	/** What lands there, for the description, e.g. "the raw .json of each chat". */
	what: string;
	/** The transcript folder above, for the description, e.g. "chat folder". */
	partner: string;
	get: () => string | undefined;
	set: (path: string | undefined) => void;
	/** Mirrors project or app subfolders (all but Gemini and AI Studio). */
	mirrors?: boolean;
	/** Replaces the description (the master raw folder under General). */
	describe?: (where: string | undefined, on: boolean) => string;
	/** Greyed text while empty; default: where the raw files go then. */
	placeholder?: string;
	/** The value the reset button restores; default empty. */
	resetTo?: string;
	/** A setting of its own, not drawn indented under a transcript folder. */
	standalone?: boolean;
	/** An on/off switch at the end of the row; while off, the field and its buttons are hidden. */
	toggle?: { get: () => boolean; set: (on: boolean) => void };
}

/**
 * The JSON folder that goes with a transcript folder, drawn right under it. Empty = next to the
 * transcripts (the greyed placeholder says so), so nothing changes until you choose one.
 */
export function rawFolderSetting(ctx: PanelContext, el: HTMLElement, o: RawFolderOptions): void {
	// One raw files folder (General) is on: it decides alone, so the per-account fields go away.
	if (!o.standalone && masterRaw(ctx.plugin.settings) !== undefined) return;
	let text: TextComponent | null = null;
	let reset: HTMLElement | null = null;
	const row = new Setting(el).setName(o.name);
	row.settingEl.addClass('ccs-raw-folder');
	if (!o.standalone) row.settingEl.addClass('ccs-sub-setting');
	else {
		// Long text: under the name, field and buttons, full width.
		row.settingEl.addClass('ccs-desc-below');
		row.settingEl.appendChild(row.descEl);
	}
	const describe = (problem?: string) => {
		row.descEl.empty();
		if (problem) {
			row.descEl.createSpan({ cls: 'ccs-raw-folder-error', text: problem });
			return;
		}
		const where = o.get();
		const on = o.toggle ? o.toggle.get() : true;
		const parts = { what: o.what, partner: o.partner };
		row.descEl.setText(o.describe ? o.describe(where, on) : where
			? (o.mirrors ? t('settings.fields.rawFolder.descSetMirrors', parts) : t('settings.fields.rawFolder.descSet', parts))
			: t('settings.fields.rawFolder.descEmpty', parts));
		if (on && where && !ctx.app.vault.getFolderByPath(where)) row.descEl.createDiv({ cls: 'ccs-raw-folder-new', text: t('settings.fields.rawFolder.newFolder') });
	};
	const commit = async (value: string) => {
		const typed = value.trim();
		const path = cleanFolder(typed);
		if (typed && !path) {
			text?.inputEl.addClass('is-invalid');
			text?.inputEl.setAttr('aria-invalid', 'true');
			describe(t('settings.fields.rawFolder.invalid', { configDir: ctx.app.vault.configDir }));
			return; // keep the last good folder
		}
		text?.inputEl.removeClass('is-invalid');
		text?.inputEl.setAttr('aria-invalid', 'false');
		o.set(path ?? undefined);
		if (text && text.getValue() !== (path ?? '')) text.setValue(path ?? '');
		reset?.toggleClass('ccs-invisible', (path ?? '') === (o.resetTo ?? ''));
		describe();
		await ctx.plugin.saveSettings();
		foldersChanged(row.settingEl);
	};
	row.addText((tc) => {
		text = tc;
		tc.setPlaceholder(o.placeholder ?? t('settings.fields.rawFolder.placeholder')).setValue(o.get() ?? '');
		tc.inputEl.setAttr('aria-label', o.name);
		tc.inputEl.setAttr('spellcheck', 'false');
		// Saved when you leave the field or press Enter, so half-typed paths never become folders.
		tc.inputEl.addEventListener('change', () => void commit(tc.getValue()));
		tc.inputEl.addEventListener('keydown', (e) => {
			if (e.key === 'Enter') tc.inputEl.blur();
		});
		tc.inputEl.addEventListener('input', () => {
			if (tc.inputEl.hasClass('is-invalid') && (!tc.getValue().trim() || cleanFolder(tc.getValue()))) {
				tc.inputEl.removeClass('is-invalid');
				describe();
			}
		});
		new FolderSuggest(ctx.app, tc.inputEl, (path) => void commit(path));
	});
	row.addExtraButton((b) => {
		reset = b.extraSettingsEl;
		b.setIcon('rotate-ccw')
			.setTooltip(o.resetTo ? t('settings.fields.rawFolder.resetTo', { folder: o.resetTo }) : t('settings.fields.rawFolder.resetEmpty'))
			.onClick(() => void commit(o.resetTo ?? ''));
		reset.toggleClass('ccs-invisible', (o.get() ?? '') === (o.resetTo ?? ''));
	});
	let browse: HTMLElement | null = null;
	row.addButton((b) => {
		browse = b.buttonEl;
		b.setButtonText(t('settings.fields.browse.button'))
			.setTooltip(t('settings.fields.browse.tooltip'))
			.onClick(async () => {
				const r = browseForVaultFolder(ctx.app, o.get() ?? '', t('settings.fields.browse.title', { name: o.name.toLowerCase() }));
				if (!r.ok) {
					const msg = browseMessage(r.reason);
					if (msg) new Notice(msg, 8000);
					return;
				}
				await commit(r.path);
			});
	});
	if (o.toggle) {
		const toggle = o.toggle;
		const show = () => {
			const on = toggle.get();
			for (const e of [text?.inputEl, browse, reset]) e?.toggleClass('ccs-hidden', !on);
		};
		row.addToggle((tg) =>
			tg.setValue(toggle.get()).onChange(async (v) => {
				toggle.set(v);
				show();
				describe();
				await ctx.plugin.saveSettings();
				foldersChanged(row.settingEl);
			}),
		);
		show();
	}
	describe();
	el.addEventListener(FOLDERS_CHANGED, () => {
		if (!row.settingEl.isConnected || text?.inputEl.hasClass('is-invalid')) return;
		describe();
	});
}

/**
 * Shown only while raw files saved earlier are not where the JSON folders above say: one
 * button moves them there. Recounts whenever a folder setting in this panel is committed.
 */
/** What rawMoveRow counts (callers pass these words; each has its own plural texts). */
export type RawMoveNoun = 'JSON file' | 'raw file' | 'raw session file';

function rawMoveName(noun: RawMoveNoun, n: number): string {
	const vars = { count: n, n: n.toLocaleString() };
	if (noun === 'raw file') return t('settings.fields.rawMove.name.raw', vars);
	if (noun === 'raw session file') return t('settings.fields.rawMove.name.rawSession', vars);
	return t('settings.fields.rawMove.name.json', vars);
}

function rawMoveConfirmTitle(noun: RawMoveNoun, n: number): string {
	const vars = { count: n, n: n.toLocaleString() };
	if (noun === 'raw file') return t('settings.fields.rawMove.confirmTitle.raw', vars);
	if (noun === 'raw session file') return t('settings.fields.rawMove.confirmTitle.rawSession', vars);
	return t('settings.fields.rawMove.confirmTitle.json', vars);
}

const fileCount = (key: 'settings.fields.rawMove.button' | 'settings.fields.rawMove.moved' | 'settings.fields.rawMove.skipped', n: number): string => t(key, { count: n, n: n.toLocaleString() });

export function rawMoveRow(ctx: PanelContext, el: HTMLElement, plan: () => RawMove[], noun: RawMoveNoun = 'JSON file'): void {
	const holder = el.createDiv({ cls: 'ccs-raw-move' });
	let running = false;
	const draw = () => {
		holder.empty();
		const moves = plan();
		if (!moves.length) return;
		const n = moves.length;
		const row = new Setting(holder)
			.setName(rawMoveName(noun, n))
			.setDesc(t('settings.fields.rawMove.desc'));
		row.settingEl.addClass('ccs-sub-setting', 'ccs-raw-move-row');
		const icon = createSpan({ cls: 'ccs-glyph ccs-raw-move-icon', attr: { 'aria-hidden': 'true' } });
		setIcon(icon, 'folder-input');
		row.nameEl.prepend(icon);
		row.addButton((b) =>
			b.setButtonText(fileCount('settings.fields.rawMove.button', n)).onClick(() => {
				if (ctx.plugin.busy) {
					new Notice(t('settings.fields.rawMove.busy'));
					return;
				}
				const first = moves[0]!;
				const example = t('settings.fields.rawMove.example', { file: first.from.split('/').pop() ?? '', folder: first.to.split('/').slice(0, -1).join('/') });
				new ConfirmModal(
					ctx.app,
					rawMoveConfirmTitle(noun, n),
					t('settings.fields.rawMove.confirmBody', { count: n, example }),
					fileCount('settings.fields.rawMove.button', n),
					async () => {
						if (running) return;
						running = true;
						b.setDisabled(true).setButtonText(t('settings.fields.rawMove.moving'));
						try {
							const r = await moveRawFiles(ctx.app, ctx.plugin.settings, plan(), () => ctx.plugin.saveSettings());
							const moved = fileCount('settings.fields.rawMove.moved', r.moved);
							new Notice(r.skipped.length ? `${moved} ${fileCount('settings.fields.rawMove.skipped', r.skipped.length)}` : moved);
						} catch (e) {
							new Notice(t('settings.fields.rawMove.failed', { error: e instanceof Error ? e.message : String(e) }), 10_000);
						} finally {
							running = false;
							foldersChanged(holder); // redraws this row and the folder notes above
						}
					},
					'cta',
				).open();
			}),
		);
	};
	el.addEventListener(FOLDERS_CHANGED, () => {
		if (!running) draw();
	});
	draw();
}

/** A collapsed section for settings most people never touch. */
export function advanced(ctx: PanelContext, el: HTMLElement, key: string, title = t('settings.fields.advanced')): HTMLElement {
	const details = el.createEl('details', { cls: 'ccs-advanced' });
	details.open = ctx.openSections.has(key);
	details.createEl('summary', { text: title });
	details.addEventListener('toggle', () => {
		if (details.open) ctx.openSections.add(key);
		else ctx.openSections.delete(key);
	});
	return details.createDiv();
}

export interface ProjectOptions {
	projectSubfolders: boolean;
	recentFolderName: string;
	downloadFiles: boolean;
	onlyProjects: boolean;
	projects: string[];
	projectCatalog?: ProjectCatalog;
	customProjectFolders?: boolean;
	projectFolders?: Record<string, string>;
	projectRawFolders?: Record<string, string>;
}

/** How chats are filed. */
export function filingOptions(ctx: PanelContext, el: HTMLElement, site: string, o: Pick<ProjectOptions, 'projectSubfolders' | 'recentFolderName'>): void {
	const save = () => ctx.plugin.saveSettings();
	new Setting(el)
		.setName(t('settings.fields.filing.subfolders.name'))
		.setDesc(t('settings.fields.filing.subfolders.desc', { site }))
		.addToggle((tg) =>
			tg.setValue(o.projectSubfolders).onChange(async (v) => {
				o.projectSubfolders = v;
				await save();
			}),
		);
	new Setting(el)
		.setName(t('settings.fields.filing.recent.name'))
		.setDesc(t('settings.fields.filing.recent.desc'))
		.addText((tc) =>
			tc.setPlaceholder('Recent').setValue(o.recentFolderName).onChange(async (v) => { // i18n-ignore: the default folder name, written into the vault as is
				const name = v.trim();
				if (!name || /[\\/]/.test(name) || name.startsWith('.')) return; // a plain folder name only
				o.recentFolderName = name;
				await save();
			}),
		);
}

/** What gets synced. */
export function contentOptions(ctx: PanelContext, el: HTMLElement, provider: Provider, account: AnyAccount, o: ProjectOptions): void {
	const save = () => ctx.plugin.saveSettings();
	new Setting(el)
		.setName(t('settings.fields.content.download.name'))
		.setDesc(t('settings.fields.content.download.desc'))
		.addToggle((tg) =>
			tg.setValue(o.downloadFiles).onChange(async (v) => {
				o.downloadFiles = v;
				await save();
			}),
		);
	if (provider === 'claude' || provider === 'chatgpt') {
		// ChatGPT (issue #143): its long pastes are files; the note shows a preview or all of it.
		// A change redraws the saved notes at the next sync (the quick check includes it).
		const web = provider === 'claude' ? (account as ClaudeAccount).web : (account as ChatgptAccount).web;
		new Setting(el)
			.setName(t('settings.fields.content.pasted.name'))
			.setDesc(t(provider === 'claude' ? 'settings.fields.content.pasted.desc' : 'settings.fields.content.pasted.descChatgpt'))
			.addDropdown((dd) =>
				dd
					.addOption('file', t('settings.fields.content.pasted.file'))
					.addOption('note', t('settings.fields.content.pasted.note'))
					.setValue(web.pastedText ?? 'file')
					.onChange(async (v) => {
						if (v === 'note') web.pastedText = 'note';
						else delete web.pastedText;
						// Redrawn once on the next sync, from the saved .json (sync.ts, step 7b).
						for (const entry of Object.values(web.index)) delete entry.pastes;
						await save();
					}),
			);
	}
	projectFilterOptions(ctx, el, provider, account, o);
}

/** Which projects get synced. */
export function projectFilterOptions(
	ctx: PanelContext,
	el: HTMLElement,
	provider: Provider,
	account: AnyAccount,
	o: Pick<ProjectOptions, 'projectSubfolders' | 'recentFolderName' | 'onlyProjects' | 'projects' | 'projectCatalog' | 'customProjectFolders' | 'projectFolders' | 'projectRawFolders'>,
): void {
	const save = () => ctx.plugin.saveSettings();
	new Setting(el)
		.setName(t('settings.fields.projects.only.name'))
		.setDesc(t('settings.fields.projects.only.desc'))
		.addToggle((tg) =>
			tg.setValue(o.onlyProjects).onChange(async (v) => {
				o.onlyProjects = v;
				await save();
				ctx.refresh(); // shows or hides the list
			}),
		);
	if (!o.onlyProjects) return;

	const base = () => ('chatFolder' in account.web ? account.web.chatFolder : account.web.folder);
	const fallback = provider === 'claude'
		? (o.projectSubfolders ? t('settings.fields.projects.fallback.claudeSubfolders') : t('settings.fields.projects.fallback.claudePlain'))
		: (o.projectSubfolders ? t('settings.fields.projects.fallback.subfolders') : t('settings.fields.projects.fallback.plain'));
	const perProject = new Setting(el)
		.setName(t('settings.fields.projects.perProject.name'))
		.setDesc(t('settings.fields.projects.perProject.desc', { fallback }))
		.addToggle((tg) =>
			tg.setValue(o.customProjectFolders === true).onChange(async (v) => {
				o.customProjectFolders = v;
				await save();
				ctx.refresh(); // shows or hides the folder fields
			}),
		);
	perProject.settingEl.addClass('ccs-sub-setting');

	const rawSetting = () => ('chatFolder' in account.web ? account.web.chatRawFolder : 'rawFolder' in account.web ? account.web.rawFolder : undefined);
	const projectName = (row: { id: string; name: string }) => (row.id === NO_PROJECT ? null : row.name);
	const mdFor = (row: { id: string; name: string }) =>
		plainFolder(o.projectFolders?.[row.id] ?? '') ?? defaultProjectFolder(base(), o.projectSubfolders, projectName(row), o.recentFolderName);
	projectPicker(ctx, el, provider, account, o, o.customProjectFolders
		? {
			defaultFor: (row) => defaultProjectFolder(base(), o.projectSubfolders, projectName(row), o.recentFolderName),
			rawDefaultFor: (row) => {
				const md = mdFor(row);
				const raw = projectRawDefault(md, rawSetting(), o.projectSubfolders, projectName(row), o.recentFolderName, masterRaw(ctx.plugin.settings));
				return raw === md ? null : raw;
			},
		}
		: undefined);
}
