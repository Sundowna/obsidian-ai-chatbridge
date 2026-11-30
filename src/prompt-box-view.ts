// Puts the "## You" heading above a prompt box on the right, like the box (styles.css). The heading
// is marked from the note's text, not from what is on screen, so it stays on the right when folded
// (a folded heading hides its box). Folding, the outline and links to the heading are not touched.

import { RangeSetBuilder } from '@codemirror/state';
import { Decoration, type DecorationSet, type EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import type { Plugin } from 'obsidian';
import { isBoxedYouHeading } from './prompt-box';

/** The class a "## You" heading above a prompt box gets, in both views. */
export const YOU_HEADING_CLASS = 'ccs-you-heading';

/** The editing view (Live Preview and source mode): heading lines of the visible part. */
function headingDecorations(view: EditorView, youLine: Decoration): DecorationSet {
	const b = new RangeSetBuilder<Decoration>();
	const doc = view.state.doc;
	const line = (n: number) => (n < doc.lines ? doc.line(n + 1).text : undefined);
	for (const { from, to } of view.visibleRanges) {
		for (let pos = from; pos <= to;) {
			const l = doc.lineAt(pos);
			if (l.text.startsWith('## ') && isBoxedYouHeading(line, l.number - 1)) b.add(l.from, l.from, youLine);
			pos = l.to + 1;
		}
	}
	return b.finish();
}

/** Made when the plugin starts, not when the file is loaded. */
function youHeadings() {
	const youLine = Decoration.line({ class: YOU_HEADING_CLASS });
	return ViewPlugin.fromClass(
		class {
			decorations: DecorationSet;
			constructor(view: EditorView) {
				this.decorations = headingDecorations(view, youLine);
			}
			update(u: ViewUpdate) {
				if (u.docChanged || u.viewportChanged) this.decorations = headingDecorations(u.view, youLine);
			}
		},
		{ decorations: (v) => v.decorations },
	);
}

export function registerPromptBoxView(plugin: Plugin): void {
	plugin.registerEditorExtension(youHeadings());
	// Reading view: each heading is a block of its own; its section info gives the note's text.
	plugin.registerMarkdownPostProcessor((el, ctx) => {
		if (!el.querySelector('h2')) return;
		const info = ctx.getSectionInfo(el);
		if (!info) return;
		const lines = info.text.split('\n');
		if (isBoxedYouHeading((n) => lines[n], info.lineStart)) el.addClass(YOU_HEADING_CLASS);
	});
}
