// Browser link in the settings: the login method choice, the browser an account uses, the login
// row of an account that uses the link, and the pairing window. Several browsers (or browser
// profiles) can be paired, each with its own name; the link itself lives in link/.

import { Modal, Notice, Platform, Setting, type App } from 'obsidian';
import { loginRef, type AnyAccount } from '../accounts';
import { browserNameProblem, LINK_STATE_TEXT, linkState, pairButtonText, readTokens, unpairForgetsAll, usesBrowserLink, type LinkState, type LoginMethod } from '../link/account';
import { isLoggedIn, type Provider } from '../login';
import type AIChatBridge from '../main';
import type { GeminiAccount } from '../settings';
import { lastRunLine, runKey } from '../last-run';
import { ConfirmModal, NameModal } from './modals';
import { LINK_OPEN_PATH } from '../link/sites';
import { bindSyncButton, type PanelContext } from './fields';
import { forgetLogin } from '../login-check';
import { t } from '../i18n';

/** Opens the extension's page in your default browser (through a small page on 127.0.0.1). */
export async function openInBrowser(plugin: AIChatBridge): Promise<boolean> {
	await plugin.updateBrowserLink();
	const port = plugin.browserLink.server?.port;
	if (!port) {
		new Notice(t('settings.browserLink.notice.chooseMethodFirst'));
		return false;
	}
	const url = `http://127.0.0.1:${port}${LINK_OPEN_PATH}`;
	// The system's default browser, not Obsidian's own web viewer (which would catch window.open
	// and show the page in an Obsidian tab, where no extension runs).
	const shell = (window as unknown as { electron?: { remote?: { shell?: { openExternal(u: string): Promise<void> } } } }).electron?.remote?.shell
		?? (window as unknown as { require?: (m: string) => { shell?: { openExternal(u: string): Promise<void> } } }).require?.('electron')?.shell;
	if (shell) await shell.openExternal(url);
	else window.open(url);
	return true;
}

/** The paired browsers on this computer, by ID, with their names. */
export function pairedBrowsers(plugin: AIChatBridge): { id: string; name: string }[] {
	const names = plugin.browserNames();
	return Object.keys(readTokens(plugin.linkTokens().get())).map((id, i) => ({ id, name: names[id] || (id === 'default' ? 'Browser (paired before names)' : `Browser ${i + 1}`) }));
}

/** The browser an account uses, if it names one that is still paired. */
function accountBrowser(plugin: AIChatBridge, account?: { web: { linkBrowser?: string } }): string | undefined {
	const b = account?.web.linkBrowser;
	return b && pairedBrowsers(plugin).some((p) => p.id === b) ? b : undefined;
}

/** The link as it stands now, for one account's browser or (without one) for any browser. */
export function browserLinkState(plugin: AIChatBridge, account?: { web: { linkBrowser?: string } }): LinkState {
	const b = accountBrowser(plugin, account);
	if (b) return plugin.browserLink.server?.isLinked(b) ? 'linked' : 'browser-closed';
	if (account?.web.linkBrowser) return 'not-paired'; // its browser was unpaired
	return linkState(plugin.browserLink.server, pairedBrowsers(plugin).length > 0);
}

const SHORT = (s: LinkState): string => (s === 'not-paired' ? t('settings.browserLink.state.notPaired') : s === 'browser-closed' ? t('settings.browserLink.state.browserClosed') : '');

/**
 * Whether an account can sync now, for the Overview card and the account pills: its login
 * window, or (Browser link) whether the browser is linked. `text` replaces "Not logged in".
 */
export async function accountReady(plugin: AIChatBridge, provider: Provider, account: AnyAccount): Promise<{ ok: boolean; text: string }> {
	if (usesBrowserLink(provider, account as GeminiAccount)) {
		const s = browserLinkState(plugin, account as GeminiAccount);
		return { ok: s === 'linked', text: SHORT(s) };
	}
	return { ok: await isLoggedIn(loginRef(provider, account)), text: t('settings.browserLink.state.notLoggedIn') };
}

/** The login method's description; only for the providers that offer the Browser link. */
const METHOD_TEXT: Partial<Record<Provider, () => string>> = {
	gemini: () => t('settings.browserLink.method.desc.gemini'),
	claude: () => t('settings.browserLink.method.desc.claude'),
	chatgpt: () => t('settings.browserLink.method.desc.chatgpt'),
};

/** Login method of an account: the login window or the Browser link. Computers only; not for Lumo. */
export function loginMethodSetting(ctx: PanelContext, el: HTMLElement, provider: Provider, account: { web: { loginMethod?: LoginMethod; linkBrowser?: string } }): void {
	const text = METHOD_TEXT[provider]?.();
	if (!Platform.isDesktopApp || !text) return;
	new Setting(el)
		.setName(t('settings.browserLink.method.name'))
		.setDesc(text)
		.addDropdown((d) =>
			d.addOption('window', t('settings.browserLink.method.window'))
				.addOption('browser', t('settings.browserLink.method.browser'))
				.setValue(account.web.loginMethod === 'browser' ? 'browser' : 'window')
				.onChange(async (v) => {
					account.web.loginMethod = v as LoginMethod;
					await ctx.plugin.saveSettings();
					await ctx.plugin.updateBrowserLink();
					ctx.refresh();
				}),
		);
	// The login this account was first synced with: a sync with another one is skipped.
	const web = account.web as { loginUser?: string; loginEmail?: string; userId?: string };
	const bound = provider === 'gemini' ? web.userId : web.loginUser;
	if (bound) {
		new Setting(el)
			.setName(t('settings.browserLink.loginCheck.name'))
			.setDesc(t('settings.browserLink.loginCheck.desc', { login: web.loginEmail ?? t('settings.browserLink.loginCheck.firstLogin') }))
			.addButton((b) => b.setButtonText(t('settings.browserLink.loginCheck.accept')).onClick(async () => {
				if (provider === 'gemini') delete web.userId;
				forgetLogin(web);
				await ctx.plugin.saveSettings();
				new Notice(t('settings.browserLink.loginCheck.accepted'));
				ctx.refresh();
			}));
	}
	if (account.web.loginMethod !== 'browser') return;
	// Personal and work in one browser cannot both be logged in at once (claude.ai, ChatGPT): give
	// each its own browser or browser profile, pair each, and choose it here.
	const browsers = pairedBrowsers(ctx.plugin);
	const server = ctx.plugin.browserLink.server;
	new Setting(el)
		.setName(t('settings.browserLink.browser.name'))
		.setDesc(t('settings.browserLink.browser.desc'))
		.addDropdown((d) => {
			d.addOption('', t('settings.browserLink.browser.any'));
			for (const b of browsers) d.addOption(b.id, server?.isLinked(b.id) ? t('settings.browserLink.browser.connected', { name: b.name }) : b.name);
			if (account.web.linkBrowser && !browsers.some((b) => b.id === account.web.linkBrowser)) d.addOption(account.web.linkBrowser, t('settings.browserLink.browser.noLongerPaired'));
			d.setValue(account.web.linkBrowser ?? '').onChange(async (v) => {
				if (v) account.web.linkBrowser = v;
				else delete account.web.linkBrowser;
				await ctx.plugin.saveSettings();
				ctx.refresh();
			});
		})
		.addButton((b) => {
			// Renames the chosen browser (on this computer); with "Any", there is none to rename.
			const chosen = browsers.find((x) => x.id === account.web.linkBrowser);
			b.setButtonText(t('settings.browserLink.browser.rename')).setDisabled(!chosen).onClick(() => {
				if (!chosen) return;
				new NameModal(ctx.app, {
					title: t('settings.browserLink.rename.title'),
					hint: t('settings.browserLink.rename.hint'),
					action: t('settings.browserLink.rename.action'),
					initial: chosen.name,
					problem: (n) => browserNameProblem(n, browsers.filter((x) => x.id !== chosen.id).map((x) => x.name)),
					submit: (n) => {
						ctx.plugin.setBrowserName(chosen.id, n);
						ctx.refresh();
					},
				}).open();
			});
		});
}

/** The login row of an account that uses the Browser link: the link's state and what to do next. */
export function linkLoginRow(ctx: PanelContext, el: HTMLElement, provider: Provider, account: AnyAccount, note: () => string, surface: 'web' | 'studio' = 'web'): void {
	const { plugin } = ctx;
	const state = browserLinkState(plugin, account as GeminiAccount);
	const own = accountBrowser(plugin, account as GeminiAccount);
	const ownName = own ? pairedBrowsers(plugin).find((b) => b.id === own)?.name : undefined;
	const extra = `${ownName ? t('settings.browserLink.login.browserName', { name: ownName }) : ''}${note() ? ` ${note()}` : ''}`.trim();
	const row = new Setting(el).setName(t('settings.browserLink.login.name')).setDesc(`${LINK_STATE_TEXT[state]}${extra ? ` ${extra}` : ''}`);
	row.settingEl.addClass('ccs-primary-row');
	row.settingEl.dataset.linkState = state;
	lastRunLine(row.infoEl, plugin.settings.lastRuns[runKey(surface, provider, account.id)]);
	if (state !== 'not-paired') {
		const unpair = (): void => {
			const server = plugin.browserLink.server;
			// Only this account's browser; without one chosen, every paired browser.
			if (server) server.unpair(own);
			else if (own) {
				const tokens = readTokens(plugin.linkTokens().get());
				delete tokens[own];
				plugin.linkTokens().set(Object.keys(tokens).length ? JSON.stringify(tokens) : null);
			} else plugin.linkTokens().set(null);
			new Notice(own ? t('settings.browserLink.unpair.notice.one', { name: ownName ?? t('settings.browserLink.unpair.notice.thisBrowser') }) : t('settings.browserLink.unpair.notice.all'));
			ctx.refresh();
		};
		const all = unpairForgetsAll(own, pairedBrowsers(plugin).length);
		row.addButton((b) =>
			b.setButtonText(all ? t('settings.browserLink.unpair.allButton') : t('settings.browserLink.unpair.button')).onClick(() => {
				// Without a browser picked, Unpair forgets every paired browser: say so first when there are several.
				if (!all) return unpair();
				new ConfirmModal(ctx.app, t('settings.browserLink.unpair.confirm.title'), t('settings.browserLink.unpair.confirm.body', { browsers: pairedBrowsers(plugin).map((x) => x.name).join(', ') }), t('settings.browserLink.unpair.confirm.action'), unpair).open();
			}),
		);
	}
	row.addButton((b) =>
		b.setButtonText(t('settings.browserLink.openInBrowser.button'))
			.setTooltip(t('settings.browserLink.openInBrowser.tooltip'))
			.onClick(() => void openInBrowser(plugin)),
	);
	// Always offered: a second browser (a work profile, say) is paired from here without unpairing the first.
	row.addButton((b) => {
		b.setButtonText(pairButtonText(state)).onClick(() => new PairBrowserModal(ctx.app, plugin, ctx.refresh, account as GeminiAccount).open());
		if (state === 'not-paired') b.setCta();
	});
	if (state !== 'not-paired') {
		row.addButton((b) => {
			b.setButtonText(t('settings.browserLink.syncNow'));
			if (state === 'linked') b.setCta();
			bindSyncButton(ctx, b.buttonEl, () => plugin.isSyncing(provider, account.id), () => void plugin.syncAccount(provider, account, surface).then(ctx.refresh));
		});
	}
}

/** Shows a one-time pairing code and waits until the browser has used it. */
export class PairBrowserModal extends Modal {
	private timer: number | null = null;

	/** `account`: the account the window was opened from; the browser paired now becomes its browser. */
	constructor(app: App, private readonly plugin: AIChatBridge, private readonly done: () => void, private readonly account?: { web: { linkBrowser?: string } }) {
		super(app);
	}

	onOpen(): void {
		void this.show();
	}

	private async show(): Promise<void> {
		const { contentEl } = this;
		this.setTitle(t('settings.browserLink.pair.title'));
		contentEl.addClass('ccs-pair-browser');
		await this.plugin.updateBrowserLink();
		const server = this.plugin.browserLink.server;
		if (!server) {
			contentEl.createEl('p', { text: t('settings.browserLink.pair.noServer') });
			return;
		}
		const before = new Set(server.pairedBrowsers());
		const linkedBefore = new Set(server.linkedBrowsers());
		const suggested = this.account?.web.linkBrowser ? this.plugin.browserNames()[this.account.web.linkBrowser] : undefined;
		this.plugin.pendingBrowserName = suggested ?? `Browser ${before.size + 1}`;
		new Setting(contentEl)
			.setName(t('settings.browserLink.pair.browserName.name'))
			.setDesc(t('settings.browserLink.pair.browserName.desc'))
			.addText((field) => field.setValue(this.plugin.pendingBrowserName ?? '').onChange((v) => { this.plugin.pendingBrowserName = v.trim() || null; }));
		const code = server.newPairingCode();
		const steps = contentEl.createEl('ol');
		steps.createEl('li', { text: t('settings.browserLink.pair.step.install') });
		steps.createEl('li', { text: t('settings.browserLink.pair.step.open') });
		steps.createEl('li', { text: t('settings.browserLink.pair.step.paste') });
		new Setting(contentEl)
			.setName(t('settings.browserLink.pair.extensionPage.name'))
			.setDesc(t('settings.browserLink.pair.extensionPage.desc'))
			.addButton((b) => b.setButtonText(t('settings.browserLink.openInBrowser.button')).setCta().onClick(() => void openInBrowser(this.plugin)));
		new Setting(contentEl)
			.setName(t('settings.browserLink.pair.code.name'))
			.setDesc(code)
			.addButton((b) =>
				b.setButtonText(t('settings.browserLink.pair.code.copy')).onClick(async () => {
					await navigator.clipboard.writeText(code);
					b.setButtonText(t('settings.browserLink.pair.code.copied'));
				}),
			)
			.descEl.addClass('ccs-pair-code');
		const status = contentEl.createEl('p', { cls: 'ccs-pair-status', text: t('settings.browserLink.pair.status.waiting') });
		const started = Date.now();
		this.timer = window.setInterval(() => {
			const added = server.pairedBrowsers().find((b) => !before.has(b) && server.isLinked(b));
			// Paired again from the same browser: its ID stays, it just comes back.
			const mine = this.account?.web.linkBrowser;
			const again = mine && !linkedBefore.has(mine) && server.isLinked(mine) ? mine : undefined;
			if (added || again || (!this.account?.web.linkBrowser && server.linkedBrowsers().some((b) => !linkedBefore.has(b)))) {
				if (added && this.account) {
					this.account.web.linkBrowser = added;
					void this.plugin.saveSettings();
				}
				status.setText(t('settings.browserLink.pair.status.linked'));
				status.addClass('is-ok');
				this.stopTimer();
				window.setTimeout(() => this.close(), 1500);
			} else if (Date.now() - started > 5 * 60_000) {
				status.setText(t('settings.browserLink.pair.status.expired'));
				this.stopTimer();
			}
		}, 500);
	}

	private stopTimer(): void {
		if (this.timer !== null) window.clearInterval(this.timer);
		this.timer = null;
	}

	onClose(): void {
		this.stopTimer();
		this.contentEl.empty();
		this.done();
	}
}

/** Login row of a Google account: the Browser link's when the account uses it. */
export function usesLinkRow(provider: Provider, account: AnyAccount): boolean {
	return usesBrowserLink(provider, account as GeminiAccount);
}
