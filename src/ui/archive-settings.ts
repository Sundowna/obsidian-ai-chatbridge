import { Notice, Platform, Setting, type ToggleComponent } from 'obsidian';
import { accountsOf, SITE_LABEL, withAccount } from '../accounts';
import type { ChatgptAccount, ClaudeAccount } from '../settings';
import type { PanelContext } from './fields';
import { ConfirmModal } from './modals';
import { t } from '../i18n';

export function archiveSettings(ctx: PanelContext, el: HTMLElement, provider: 'claude' | 'chatgpt', account: ClaudeAccount | ChatgptAccount): void {
	const { web } = account;
	const { plugin } = ctx;
	let separate: ToggleComponent | undefined;
	let change = 0;
	const chooseWhen = () => {
		if (Platform.isMobile) return; // The next sync on the computer uses the new setting.
		const label = withAccount(SITE_LABEL[provider], accountsOf(plugin.settings, provider), account);
		const cooldown = 'cooldownUntil' in web ? web.cooldownUntil ?? 0 : 0;
		const waiting = cooldown > Date.now();
		const body = waiting
			? t('settings.archive.separate.bodyCooldown', { time: new Date(cooldown).toLocaleTimeString() })
			: t('settings.archive.separate.body', { account: label });
		new ConfirmModal(ctx.app, t('settings.archive.separate.name'), body, t('settings.archive.separate.now'), () => {
			void plugin.syncArchivedNow(provider, account.id).catch(() => {
				new Notice(t('settings.archive.separate.startFailed'));
			}).finally(ctx.refresh);
		}, 'cta', t('settings.archive.separate.nextSync')).open();
	};
	new Setting(el)
		.setName(t('settings.archive.include.name'))
		.setDesc(provider === 'claude' ? t('settings.archive.include.descClaude') : t('settings.archive.include.desc'))
		.addToggle((t) => t.setValue(web.includeArchived === true).onChange(async (value) => {
			const current = ++change;
			const reactivating = value && web.separateArchived === true;
			web.includeArchived = value;
			separateRow.settingEl.toggleClass('ccs-hidden', !value);
			separate?.setValue(web.separateArchived === true).setDisabled(!value);
			await plugin.saveSettings();
			if (reactivating && change === current) chooseWhen();
		}));
	const separateRow = new Setting(el)
		.setName(t('settings.archive.separate.name'))
		.setDesc(t('settings.archive.separate.desc'))
		.addToggle((toggle) => {
			separate = toggle.setValue(web.separateArchived === true).setDisabled(web.includeArchived !== true);
			toggle.onChange(async (value) => {
				if (!web.includeArchived) return;
				const current = ++change;
				web.separateArchived = value;
				await plugin.saveSettings();
				if (change !== current) return;
				if (value) chooseWhen();
				else void plugin.restoreArchivedNow(provider, account.id).catch(() => {
					new Notice(t('settings.archive.separate.restoreFailed'));
				}).finally(ctx.refresh);
			});
		});
	separateRow.settingEl.addClass('ccs-sub-setting');
	separateRow.settingEl.toggleClass('ccs-hidden', web.includeArchived !== true);
}
