// The Web surface of an account: its login, where its chats go, and what gets synced.

import { Notice, SecretComponent, Setting } from 'obsidian';
import { hasPastedSession, loginRef, SITE_LABEL, withAccount, accountsOf, type AnyAccount } from '../accounts';
import { DEFAULT_OVERLAP_MINUTES } from '../chatgpt/inventory';
import { isLoggedIn, loginChecked, loginRefused, logout, onLoginNoted, openLogin, type Provider } from '../login';
import { checkStoredLogin, hasLightCheck } from '../stored-login';
import { loginStatusText } from './login-status';
import { isUuid } from '../schema';
import type { ChatgptAccount, ClaudeAccount, GeminiAccount, LumoAccount } from '../settings';
import { advanced, bindSyncButton, contentOptions, filingOptions, projectFilterOptions, rawFolderSetting, rawMoveRow, type PanelContext } from './fields';
import { googleRawMoves, webRawMoves } from '../raw-move';
import { chatFolderSetting } from './chat-folder';
import { masterRaw } from '../raw-folders';
import { coolingUntil, type Cooling } from '../rate-limit';
import { lastRunLine, runKey } from '../last-run';
import { archiveSettings } from './archive-settings';
import { t } from '../i18n';
import { BrowserLoginModal } from './browser-login-modal';
import { linkLoginRow, loginMethodSetting, usesLinkRow } from './browser-link-section';
import { geminiBlockRows, geminiLinkRow } from './gemini-link';

/**
 * An account's login row: the login window's, or the Browser link's. A pause after a 429 is
 * shown for every provider and both kinds of row, with the time it ends.
 */
function accountRow(ctx: PanelContext, el: HTMLElement, provider: Provider, account: AnyAccount, note: () => string, surface: 'web' | 'studio' = 'web'): void {
	const withPause = () => {
		const state = (surface === 'studio' ? (account as GeminiAccount).studio : account.web) as Cooling;
		const until = coolingUntil(state);
		return `${note()}${until ? ` ${t('settings.web.rateLimited', { time: new Date(until).toLocaleTimeString() })}` : ''}`;
	};
	(usesLinkRow(provider, account) ? linkLoginRow : loginRow)(ctx, el, provider, account, withPause, surface);
}

/** "3 chats saved.", with the number written as count() writes it. */
const savedCount = (key: 'settings.web.chatsSaved' | 'settings.web.promptsSaved', n: number): string => t(key, { count: n, number: n.toLocaleString() });

/** Login state with only the buttons that make sense for it. */
export function loginRow(ctx: PanelContext, el: HTMLElement, provider: Provider, account: AnyAccount, note: () => string, surface: 'web' | 'studio' = 'web'): void {
	const { plugin } = ctx;
	const list = accountsOf(plugin.settings, provider);
	const label = withAccount(SITE_LABEL[provider], list, account);
	const ref = loginRef(provider, account);
	const row = new Setting(el).setName(t('settings.web.login.name')).setDesc(t('settings.web.login.checking'));
	row.settingEl.addClass('ccs-primary-row');
	lastRunLine(row.infoEl, plugin.settings.lastRuns[runKey(surface, provider, account.id)]);
	const sync = (cta: boolean) =>
		row.addButton((b) => {
			b.setButtonText(t('settings.web.syncNow'));
			if (cta) b.setCta();
			bindSyncButton(ctx, b.buttonEl, () => plugin.isSyncing(provider, account.id), () => void plugin.syncAccount(provider, account, surface).then(ctx.refresh));
		});
	void isLoggedIn(ref).then((ok) => {
		if (!row.settingEl.isConnected) return;
		const describe = () => {
			const extra = note();
			row.setDesc(`${loginStatusText(ok, loginRefused(ref), SITE_LABEL[provider])}${extra ? ` ${extra}` : ''}`);
		};
		if (ok) {
			// The row follows every answer ChatGPT gives about this login: a sync, Fetch projects, the check below (#43).
			const stop = onLoginNoted((l) => {
				if (!row.settingEl.isConnected) return stop();
				if (l.provider === ref.provider && l.id === ref.id) describe();
			});
			// Once per Obsidian session, the first time this account's settings open: the light check (ChatGPT, claude.ai).
			// Not while it syncs or ChatGPT asked it to pause; a Browser link account has its own row.
			const cooling = coolingUntil(account.web) > 0;
			if (hasLightCheck(provider) && !loginChecked(ref) && !plugin.isSyncing(provider, account.id) && !cooling) {
				void checkStoredLogin(ref).catch(() => null).then((verdict) => {
					if (verdict === null && row.settingEl.isConnected) describe(); // no clear answer: show what is stored
				});
			} else describe();
		} else describe();
		if (ok) {
			row.addButton((b) =>
				b.setButtonText(t('settings.web.login.logOut')).onClick(async () => {
					await logout(ref);
					new Notice(t('settings.web.login.loggedOutNotice', { account: label }));
					ctx.refresh();
				}),
			);
			sync(true);
			return;
		}
		if (hasPastedSession(provider, account)) sync(false);
		row.addButton((b) =>
			b.setButtonText(t('settings.web.login.logIn')).setCta().onClick(async () => {
				try {
					const r = await openLogin(ref, list.length > 1 ? account.label : undefined);
					new Notice(r === 'logged-in' || (await isLoggedIn(ref)) ? t('settings.web.login.loggedInNotice', { account: label }) : t('settings.web.login.noLoginNotice', { account: label }));
				} catch (e) {
					new Notice(t('settings.web.login.errorNotice', { account: label, message: e instanceof Error ? e.message : String(e) }), 10_000);
				}
				ctx.refresh();
			}),
		);
	});
}

export function claudeWebPanel(ctx: PanelContext, el: HTMLElement, account: ClaudeAccount): void {
	const s = account.web;
	const save = () => ctx.plugin.saveSettings();
	const twin = ctx.plugin.settings.claude.find((a) => a !== account && s.orgId && a.web.orgId === s.orgId);
	accountRow(ctx, el, 'claude', account, () => `${savedCount('settings.web.chatsSaved', Object.keys(s.index).length)}${twin ? ` ${t('settings.web.claude.sameOrg', { account: twin.label })}` : ''}`);
	loginMethodSetting(ctx, el, 'claude', account);

	new Setting(el).setName(t('settings.web.foldersHeading')).setHeading();
	chatFolderSetting(ctx, el, t('settings.web.chatFolder.name'), t('settings.web.claude.chatFolder.desc'), { kind: 'claude', id: account.id });
	rawFolderSetting(ctx, el, { name: t('settings.web.claude.chatRaw.name'), what: t('settings.web.raw.whatRawChat'), partner: t('settings.web.raw.partnerChatFolder'), mirrors: true, get: () => s.chatRawFolder, set: (p) => (s.chatRawFolder = p) });
	chatFolderSetting(ctx, el, t('settings.web.claude.codeFolder.name'), t('settings.web.claude.codeFolder.desc'), { kind: 'claude-cloud', id: account.id });
	rawFolderSetting(ctx, el, { name: t('settings.web.claude.codeRaw.name'), what: t('settings.web.claude.codeRaw.what'), partner: t('settings.web.claude.codeFolder.name'), mirrors: true, get: () => s.codeRawFolder, set: (p) => (s.codeRawFolder = p) });
	rawMoveRow(ctx, el, () => webRawMoves(ctx.app, 'claude', account, masterRaw(ctx.plugin.settings)));
	filingOptions(ctx, el, 'claude.ai', s);

	new Setting(el).setName(t('settings.web.contentHeading')).setHeading();
	contentOptions(ctx, el, 'claude', account, s);
	new Setting(el)
		.setName(t('settings.web.showReasoning.name'))
		.setDesc(t('settings.web.claude.showReasoning.desc'))
		.addToggle((t) =>
			t.setValue(s.showReasoning === true).onChange(async (v) => {
				s.showReasoning = v;
				await save();
			}),
		);
	archiveSettings(ctx, el, 'claude', account);
	new Setting(el)
		.setName(t('settings.web.claude.cloudSessions.name'))
		.setDesc(t('settings.web.claude.cloudSessions.desc'))
		.addToggle((t) =>
			t.setValue(s.cloudSessions).onChange(async (v) => {
				s.cloudSessions = v;
				await save();
			}),
		);

	const more = advanced(ctx, el, `claude-web-${account.id}`);
	new Setting(more)
		.setName(t('settings.web.claude.sessionKey.name'))
		.setDesc(t('settings.web.claude.sessionKey.desc'))
		.addComponent((c) =>
			new SecretComponent(ctx.app, c).setValue(s.secretId).onChange(async (v) => {
				s.secretId = v;
				await save();
			}),
		);
	new Setting(more)
		.setName(t('settings.web.claude.orgId.name'))
		.setDesc(t('settings.web.claude.orgId.desc'))
		.addText((t) =>
			t.setPlaceholder('xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx').setValue(s.orgId).onChange(async (v) => {
				const id = v.trim();
				if (id && !isUuid(id)) return; // ignore until it looks like an ID
				s.orgId = id;
				await save();
			}),
		);
}

export function lumoWebPanel(ctx: PanelContext, el: HTMLElement, account: LumoAccount): void {
	const g = account.web;
	accountRow(ctx, el, 'lumo', account, () => savedCount('settings.web.chatsSaved', Object.keys(g.index).length));

	new Setting(el)
		.setName(t('settings.web.lumo.encryption.name'))
		.setDesc(t('settings.web.lumo.encryption.desc'));

	new Setting(el).setName(t('settings.web.foldersHeading')).setHeading();
	chatFolderSetting(ctx, el, t('settings.web.chatFolder.name'), t('settings.web.lumo.chatFolder.desc'), { kind: 'lumo', id: account.id });
	rawFolderSetting(ctx, el, { name: t('settings.web.jsonFolder.name'), what: t('settings.web.lumo.raw.what'), partner: t('settings.web.raw.partnerChatFolder'), mirrors: true, get: () => g.rawFolder, set: (p) => (g.rawFolder = p) });
	rawMoveRow(ctx, el, () => webRawMoves(ctx.app, 'lumo', account, masterRaw(ctx.plugin.settings)));
	filingOptions(ctx, el, 'Lumo', g);

	new Setting(el).setName(t('settings.web.contentHeading')).setHeading();
	new Setting(el)
		.setName(t('settings.web.lumo.downloadFiles.name'))
		.setDesc(t('settings.web.lumo.downloadFiles.desc'))
		.addToggle((t) =>
			t.setValue(g.downloadFiles).onChange(async (v) => {
				g.downloadFiles = v;
				await ctx.plugin.saveSettings();
			}),
		);
	new Setting(el)
		.setName(t('settings.web.showReasoning.name'))
		.setDesc(t('settings.web.lumo.showReasoning.desc'))
		.addToggle((t) =>
			t.setValue(g.showReasoning !== false).onChange(async (v) => {
				g.showReasoning = v;
				await ctx.plugin.saveSettings();
			}),
		);
	projectFilterOptions(ctx, el, 'lumo', account, g);
}

export function geminiWebPanel(ctx: PanelContext, el: HTMLElement, account: GeminiAccount): void {
	const g = account.web;
	accountRow(ctx, el, 'gemini', account, () => `${savedCount('settings.web.chatsSaved', Object.keys(g.index).length)} ${t('settings.web.gemini.sameLogin')}`);
	// Google left a chat out of the list at the last sync (#135): which one, and what to do.
	geminiBlockRows(ctx, el, account);
	loginMethodSetting(ctx, el, 'gemini', account);

	new Setting(el).setName(t('settings.web.foldersHeading')).setHeading();
	chatFolderSetting(ctx, el, t('settings.web.chatFolder.name'), t('settings.web.gemini.chatFolder.desc'), { kind: 'gemini', id: account.id });
	rawFolderSetting(ctx, el, { name: t('settings.web.jsonFolder.name'), what: t('settings.web.gemini.raw.what'), partner: t('settings.web.raw.partnerChatFolder'), get: () => g.rawFolder, set: (p) => (g.rawFolder = p) });
	rawMoveRow(ctx, el, () => googleRawMoves(ctx.app, account, 'web', masterRaw(ctx.plugin.settings)));
	new Setting(el)
		.setName(t('settings.web.gemini.whatSaved.name'))
		.setDesc(t('settings.web.gemini.whatSaved.desc'));
	new Setting(el)
		.setName(t('settings.web.showReasoning.name'))
		.setDesc(t('settings.web.gemini.showReasoning.desc'))
		.addToggle((t) =>
			t.setValue(g.showReasoning !== false).onChange(async (v) => {
				g.showReasoning = v;
				await ctx.plugin.saveSettings();
			}),
		);
	new Setting(el)
		.setName(t('settings.web.gemini.savePictures.name'))
		.setDesc(t('settings.web.gemini.savePictures.desc'))
		.addToggle((t) =>
			t.setValue(g.downloadFiles !== false).onChange(async (v) => {
				g.downloadFiles = v;
				await ctx.plugin.saveSettings();
			}),
		);

	geminiLinkRow(ctx, el, account);

	const more = advanced(ctx, el, `gemini-web-${account.id}`);
	new Setting(more)
		.setName(t('settings.web.gemini.cookies.name'))
		.setDesc(t('settings.web.gemini.cookies.desc'))
		.addComponent((c) =>
			new SecretComponent(ctx.app, c).setValue(g.secretId).onChange(async (v) => {
				g.secretId = v;
				await ctx.plugin.saveSettings();
			}),
		);
}

export function studioPanel(ctx: PanelContext, el: HTMLElement, account: GeminiAccount): void {
	const st = account.studio;
	accountRow(ctx, el, 'gemini', account, () => savedCount('settings.web.promptsSaved', Object.keys(st.index).length), 'studio');

	new Setting(el)
		.setName(t('settings.web.studio.sync.name'))
		.setDesc(t('settings.web.studio.sync.desc'))
		.addToggle((t) =>
			t.setValue(st.enabled).onChange(async (v) => {
				st.enabled = v;
				await ctx.plugin.saveSettings();
			}),
		);

	new Setting(el).setName(t('settings.web.foldersHeading')).setHeading();
	chatFolderSetting(ctx, el, t('settings.web.studio.folder.name'), t('settings.web.studio.folder.desc'), { kind: 'studio', id: account.id });
	rawFolderSetting(ctx, el, { name: t('settings.web.jsonFolder.name'), what: t('settings.web.studio.raw.what'), partner: t('settings.web.studio.folder.name'), get: () => st.rawFolder, set: (p) => (st.rawFolder = p) });
	rawMoveRow(ctx, el, () => googleRawMoves(ctx.app, account, 'studio', masterRaw(ctx.plugin.settings)));
}

export function chatgptWebPanel(ctx: PanelContext, el: HTMLElement, account: ChatgptAccount): void {
	const g = account.web;
	const save = () => ctx.plugin.saveSettings();
	accountRow(ctx, el, 'chatgpt', account, () => savedCount('settings.web.chatsSaved', Object.keys(g.index).length));
	loginMethodSetting(ctx, el, 'chatgpt', account);
	const saved = hasPastedSession('chatgpt', account);
	new Setting(el)
		.setName(t('settings.web.chatgpt.google.name'))
		.setDesc(`${t('settings.web.chatgpt.google.desc')}${saved ? ` ${t('settings.web.chatgpt.google.saved')}` : ''}`)
		.addButton((b) =>
			b.setButtonText(saved ? t('settings.web.chatgpt.google.replace') : t('settings.web.chatgpt.google.use')).onClick(() =>
				new BrowserLoginModal(ctx.app, ctx.plugin, account, withAccount('ChatGPT', ctx.plugin.settings.chatgpt, account), ctx.refresh).open(),
			),
		);

	new Setting(el).setName(t('settings.web.foldersHeading')).setHeading();
	chatFolderSetting(ctx, el, t('settings.web.chatFolder.name'), t('settings.web.chatgpt.chatFolder.desc'), { kind: 'chatgpt', id: account.id });
	rawFolderSetting(ctx, el, { name: t('settings.web.jsonFolder.name'), what: t('settings.web.chatgpt.raw.what'), partner: t('settings.web.raw.partnerChatFolder'), mirrors: true, get: () => g.rawFolder, set: (p) => (g.rawFolder = p) });
	chatFolderSetting(ctx, el, t('settings.web.chatgpt.codexFolder.name'), t('settings.web.chatgpt.codexFolder.desc'), { kind: 'codex-cloud', id: account.id });
	rawFolderSetting(ctx, el, { name: t('settings.web.chatgpt.codexRaw.name'), what: t('settings.web.chatgpt.codexRaw.what'), partner: t('settings.web.chatgpt.codexFolder.name'), mirrors: true, get: () => g.codexCloudRawFolder, set: (p) => (g.codexCloudRawFolder = p) });
	rawMoveRow(ctx, el, () => webRawMoves(ctx.app, 'chatgpt', account, masterRaw(ctx.plugin.settings)));
	filingOptions(ctx, el, 'ChatGPT', g);

	new Setting(el).setName(t('settings.web.contentHeading')).setHeading();
	contentOptions(ctx, el, 'chatgpt', account, g);
	new Setting(el)
		.setName(t('settings.web.chatgpt.includePinned.name'))
		.setDesc(t('settings.web.chatgpt.includePinned.desc'))
		.addToggle((t) =>
			t.setValue(g.includePinned ?? true).onChange(async (v) => {
				g.includePinned = v;
				await save();
			}),
		);
	new Setting(el)
		.setName(t('settings.web.showReasoning.name'))
		.setDesc(t('settings.web.chatgpt.showReasoning.desc'))
		.addToggle((t) =>
			t.setValue(g.showReasoning === true).onChange(async (v) => {
				g.showReasoning = v;
				await save();
			}),
		);
	archiveSettings(ctx, el, 'chatgpt', account);
	new Setting(el)
		.setName(t('settings.web.chatgpt.codexCloud.name'))
		.setDesc(t('settings.web.chatgpt.codexCloud.desc'))
		.addToggle((t) =>
			t.setValue(g.codexCloud).onChange(async (v) => {
				g.codexCloud = v;
				await save();
			}),
		);
	new Setting(el)
		.setName(t('settings.web.chatgpt.codexSteps.name'))
		.setDesc(t('settings.web.chatgpt.codexSteps.desc'))
		.addToggle((t) =>
			t.setValue(g.codexCloudSteps === true).onChange(async (v) => {
				g.codexCloudSteps = v;
				await save();
			}),
		);

	const more = advanced(ctx, el, `chatgpt-web-${account.id}`);
	new Setting(more)
		.setName(t('settings.web.chatgpt.sessionCookie.name'))
		.setDesc(t('settings.web.chatgpt.sessionCookie.desc'))
		.addComponent((c) =>
			new SecretComponent(ctx.app, c).setValue(g.secretId).onChange(async (v) => {
				g.secretId = v;
				await save();
			}),
		);
	new Setting(more)
		.setName(t('settings.web.chatgpt.overlap.name'))
		.setDesc(t('settings.web.chatgpt.overlap.desc'))
		.addText((t) =>
			t.setValue(String(g.overlapMinutes ?? DEFAULT_OVERLAP_MINUTES)).onChange(async (v) => {
				const minutes = Number(v);
				if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) return;
				g.overlapMinutes = minutes;
				await save();
			}),
		);
	new Setting(more)
		.setName(t('settings.web.chatgpt.workspaceId.name'))
		.setDesc(t('settings.web.chatgpt.workspaceId.desc'))
		.addText((t) =>
			t.setPlaceholder('xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx').setValue(g.workspaceId ?? '').onChange(async (v) => {
				const id = v.trim();
				if (id && !isUuid(id)) return; // ignore until it looks like an ID
				g.workspaceId = id || undefined;
				await save();
			}),
		);
	new Setting(more)
		.setName(t('settings.web.chatgpt.retry.name'))
		.setDesc(t('settings.web.chatgpt.retry.desc'))
		.addButton((b) =>
			b.setButtonText(t('settings.web.chatgpt.retry.button')).onClick(async () => {
				const retries = g.assetRetries ?? {};
				for (const id of Object.keys(retries)) delete retries[id];
				await save();
				new Notice(t('settings.web.chatgpt.retry.notice'));
			}),
		);
}
