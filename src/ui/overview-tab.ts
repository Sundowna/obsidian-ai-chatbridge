// The first thing you see: every account at a glance, and one button to sync it all.

import { setIcon } from 'obsidian';
import { accountsOf, PROVIDER_LABEL, type AnyAccount } from '../accounts';
import type { Provider } from '../login';
import { profileGone } from '../hermes/profiles';
import { bindSyncButton, type PanelContext } from './fields';
import { hermesIcon, providerIcon } from './icons';
import { addAccountButton } from './provider-tab';
import { accountReady } from './browser-link-section';
import { remoteStatusLine } from './remote-section';
import { allText, desktopRun, HERMES, lastRunLine, runKey, type LastRun } from '../last-run';
import { t } from '../i18n';

/** "3 chats", "1 session": the number in the interface language's format, the noun by its plural rules. */
const counted = (key: 'settings.overview.count.chats' | 'settings.overview.count.sessions' | 'settings.overview.count.prompts' | 'settings.overview.count.desktopSessions' | 'settings.overview.count.hermesChats', n: number): string => t(key, { count: n, n: n.toLocaleString() });

function surfaceLine(parent: HTMLElement, icon: string, name: string): { dot: HTMLElement; text: HTMLElement } {
	const line = parent.createDiv({ cls: 'ccs-surface-line' });
	setIcon(line.createSpan({ cls: 'ccs-glyph' }), icon);
	line.createSpan({ cls: 'ccs-surface-name', text: name });
	const dot = line.createSpan({ cls: 'ccs-dot' });
	const text = line.createSpan({ cls: 'ccs-surface-status', text: t('settings.overview.checking') });
	return { dot, text };
}

function accountCard(ctx: PanelContext, parent: HTMLElement, provider: Provider, account: AnyAccount): void {
	const card = parent.createDiv({ cls: 'ccs-card' });
	const head = card.createDiv({ cls: 'ccs-card-head' });
	const open = head.createEl('button', { cls: 'ccs-card-title', text: account.label, attr: { 'aria-label': t('settings.overview.account.open', { provider: PROVIDER_LABEL[provider], account: account.label }) } });
	open.addEventListener('click', () => ctx.openAccount(provider, account));

	const web = surfaceLine(card, 'globe', provider === 'gemini' ? 'Gemini' : t('settings.overview.surface.web'));
	const chats = Object.keys(account.web.index).length;
	const app = 'desktop' in account ? account.desktop : null;
	const studio = 'studio' in account ? account.studio : null;
	if (studio) {
		const line = surfaceLine(card, 'flask-conical', 'AI Studio');
		line.dot.toggleClass('is-on', studio.enabled);
		line.text.setText(studio.enabled ? counted('settings.overview.count.prompts', Object.keys(studio.index).length) : t('settings.overview.off'));
	}
	if (app) {
		const desktop = surfaceLine(card, 'monitor', t('settings.overview.surface.desktop'));
		desktop.dot.toggleClass('is-on', app.enabled);
		desktop.text.setText(app.enabled ? counted('settings.overview.count.sessions', Object.keys(app.index).length) : t('settings.overview.off'));
	}

	accountLastRun(ctx, card, provider, account);

	const sync = head.createEl('button', { text: t('settings.overview.sync'), cls: 'ccs-card-sync' });
	void accountReady(ctx.plugin, provider, account).then(({ ok, text }) => {
		web.dot.toggleClass('is-on', ok);
		web.text.setText(ok ? counted('settings.overview.count.chats', chats) : text);
	});
	// One run for the whole account, so Stop ends all of it.
	bindSyncButton(ctx, sync, () => ctx.plugin.isSyncing(provider, account.id), () => void ctx.plugin.syncWholeAccount(provider, account).then(ctx.refresh));
}

/** The account's latest run over all its surfaces; a failed one wins, so a problem is never hidden. */
function accountLastRun(ctx: PanelContext, card: HTMLElement, provider: Provider, account: AnyAccount): void {
	const runs = ctx.plugin.settings.lastRuns;
	const all: LastRun[] = [];
	const web = runs[runKey('web', provider, account.id)];
	if (web) all.push(web);
	if ('desktop' in account && account.desktop.enabled) {
		const d = desktopRun(runs, provider, account.id);
		if (d) all.push(d);
	}
	if ('studio' in account && account.studio.enabled) {
		const st = runs[runKey('studio', provider, account.id)];
		if (st) all.push(st);
	}
	const failed = all.filter((r) => r.outcome === 'error').sort((a, b) => b.at - a.at)[0];
	const latest = [...all].sort((a, b) => b.at - a.at)[0];
	lastRunLine(card, failed ?? latest);
}

/** Hermes Agent: how many agents (profiles) are on, and what they saved. Selecting the title opens its tab. */
function hermesCard(ctx: PanelContext, parent: HTMLElement): void {
	const h = ctx.plugin.settings.hermes;
	// Profiles whose state.db is gone are skipped by the sync, so they don't count as agents that are on.
	const gone = h.profiles.filter((p) => profileGone(p));
	const found = h.profiles.filter((p) => !gone.includes(p));
	const on = found.filter((p) => p.enabled);
	const saved = h.profiles.reduce((n, p) => n + Object.keys(p.index).length, 0);
	const card = parent.createDiv({ cls: 'ccs-card' });
	const head = card.createDiv({ cls: 'ccs-card-head' });
	head.createEl('button', { cls: 'ccs-card-title', text: t('settings.overview.hermes.thisComputer'), attr: { 'aria-label': t('settings.overview.hermes.open') } })
		.addEventListener('click', () => ctx.openHermes());

	const agents = surfaceLine(card, 'bot', t('settings.overview.hermes.agents'));
	agents.dot.toggleClass('is-on', on.length > 0);
	const missing = gone.length ? t('settings.overview.hermes.missing', { n: gone.length }) : '';
	agents.text.setText(found.length
		? t('settings.overview.hermes.agentsOn', { count: found.length, on: on.length, n: found.length.toLocaleString(), missing })
		: gone.length ? t('settings.overview.hermes.agentsGone', { count: gone.length, n: gone.length.toLocaleString() }) : t('settings.overview.hermes.noneYet'));
	const chats = surfaceLine(card, 'messages-square', t('settings.overview.hermes.chats'));
	chats.dot.toggleClass('is-on', saved > 0);
	chats.text.setText(counted('settings.overview.count.chats', saved));
	lastRunLine(card, ctx.plugin.settings.lastRuns[HERMES]);

	if (!on.length) {
		// Nothing to sync yet: the button leads to where agents are turned on.
		head.createEl('button', { text: t('settings.overview.hermes.setUp'), cls: 'ccs-card-sync' }).addEventListener('click', () => ctx.openHermes());
		return;
	}
	const sync = head.createEl('button', { text: t('settings.overview.sync'), cls: 'ccs-card-sync' });
	bindSyncButton(ctx, sync, () => ctx.plugin.isSyncingHermes(), () => void ctx.plugin.syncHermes('manual').then(ctx.refresh));
}

/** "Sync all" and "Stop all" side by side: Stop is greyed out until something runs. */
function heroButtons(ctx: PanelContext, parent: HTMLElement): void {
	const { plugin } = ctx;
	const box = parent.createDiv({ cls: 'ccs-hero-actions' });
	const stop = box.createEl('button', { text: t('settings.overview.hero.stopAll') });
	const sync = box.createEl('button', { text: t('settings.overview.hero.syncAll'), cls: 'mod-cta' });
	// A device that does not sync itself asks the one that does; nothing runs here to stop.
	const asks = () => plugin.remote.role === 'requester';
	const draw = () => {
		if (asks()) {
			stop.hide();
			sync.disabled = false;
			sync.setText(t('settings.overview.hero.ask'));
			sync.setAttr('title', t('settings.overview.hero.askHint'));
			return;
		}
		stop.show();
		const running = plugin.syncing;
		stop.disabled = !running || plugin.stopping;
		stop.setText(plugin.stopping ? t('settings.overview.hero.stopping') : t('settings.overview.hero.stopAll'));
		stop.toggleClass('mod-warning', running && !plugin.stopping);
		stop.setAttr('title', running ? t('settings.overview.hero.stopHint') : t('settings.overview.hero.idle'));
		sync.disabled = plugin.busy;
		sync.setText(running ? t('settings.overview.hero.syncing') : t('settings.overview.hero.syncAll'));
		if (plugin.busy) sync.setAttr('title', t('settings.overview.hero.busy'));
		else sync.removeAttribute('title');
	};
	const off = plugin.onBusyChange(() => {
		if (!box.isConnected) {
			off();
			return;
		}
		draw();
	});
	stop.addEventListener('click', () => plugin.pressStop());
	sync.addEventListener('click', () => {
		if (asks()) void plugin.remote.ask();
		else if (!plugin.busy) void plugin.syncAll('manual').then(ctx.refresh);
	});
	draw();
}

export function overviewTab(ctx: PanelContext, el: HTMLElement): void {
	const s = ctx.plugin.settings;
	const hero = el.createDiv({ cls: 'ccs-hero' });
	const words = hero.createDiv();
	const chats = [...s.claude, ...s.chatgpt, ...s.lumo, ...s.gemini].reduce((n, a) => n + Object.keys(a.web.index).length, 0)
		+ s.gemini.reduce((n, a) => n + Object.keys(a.studio.index).length, 0);
	const sessions = [...s.claude, ...s.chatgpt].reduce((n, a) => n + Object.keys(a.desktop.index).length, 0);
	const hermes = s.hermes.profiles.reduce((n, p) => n + Object.keys(p.index).length, 0);
	const parts = { chats: counted('settings.overview.count.chats', chats), sessions: counted('settings.overview.count.desktopSessions', sessions), hermes: counted('settings.overview.count.hermesChats', hermes) };
	words.createDiv({ cls: 'ccs-hero-title', text: t('settings.overview.hero.title') });
	words.createDiv({ cls: 'ccs-hero-desc', text: hermes ? t('settings.overview.hero.savedWithHermes', parts) : t('settings.overview.hero.saved', parts) });
	if (s.lastAll) {
		const { text, tone } = allText(s.lastAll, s.lastRuns);
		const line = words.createDiv({ cls: `ccs-last-run is-${tone}` });
		setIcon(line.createSpan({ cls: 'ccs-glyph' }), 'history');
		line.createSpan({ cls: 'ccs-dot' });
		line.createSpan({ cls: 'ccs-last-run-text', text });
	}
	remoteStatusLine(ctx, words);
	heroButtons(ctx, hero);

	for (const provider of ['claude', 'chatgpt', 'lumo', 'gemini'] as const) {
		const head = el.createDiv({ cls: 'ccs-provider-head' });
		providerIcon(head, provider);
		head.createDiv({ cls: 'ccs-provider-name', text: PROVIDER_LABEL[provider] });
		addAccountButton(ctx, head, provider);
		const cards = el.createDiv({ cls: 'ccs-cards' });
		for (const account of accountsOf(s, provider)) accountCard(ctx, cards, provider, account);
	}

	const head = el.createDiv({ cls: 'ccs-provider-head' });
	hermesIcon(head);
	head.createDiv({ cls: 'ccs-provider-name', text: 'Hermes Agent' }); // i18n-ignore: product name
	const manage = head.createEl('button', { cls: 'ccs-add-account', attr: { 'aria-label': t('settings.overview.hermes.open') } });
	setIcon(manage.createSpan({ cls: 'ccs-glyph' }), 'settings-2');
	manage.createSpan({ text: t('settings.overview.hermes.manage') });
	manage.addEventListener('click', () => ctx.openHermes());
	hermesCard(ctx, el.createDiv({ cls: 'ccs-cards' }));
}
