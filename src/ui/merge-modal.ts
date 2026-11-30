// The preview of "Merge chat copies into one note". It only reads; nothing in the vault changes
// until "Merge" is pressed.

import { Modal, Notice, Setting, type App } from 'obsidian';
import type AIChatBridge from '../main';
import { dirOf, nameOf, stemOf, type CopyKind } from '../merge';
import { linkCount, mergeReportText, previewMerge, writeMergeReport, type MergePreview, type PreviewGroup } from '../merge-run';
import { t, type TextKey } from '../i18n';

const SHOWN = 300;

const KINDS: { kind: CopyKind; name: TextKey; desc: TextKey }[] = [
	{ kind: 'updated', name: 'merge.kind.updated.name', desc: 'merge.kind.updated.desc' },
	{ kind: 'transcript', name: 'merge.kind.transcript.name', desc: 'merge.kind.transcript.desc' },
	{ kind: 'recovered', name: 'merge.kind.recovered.name', desc: 'merge.kind.recovered.desc' },
];

export class MergeModal extends Modal {
	private preview: MergePreview = { groups: [], skipped: [] };
	private readonly on: Record<CopyKind, boolean> = { updated: true, transcript: false, recovered: false };

	constructor(app: App, private readonly plugin: AIChatBridge) {
		super(app);
	}

	private selected(): PreviewGroup[] {
		return this.preview.groups.filter((g) => this.on[g.kind]);
	}

	onOpen(): void {
		this.modalEl.addClass('ccs-merge-modal');
		this.titleEl.setText(t('merge.title'));
		// Canvases are read from disk for their links, so the preview takes a moment.
		this.contentEl.createEl('p', { cls: 'setting-item-description', text: t('merge.reading') });
		void previewMerge(this.app, this.plugin.settings).then(
			(p) => {
				this.preview = p;
				this.render();
			},
			(e: unknown) => {
				this.contentEl.empty();
				this.contentEl.createEl('p', { text: t('merge.readFailed', { error: e instanceof Error ? e.message : String(e) }) });
			},
		);
	}

	private render(): void {
		const el = this.contentEl;
		el.empty();
		const all = this.preview.groups;
		if (!all.length) {
			el.createEl('p', { text: t('merge.nothing') });
			new Setting(el).addButton((b) => b.setButtonText(t('merge.close')).onClick(() => this.close()));
			return;
		}
		el.createEl('p', {
			cls: 'setting-item-description',
			text: t('merge.intro'),
		});
		for (const k of KINDS) {
			const n = all.filter((g) => g.kind === k.kind).length;
			if (!n) continue;
			new Setting(el)
				.setName(t('merge.kind.count', { kind: t(k.name), chats: n }))
				.setDesc(t(k.desc))
				.addToggle((toggle) =>
					toggle.setValue(this.on[k.kind]).onChange((v) => {
						this.on[k.kind] = v;
						this.render();
					}),
				);
		}
		const chosen = this.selected();
		const notes = chosen.reduce((n, g) => n + g.remove.length, 0);
		const versions = chosen.reduce((n, g) => n + g.olderRaws.length + g.olderNotes.length, 0);
		const links = chosen.reduce((n, g) => n + linkCount(g), 0);
		const sources = new Set(chosen.flatMap((g) => [...g.links.keys()])).size;
		el.createEl('p', { cls: 'ccs-merge-total', text: t('merge.total', { chats: chosen.length, notes, versions, links, sources }) });

		const list = el.createDiv({ cls: 'ccs-merge-list' });
		for (const g of chosen.slice(0, SHOWN)) {
			const item = list.createEl('details');
			const head = item.createEl('summary');
			head.createSpan({ cls: 'ccs-merge-name', text: stemOf(g.target) });
			head.createSpan({ cls: 'ccs-merge-count', text: ` ← ${t('merge.group.notes', { count: g.remove.length })}${linkCount(g) ? t('merge.group.links', { links: linkCount(g) }) : ''}${g.notes.length ? ' ⚠' : ''}` });
			const ul = item.createEl('ul');
			ul.createEl('li', { text: t('merge.group.folder', { folder: dirOf(g.target) }) });
			ul.createEl('li', { text: t('merge.group.textFrom', { name: nameOf(g.newest) }) });
			for (const p of g.remove) ul.createEl('li', { text: t('merge.group.trashed', { name: nameOf(p) }) });
			for (const o of [...g.olderRaws, ...g.olderNotes]) ul.createEl('li', { text: t('merge.group.versionKept', { name: nameOf(o.path) }) });
			if (g.fileMoves.length) ul.createEl('li', { text: t('merge.group.fileMoves', { files: g.fileMoves.length }) });
			for (const [source, refs] of g.links) ul.createEl('li', refs.length ? { text: t('merge.group.linksRewritten', { links: refs.length, source }) } : { cls: 'ccs-merge-warn', text: t('merge.group.linksByHand', { source }) });
			for (const n of g.notes) ul.createEl('li', { cls: 'ccs-merge-warn', text: n });
		}
		if (chosen.length > SHOWN) list.createEl('p', { cls: 'setting-item-description', text: t('merge.more', { more: chosen.length - SHOWN }) });
		if (this.preview.skipped.length) {
			el.createEl('p', { cls: 'setting-item-description', text: t('merge.skipped', { chats: this.preview.skipped.length }) });
		}

		new Setting(el)
			.addButton((b) =>
				b.setButtonText(t('merge.savePreview')).onClick(async () => {
					const path = await writeMergeReport(this.app, this.plugin.settings, 'merge preview', mergeReportText(chosen, this.preview.skipped));
					new Notice(t('merge.previewSaved', { path }), 10_000);
					await this.app.workspace.openLinkText(path, '', true);
				}),
			)
			.addButton((b) => b.setButtonText(t('common.cancel')).onClick(() => this.close()))
			.addButton((b) =>
				b.setButtonText(t('merge.run', { count: chosen.length })).setWarning().setDisabled(!chosen.length).onClick(async () => {
					this.close();
					await this.plugin.mergeCopies(chosen, this.preview.skipped);
				}),
			);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
