// A Gemini chat Google leaves out of the chat list (#135): the settings name the place, link
// the chat just above it, and let a chat be saved by its own link.

import { DropdownComponent, Modal, Notice, Setting, TextComponent, setIcon, type App } from 'obsidian';
import type AIChatBridge from '../main';
import type { GeminiAccount, ListBlock } from '../settings';
import { chatIdFromLink, geminiChatUrl } from '../gemini/api';
import { withAccount } from '../accounts';
import { t } from '../i18n';
import type { PanelContext } from './fields';

const day = (iso: string | undefined): string => (iso ? new Date(iso).toLocaleDateString() : '');

/** What the box says about one place where Google stopped the list. */
export function blockText(b: ListBlock): { name: string; where: string; fix: string } {
	const date = day(b.seen);
	const name = t(b.pinned ? 'settings.web.gemini.block.pinnedName' : 'settings.web.gemini.block.name');
	if (!b.afterId) {
		return {
			name,
			where: t(b.pinned ? 'settings.web.gemini.block.topPinned' : 'settings.web.gemini.block.top', { date }),
			fix: t('settings.web.gemini.block.fixTop', { message: b.message }),
		};
	}
	const vars = { date, title: b.afterTitle ?? '', active: day(b.afterActive) };
	return {
		name,
		where: t(b.pinned ? 'settings.web.gemini.block.belowPinned' : 'settings.web.gemini.block.below', vars),
		fix: t(b.pinned ? 'settings.web.gemini.block.fixPinned' : 'settings.web.gemini.block.fix', { message: b.message }),
	};
}

/** One box per place Google stopped the list at the last sync; nothing when it read the whole list. */
export function geminiBlockRows(ctx: PanelContext, el: HTMLElement, account: GeminiAccount): void {
	for (const b of account.web.listBlocks ?? []) {
		const text = blockText(b);
		const row = new Setting(el).setName(text.name);
		row.settingEl.addClass('ccs-list-block');
		row.settingEl.setAttr('role', 'note');
		setIcon(row.nameEl.createSpan({ cls: 'ccs-list-block-icon', prepend: true }), 'alert-triangle');
		row.descEl.createDiv({ text: text.where });
		row.descEl.createDiv({ text: text.fix, cls: 'ccs-list-block-fix' });
		if (b.afterId) {
			const url = geminiChatUrl(b.afterId, account.web.googleUser);
			row.addButton((btn) => btn.setButtonText(t('settings.web.gemini.block.open')).setTooltip(url).onClick(() => window.open(url)));
		}
		row.addButton((btn) => btn.setButtonText(t('settings.web.gemini.link.button')).setCta().onClick(() => new ChatLinkModal(ctx.app, ctx.plugin, account, ctx.refresh).open()));
	}
}

/** "Save a chat by its link", with how many are saved that way. */
export function geminiLinkRow(ctx: PanelContext, el: HTMLElement, account: GeminiAccount): void {
	const n = account.web.linkedChats?.length ?? 0;
	const desc = t('settings.web.gemini.link.desc') + (n ? ` ${t('settings.web.gemini.link.count', { count: n })}` : '');
	new Setting(el)
		.setName(t('settings.web.gemini.link.name'))
		.setDesc(desc)
		.addButton((b) => b.setButtonText(t('settings.web.gemini.link.button')).onClick(() => new ChatLinkModal(ctx.app, ctx.plugin, account, ctx.refresh).open()));
}

/**
 * Paste a Gemini chat's address; the chat is added to the account's chats saved by their link
 * and saved right away (or at the next sync when one is running). With several Gemini accounts
 * and none given (the command), the dialog asks which one.
 */
export class ChatLinkModal extends Modal {
	constructor(app: App, private readonly plugin: AIChatBridge, private account: GeminiAccount | null, private readonly done: () => void = () => undefined) {
		super(app);
	}

	onOpen(): void {
		const accounts = this.plugin.settings.gemini;
		this.account ??= accounts[0] ?? null;
		this.titleEl.setText(t('modal.chatLink.title'));
		this.contentEl.createEl('p', { text: t('modal.chatLink.hint'), cls: 'setting-item-description' });
		if (accounts.length > 1) {
			new Setting(this.contentEl).setName(t('modal.chatLink.account')).addDropdown((d: DropdownComponent) => {
				for (const a of accounts) d.addOption(a.id, withAccount('Gemini', accounts, a));
				d.setValue(this.account?.id ?? accounts[0]!.id).onChange((id) => (this.account = accounts.find((a) => a.id === id) ?? this.account));
			});
		}
		const input = new TextComponent(this.contentEl).setPlaceholder(t('modal.chatLink.placeholder'));
		input.inputEl.addClass('ccs-name-input');
		const error = this.contentEl.createDiv({ cls: 'ccs-name-error' });
		const submit = async () => {
			const account = this.account;
			if (!account) return;
			const problem = addLinkedChat(account, input.getValue());
			error.setText(problem ?? '');
			if (problem) return;
			await this.plugin.saveSettings();
			this.close();
			this.done();
			if (this.plugin.isSyncing('gemini', account.id)) {
				new Notice(t('modal.chatLink.later'));
				return;
			}
			new Notice(t('modal.chatLink.savingNow'));
			await this.plugin.syncAccount('gemini', account, 'web');
			this.done();
		};
		input.inputEl.addEventListener('keydown', (e) => {
			if (e.key === 'Enter') void submit();
		});
		new Setting(this.contentEl)
			.addButton((b) => b.setButtonText(t('common.cancel')).onClick(() => this.close()))
			.addButton((b) => b.setButtonText(t('modal.chatLink.save')).setCta().onClick(() => void submit()));
		input.inputEl.focus();
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

/** Adds the chat a pasted link names to the account's chats saved by their link; the problem to show, or null. */
export function addLinkedChat(account: GeminiAccount, text: string): string | null {
	const id = chatIdFromLink(text);
	if (!id) return t('modal.chatLink.invalid');
	const linked = account.web.linkedChats ?? [];
	if (linked.includes(id)) return t('modal.chatLink.already');
	account.web.linkedChats = [...linked, id];
	return null;
}
