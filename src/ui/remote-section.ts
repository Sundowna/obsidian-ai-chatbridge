// General tab, "Sync from another device": this device's role and name, where the request
// files live, and what the other device last said.

import { Setting } from 'obsidian';
import { when } from '../last-run';
import { controlFolder, MIN_GAP_MS, REQUEST_FILE, STATUS_FILE, statusText, type Role } from '../remote/protocol';
import { DEFAULT_REMOTE } from '../settings';
import { folderSetting, type PanelContext } from './fields';
import { t } from '../i18n';

/** "Last synced by Tower at …" with a coloured dot; also says when a request is still on its way. */
export function remoteStatusLine(ctx: PanelContext, parent: HTMLElement): HTMLElement {
	const { remote } = ctx.plugin;
	const line = parent.createDiv({ cls: 'ccs-last-run ccs-remote-status' });
	const draw = () => {
		line.empty();
		line.removeClass('is-ok', 'is-warn', 'is-bad');
		const pending = remote.role === 'requester' ? remote.pending : null;
		const s = remote.status;
		if (!s && !pending) {
			line.hide();
			return;
		}
		line.show();
		line.createSpan({ cls: 'ccs-dot' });
		// An answer to an older request says nothing about the one still on its way.
		if (pending && s?.requestId !== pending.id) {
			line.addClass('is-warn');
			line.createSpan({ cls: 'ccs-last-run-text', text: t('settings.remote.status.waiting', { when: when(pending.at) }) });
			return;
		}
		const { text, tone } = statusText(s!, (ms) => when(ms));
		line.addClass(`is-${tone}`);
		line.createSpan({ cls: 'ccs-last-run-text', text: remote.role === 'writer' && s!.state !== 'running' ? t('settings.remote.status.askedBy', { status: text, device: s!.requestedBy }) : text });
	};
	const off = remote.onChange(() => {
		if (!line.isConnected) {
			off();
			return;
		}
		draw();
	});
	draw();
	return line;
}

export function remoteSection(ctx: PanelContext, el: HTMLElement): void {
	const { plugin } = ctx;
	const { remote } = plugin;
	const r = plugin.settings.remote;
	const writer = remote.role === 'writer';

	new Setting(el).setName(t('settings.remote.heading')).setHeading();

	const role = new Setting(el)
		.setName(t('settings.remote.role.name'))
		.setDesc(remote.roleFixed
			? t('settings.remote.role.desc.fixed')
			: writer
				? t('settings.remote.role.desc.writer')
				: t('settings.remote.role.desc.requester'))
		.addDropdown((dd) => {
			dd.addOption('writer', t('settings.remote.role.writer')).addOption('requester', t('settings.remote.role.requester')).setValue(remote.role).onChange((v) => {
				remote.setRole(v as Role);
				ctx.refresh();
			});
			dd.setDisabled(remote.roleFixed);
		});
	remoteStatusLine(ctx, role.infoEl);
	if (!writer) {
		role.addButton((b) => b.setButtonText(t('settings.remote.askNow')).setCta().onClick(() => void remote.ask()));
	}

	new Setting(el)
		.setName(t('settings.remote.deviceName.name'))
		.setDesc(t('settings.remote.deviceName.desc'))
		.addText((field) => {
			field.setPlaceholder(remote.deviceName).setValue(remote.deviceName);
			// Saved when you leave the field, so a half-typed name is never used.
			field.inputEl.addEventListener('change', () => {
				remote.setDeviceName(field.getValue());
				field.setValue(remote.deviceName);
			});
		});

	folderSetting(
		ctx, el, t('settings.remote.folder.name'),
		t('settings.remote.folder.desc', { requestFile: REQUEST_FILE, statusFile: STATUS_FILE, defaultFolder: DEFAULT_REMOTE.folder }),
		() => r.folder,
		(p) => {
			const clean = controlFolder(p);
			if (clean) r.folder = clean;
		},
	);

	if (writer) {
		new Setting(el)
			.setName(t('settings.remote.maxAge.name'))
			.setDesc(t('settings.remote.maxAge.desc', { minutes: MIN_GAP_MS / 60_000 }))
			.addText((field) =>
				field.setValue(String(r.maxAgeHours)).onChange(async (v) => {
					const n = Number(v);
					if (!Number.isInteger(n) || n < 1 || n > 168) return;
					r.maxAgeHours = n;
					await plugin.saveSettings();
				}),
			);
	}
}
