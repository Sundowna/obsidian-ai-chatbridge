// The settings page: Overview, one tab per provider, General.

import { PluginSettingTab, setIcon, type App } from 'obsidian';
import type { AnyAccount } from '../accounts';
import type { Provider } from '../login';
import type AIChatBridge from '../main';
import type { PanelContext } from './fields';
import { generalTab } from './general-tab';
import { errorLogsTab, type ErrorLogsState } from './error-logs-tab';
import { onErrorLogChange } from '../error-log';
import { hermesTab } from './hermes-tab';
import { memoryTab } from './memory-tab';
import { hermesIcon, providerIcon } from './icons';
import { overviewTab } from './overview-tab';
import { forgetProjectLists } from './project-picker';
import { providerTab, type ProviderState } from './provider-tab';
import { settingTexts, t } from '../i18n';

type Tab = 'overview' | Provider | 'hermes' | 'memory' | 'general' | 'errors';

/** The one row Obsidian 1.13+ draws from getSettingDefinitions() (its SettingDefinitionRender; the installed types predate it). */
interface WholePageRow {
	name: string;
	desc: string;
	aliases: string[];
	render: (setting: { settingEl: HTMLElement }) => () => void;
}

export class AIChatBridgeSettingTab extends PluginSettingTab {
	/** Where you are; kept while the settings window is open. */
	private tab: Tab = 'overview';
	private readonly providers: Record<Provider, ProviderState> = {
		claude: { accountId: '', surface: 'web' },
		chatgpt: { accountId: '', surface: 'web' },
		lumo: { accountId: '', surface: 'web' },
		gemini: { accountId: '', surface: 'web' },
	};
	private readonly openSections = new Set<string>();
	private readonly errorLogs: ErrorLogsState = { key: '' };
	/** Redraws the Error logs tab when an error arrives while it is open. */
	private stopWatching: (() => void) | null = null;
	/**
	 * Where the page is drawn: the row Obsidian 1.13+ made for it, or (before 1.13, which calls
	 * display() itself) the tab's own element.
	 */
	private host: HTMLElement | null = null;

	constructor(app: App, private readonly plugin: AIChatBridge) {
		super(app, plugin);
	}

	hide(): void {
		forgetProjectLists();
		this.stopWatching?.();
		this.stopWatching = null;
		super.hide();
	}

	/**
	 * Obsidian 1.13+ settings search (Obsidian's plugin review of 0.63.1; user decision 2026-12-08:
	 * keep the page as it is). One row that holds the whole page, drawn as before; its search
	 * terms are every setting name and heading, so searching one finds AI ChatBridge and opens
	 * this page. Older Obsidian versions do not call this and draw the page through display().
	 */
	getSettingDefinitions(): WholePageRow[] {
		return [{
			name: 'AI ChatBridge',
			desc: t('settings.search.desc'),
			aliases: settingTexts(),
			render: (setting) => {
				const el = setting.settingEl;
				el.empty();
				el.addClass('ccs-settings-host');
				this.host = el;
				this.display();
				return () => {
					if (this.host === el) this.host = null;
				};
			},
		}];
	}

	private go(tab: Tab): void {
		this.tab = tab;
		this.display();
		this.containerEl.scrollTop = 0;
	}

	private tabButton(bar: HTMLElement, id: Tab, label: string): void {
		const active = id === this.tab;
		const b = bar.createEl('button', { cls: 'ccs-tab', attr: { role: 'tab', 'aria-selected': String(active) } });
		b.toggleClass('is-active', active);
		if (id === 'claude' || id === 'chatgpt' || id === 'lumo' || id === 'gemini') providerIcon(b, id);
		else if (id === 'hermes') hermesIcon(b);
		else setIcon(b.createSpan({ cls: 'ccs-glyph' }), id === 'overview' ? 'layout-dashboard' : id === 'memory' ? 'brain' : id === 'errors' ? 'bug' : 'sliders-horizontal');
		b.createSpan({ text: label });
		b.addEventListener('click', () => this.go(id));
	}

	display(): void {
		// Scrolling stays with the tab's own element, which holds the 1.13+ row too.
		const scroll = this.containerEl.scrollTop;
		const containerEl = this.host ?? this.containerEl;
		containerEl.empty();
		containerEl.addClass('ccs-settings');

		const bar = containerEl.createDiv({ cls: 'ccs-tabs', attr: { role: 'tablist' } });
		this.tabButton(bar, 'overview', t('settings.tab.overview'));
		this.tabButton(bar, 'claude', 'Claude');
		this.tabButton(bar, 'chatgpt', 'ChatGPT');
		this.tabButton(bar, 'lumo', 'Lumo');
		this.tabButton(bar, 'gemini', 'Gemini');
		this.tabButton(bar, 'hermes', 'Hermes');
		this.tabButton(bar, 'memory', t('settings.tab.memory'));
		this.tabButton(bar, 'general', t('settings.tab.general'));
		this.tabButton(bar, 'errors', t('settings.tab.errors'));

		const ctx: PanelContext = {
			app: this.app,
			plugin: this.plugin,
			refresh: () => this.display(),
			openAccount: (provider: Provider, account: AnyAccount) => {
				this.providers[provider].accountId = account.id;
				this.go(provider);
			},
			openHermes: () => this.go('hermes'),
			openSections: this.openSections,
		};
		const body = containerEl.createDiv({ cls: 'ccs-body' });
		if (this.tab === 'overview') overviewTab(ctx, body);
		else if (this.tab === 'general') generalTab(ctx, body);
		else if (this.tab === 'hermes') hermesTab(ctx, body);
		else if (this.tab === 'memory') memoryTab(ctx, body);
		else if (this.tab === 'errors') errorLogsTab(ctx, body, this.errorLogs);
		else providerTab(ctx, body, this.tab, this.providers[this.tab]);
		this.containerEl.scrollTop = scroll;
		this.stopWatching?.();
		let pending = false;
		this.stopWatching = this.tab === 'errors'
			? onErrorLogChange(() => {
				if (pending) return;
				pending = true;
				window.setTimeout(() => {
					pending = false;
					if (this.tab === 'errors') this.display();
				}, 1000);
			})
			: null;
	}
}
