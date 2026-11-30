// The Desktop surface of an account: sessions the desktop app and CLI saved on this computer.

import { Setting } from 'obsidian';
import type { DesktopAccount } from '../accounts';
import { defaultRoots, nodeDesktopFs } from '../desktop/scan';
import type { DesktopApp } from '../desktop/types';
import type { Provider } from '../login';
import type { ChatgptAccount, ClaudeAccount } from '../settings';
import { advanced, bindSyncButton, rawFolderSetting, rawMoveRow, type PanelContext } from './fields';
import { chatFolderSetting } from './chat-folder';
import { desktopRawMoves } from '../raw-move';
import { masterRaw } from '../raw-folders';
import { hostPlatform } from '../platform';
import { desktopRun, lastRunLine } from '../last-run';
import { t } from '../i18n';

/** How this account's sessions are told apart from another account's. */
function matchText(provider: Provider, account: DesktopAccount, isFirst: boolean, several: boolean): string {
	if (!several) return '';
	const [idName, id] = provider === 'claude'
		? [t('settings.desktop.match.orgId'), (account as ClaudeAccount).web.orgId]
		: [t('settings.desktop.match.workspaceId'), (account as ChatgptAccount).web.workspaceId];
	if (isFirst) return ` ${t('settings.desktop.match.first', { id: idName })}`;
	return id
		? ` ${t('settings.desktop.match.only', { id: idName })}`
		: ` ${t('settings.desktop.match.pending', { id: idName })}`;
}

export function desktopPanel(ctx: PanelContext, el: HTMLElement, provider: Provider, account: DesktopAccount, list: readonly DesktopAccount[]): void {
	const conf = account.desktop;
	const save = () => ctx.plugin.saveSettings();
	const app: DesktopApp = provider === 'claude' ? 'claude' : 'codex';
	const appName = provider === 'claude' ? t('settings.desktop.appClaude') : t('settings.desktop.appCodex');
	const fs = nodeDesktopFs();
	const roots = fs ? defaultRoots(fs, app) : [provider === 'claude' ? '~/.claude/projects' : '~/.codex/sessions'];
	const isFirst = list[0] === account;

	const row = new Setting(el)
		.setName(t('settings.desktop.sync.name'))
		.setDesc(t('settings.desktop.sync.desc', { app: appName, count: Object.keys(conf.index).length, number: Object.keys(conf.index).length.toLocaleString() }))
		.addToggle((t) =>
			t.setValue(conf.enabled).onChange(async (v) => {
				conf.enabled = v;
				await save();
				ctx.refresh();
			}),
		);
	row.settingEl.addClass('ccs-primary-row');
	if (conf.enabled) {
		lastRunLine(row.infoEl, desktopRun(ctx.plugin.settings.lastRuns, provider, account.id));
		row.addButton((b) =>
			bindSyncButton(ctx, b.setButtonText(t('settings.desktop.syncNow')).setCta().buttonEl, () => ctx.plugin.isSyncing(provider, account.id), () => void ctx.plugin.syncAccount(provider, account, 'desktop').then(ctx.refresh)),
		);
	}
	if (!conf.enabled) return;

	const folderName = provider === 'claude' ? t('settings.desktop.folder.claude') : t('settings.desktop.folder.codex');
	chatFolderSetting(ctx, el, folderName, t('settings.desktop.folder.desc'), { kind: provider === 'claude' ? 'claude-local' : 'codex-local', id: account.id });
	if (ctx.plugin.settings.desktop.keepRaw) {
		rawFolderSetting(ctx, el, { name: t('settings.desktop.raw.name'), what: t('settings.desktop.raw.what'), partner: folderName, mirrors: true, get: () => conf.rawFolder, set: (p) => (conf.rawFolder = p) });
		rawMoveRow(ctx, el, () => desktopRawMoves(ctx.app, account, masterRaw(ctx.plugin.settings)), 'raw session file');
	}
	new Setting(el)
		.setName(t('settings.desktop.readsFrom.name'))
		.setDesc(`${t('settings.desktop.readsFrom.desc', { folders: roots.join(` ${t('settings.desktop.readsFrom.and')} `) })}${matchText(provider, account, isFirst, list.length > 1)}`);

	const more = advanced(ctx, el, `desktop-${provider}-${account.id}`);
	const userHome = hostPlatform() === 'win32' ? 'C:/Users/me' : '~';
	const example = provider === 'claude' ? `${userHome}/.claude-work/projects` : `${userHome}/.codex-work/sessions`;
	new Setting(more)
		.setName(t('settings.desktop.extra.name'))
		.setDesc(t('settings.desktop.extra.desc'))
		.addTextArea((t) =>
			t.setPlaceholder(example).setValue(conf.extraFolders.join('\n')).onChange(async (v) => {
				conf.extraFolders = v.split('\n').map((x) => x.trim()).filter(Boolean);
				await save();
			}),
		);
}
