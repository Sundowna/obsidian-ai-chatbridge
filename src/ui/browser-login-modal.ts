// The "Use browser login" window for a ChatGPT account: four short steps, one check, then saved.

import { Modal, Notice, Setting, type App } from 'obsidian';
import type AIChatBridge from '../main';
import type { ChatgptAccount } from '../settings';
import { probeAuthSession } from '../chatgpt/api';
import { browserLoginSecretId, browserLoginText, checkBrowserLogin, SESSION_COOKIE_NAME } from '../chatgpt/browser-login';
import { deviceUserAgent, hasLoginWindows, loginUserAgent } from '../login';
import { loginRef } from '../accounts';
import { appendText, t } from '../i18n';

export class BrowserLoginModal extends Modal {
	constructor(
		app: App,
		private readonly plugin: AIChatBridge,
		private readonly account: ChatgptAccount,
		private readonly label: string,
		private readonly done: () => void,
	) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		this.titleEl.setText(t('login.browser.title', { account: this.label }));
		contentEl.addClass('ccs-browser-login');
		contentEl.createEl('p', {
			cls: 'setting-item-description',
			text: t('login.browser.intro'),
		});

		const steps = contentEl.createEl('ol', { cls: 'ccs-browser-login-steps' });
		const step1 = steps.createEl('li');
		const open = createEl('button', { text: t('login.browser.openSite') });
		open.addEventListener('click', () => window.open('https://chatgpt.com/', '_blank'));
		appendText(step1, 'login.browser.step1', { button: open });

		steps.createEl('li', { text: t('login.browser.step2') });

		const step3 = steps.createEl('li');
		const copyName = createEl('button', { text: t('login.browser.copyName'), attr: { 'aria-label': t('login.browser.copyNameLabel', { name: SESSION_COOKIE_NAME }) } });
		copyName.addEventListener('click', () => {
			void navigator.clipboard.writeText(SESSION_COOKIE_NAME).then(() => copyName.setText(t('login.browser.copied')));
		});
		appendText(step3, 'login.browser.step3', { name: createEl('code', { text: SESSION_COOKIE_NAME }), button: copyName });

		steps.createEl('li', { text: t('login.browser.step4') });

		const secretBox = (name: string, desc: string, placeholder: string): HTMLInputElement => {
			let el!: HTMLInputElement;
			new Setting(contentEl).setName(name).setDesc(desc).addText((text) => {
				el = text.inputEl;
				el.type = 'password';
				el.autocomplete = 'off';
				el.spellcheck = false;
				text.setPlaceholder(placeholder);
			});
			return el;
		};
		const first = secretBox(t('login.browser.value0.name'), t('login.browser.value0.desc'), 'eyJhbGciOi…');
		const second = secretBox(t('login.browser.value1.name'), t('login.browser.value1.desc'), t('login.browser.value1.placeholder'));
		const input = { get value() { return browserLoginText(first.value, second.value); } };
		contentEl.createEl('p', { cls: 'setting-item-description', text: t('login.browser.windowWins') });
		const status = contentEl.createDiv({ cls: 'ccs-browser-login-status', attr: { 'aria-live': 'polite' } });

		const ref = loginRef('chatgpt', this.account);
		const ua = hasLoginWindows() ? loginUserAgent(ref) : deviceUserAgent();
		let busy = false;
		const check = async (button: HTMLButtonElement) => {
			if (busy) return;
			busy = true;
			button.disabled = true;
			button.setText(t('login.browser.checking'));
			status.removeClass('mod-success', 'mod-warning');
			status.setText(t('login.browser.asking'));
			try {
				const pasted = input.value;
				const r = await checkBrowserLogin(pasted, (cookie) => probeAuthSession(cookie, ua));
				status.setText(r.kind === 'works' ? `✓ ${r.message}` : r.message);
				status.addClass(r.kind === 'works' ? 'mod-success' : 'mod-warning');
				if (r.kind === 'works') {
					const g = this.account.web;
					g.secretId = browserLoginSecretId(g.secretId, this.account.id);
					this.app.secretStorage.setSecret(g.secretId, pasted.trim());
					await this.plugin.saveSettings();
					new Notice(t('login.browser.saved', { account: this.label }));
					this.done();
					window.setTimeout(() => this.close(), 1200);
				}
			} finally {
				busy = false;
				button.disabled = false;
				button.setText(t('login.browser.checkAndSave'));
			}
		};
		const actions = new Setting(contentEl);
		actions.addButton((b) => b.setButtonText(t('common.cancel')).onClick(() => this.close()));
		actions.addButton((b) => {
			b.setButtonText(t('login.browser.checkAndSave')).setCta().onClick(() => void check(b.buttonEl));
			for (const box of [first, second]) {
				box.addEventListener('keydown', (e) => {
					if (e.key === 'Enter') void check(b.buttonEl);
				});
			}
		});
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
