// "Which computer is this?" (C07): asked once when this device is not yet enrolled in this vault
// (computers/store.ts `identify`). Until it is answered nothing syncs or is written by itself.

import { Modal, Setting, type App } from 'obsidian';
import type { PendingEnrolment } from '../computers/store';
import { t } from '../i18n';

export class EnrolModal extends Modal {
	constructor(app: App, private readonly pending: PendingEnrolment, private readonly choose: (choice: 'carryOn' | 'new') => void | Promise<void>) {
		super(app);
	}

	onOpen(): void {
		const p = this.pending;
		const computer = p.continueAs ?? p.newName;
		this.modalEl.addClass('ccs-enrol-modal');
		this.titleEl.setText(t('enrol.title'));
		const body =
			p.reason === 'copied' ? t('enrol.copied', { computer, name: p.newName })
			: p.reason === 'moved' ? t('enrol.moved', { computer })
			: t('enrol.joining', { name: p.newName });
		// One paragraph per line, so the choices in enrol.copied read as a list.
		for (const line of body.split('\n')) this.contentEl.createEl('p', { text: line });
		this.contentEl.createEl('p', { text: t('enrol.paused'), cls: 'setting-item-description' });
		const answer = async (choice: 'carryOn' | 'new') => {
			this.close();
			await this.choose(choice);
		};
		const row = new Setting(this.contentEl).addButton((b) => b.setButtonText(t('enrol.notNow')).onClick(() => this.close()));
		if (p.reason === 'copied') row.addButton((b) => b.setButtonText(t('enrol.new', { name: p.newName })).onClick(() => void answer('new')));
		if (p.reason === 'joining') row.addButton((b) => b.setButtonText(t('enrol.join', { name: p.newName })).setCta().onClick(() => void answer('new')));
		else row.addButton((b) => b.setButtonText(t('enrol.carryOn', { computer })).setCta().onClick(() => void answer('carryOn')));
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
