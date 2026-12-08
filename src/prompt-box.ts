// Your messages in a box ("Show your messages in a box", on by default).
// A note keeps its "## You · <time>" heading, so the outline and folding stay as they were; the text
// under it is written as a `> [!prompt]` callout. styles.css draws that callout as a rounded box on
// the right, like the chat screens, and puts the heading above it on the right too (prompt-box-view.ts
// marks those headings). A long message is written folded (`> [!prompt]-`), with a "show" line.
// Only notes written from now on change; a note already saved changes when its chat is next written.

/** The callout type the box uses. */
export const PROMPT_CALLOUT = 'prompt';
/** The line a folded (long) message shows. Notes are written in English in every interface language. */
export const FOLD_TITLE = 'Show the whole message';
/** A message longer than this (lines or characters) is written folded. */
export const LONG_LINES = 15;
export const LONG_CHARS = 1500;

/** "## You", and "## Human" in Claude notes written before 0.59. */
export const YOU_HEADING = /^## (?:You|Human)(?:\s|$)/;
const HEADING = /^## /;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const BOX_START = /^>\s*\[!prompt\][+-]?/i;

let enabled = true;

/** Follows the setting; the plugin calls it at start and when the switch changes. */
export function setPromptBox(on: boolean): void {
	enabled = on;
}

export const promptBoxOn = (): boolean => enabled;

/** The line numbers of the note's "## " headings, not counting lines inside fenced code. */
function headingLines(lines: string[]): number[] {
	const out: number[] = [];
	let fence: string | null = null;
	lines.forEach((line, i) => {
		const f = FENCE.exec(line);
		if (f) {
			const mark = f[1] ?? '';
			if (fence === null) fence = mark;
			else if (mark[0] === fence[0] && mark.length >= fence.length) fence = null;
			return;
		}
		if (fence === null && HEADING.test(line)) out.push(i);
	});
	return out;
}

/** Each "## You" turn: its heading line and the first and last line of its text (null when it has none). */
function youTurns(lines: string[]): { heading: number; first: number; last: number }[] {
	const heads = headingLines(lines);
	const out: { heading: number; first: number; last: number }[] = [];
	heads.forEach((h, k) => {
		if (!YOU_HEADING.test(lines[h] ?? '')) return;
		const end = heads[k + 1] ?? lines.length;
		let first = h + 1;
		while (first < end && !(lines[first] ?? '').trim()) first++;
		let last = end - 1;
		while (last > first && !(lines[last] ?? '').trim()) last--;
		if (first < end) out.push({ heading: h, first, last });
	});
	return out;
}

/** The note with the text of every "## You" turn in a prompt box. A turn already in one stays as it is. */
export function boxPrompts(md: string): string {
	const lines = md.replace(/\r\n/g, '\n').split('\n');
	const turns = youTurns(lines).filter((t) => !BOX_START.test(lines[t.first] ?? ''));
	for (const t of turns.reverse()) {
		const text = lines.slice(t.first, t.last + 1);
		const long = text.length > LONG_LINES || text.join('\n').length > LONG_CHARS;
		// A line of only spaces keeps them ("> " + the spaces), so unboxing gives the note back exactly
		// and a fingerprint of the unboxed note still matches (seen in Brain 2026-12-08).
		const box = [long ? `> [!${PROMPT_CALLOUT}]- ${FOLD_TITLE}` : `> [!${PROMPT_CALLOUT}]`, ...text.map((l) => (l ? `> ${l}` : '>'))];
		lines.splice(t.first, text.length, ...box);
	}
	return lines.join('\n');
}

/** The note as it would be without prompt boxes (the inverse of boxPrompts). */
export function unboxPrompts(md: string): string {
	const lines = md.replace(/\r\n/g, '\n').split('\n');
	const turns = youTurns(lines).filter((t) => BOX_START.test(lines[t.first] ?? ''));
	for (const t of turns.reverse()) {
		let end = t.first + 1;
		while (end <= t.last && /^>/.test(lines[end] ?? '')) end++;
		const text = lines.slice(t.first + 1, end).map((l) => l.replace(/^> ?/, ''));
		lines.splice(t.first, end - t.first, ...text);
	}
	return lines.join('\n');
}

/** The note as the plugin writes it: boxed while the setting is on. */
export const asNote = (md: string): string => (enabled ? boxPrompts(md) : md);

/**
 * Is line `i` a "## You" heading whose text is in a prompt box? Decided from the note's text alone,
 * so a folded heading is still found. `line(n)` gives line n (0-based), or undefined past the end.
 */
export function isBoxedYouHeading(line: (n: number) => string | undefined, i: number): boolean {
	if (!YOU_HEADING.test(line(i) ?? '')) return false;
	for (let n = i + 1; n < i + 50; n++) {
		const l = line(n);
		if (l === undefined) return false;
		if (!l.trim()) continue;
		return BOX_START.test(l);
	}
	return false;
}
