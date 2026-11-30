// Chat text made safe to show in an Obsidian note as the chat showed it. Pure code, no AI.
// Applied to the raw chat text only (your messages, the AI's answers, reasoning), never to
// Markdown the plugin builds itself (callouts, embeds, links, tool-step lines).
//
// Seen live 2026-11-30 in the TAlpha test vault (reading view):
//   <word …>      read as HTML: the text disappears, or a real box appears   -> \<
//   [[x]]         a link to a note that does not exist                       -> \[\[
//   #word         a tag (CSS ids, colours like #F7AC3B)                      -> \#
//   %% … %%       hides the text between                                     -> \%\%
//   == … ==       highlights the text between (=== BEGIN … === lines)        -> \=\=
//   $5 … $10      pairs up into math, even across lines of one paragraph    -> \$
//   \( … \)       ChatGPT's math, which Obsidian does not render             -> $ … $
//   # Heading     sits at the level of the note's "## You" / "## Claude"     -> two levels down
// Fenced code, indented code, inline code and $$ math blocks are left exactly as they are.

/** How many levels the chat's own headings move down (H1 -> H3), capped at H6. */
export const HEADING_SHIFT = 2;

export interface NoteTextOptions {
	/** Pieces of the text to keep exactly as written (e.g. markers a renderer replaces later). Must be global (`g`). */
	keep?: RegExp[];
}

const FENCE_OPEN = /^((?:[ \t]*>)*[ \t]*)(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^(?:[ \t]*>)*[ \t]*(`{3,}|~{3,})[ \t]*$/;
const ATX = /^( {0,3})(#{1,6})(?=[ \t]|$)(.*)$/;
const SETEXT = /^ {0,3}(=+|-+)[ \t]*$/;
const LIST_ITEM = /^[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/;
const INDENTED = /^(?: {4}|[ \t]{0,3}\t)/;
const NOT_PARAGRAPH = /^[ \t]*(?:>|\||<)/;

// A $…$ span that is real math: LaTeX-like content (a command, ^, _, braces, =) or one letter.
// Not shell variables ($HOME_DIR/$USER) and not ${VAR}.
const MATH_SPAN = /(?<!\\)\$(?![\s${])([^$\n]*?[^\s\\$])\$(?!\d)/g;
const LATEX_LIKE = /[\\^_{}=]|^[A-Za-z]$/;
const SHELL_VAR = /^[A-Z][A-Z0-9_]+(?![a-z])/;

/** A line split into inline code spans (kept) and the text between them. */
function codeSpans(line: string): [string, boolean][] {
	const out: [string, boolean][] = [];
	let rest = line;
	for (;;) {
		const open = /`+/.exec(rest);
		if (!open) break;
		const ticks = open[0];
		// The closing run must have exactly as many backticks.
		const close = new RegExp(`(?<!\`)${ticks}(?!\`)`, 'g');
		close.lastIndex = open.index + ticks.length;
		const end = close.exec(rest);
		if (!end) {
			// No closing run: the backticks are plain text.
			out.push([rest.slice(0, open.index + ticks.length), false]);
			rest = rest.slice(open.index + ticks.length);
			continue;
		}
		if (open.index) out.push([rest.slice(0, open.index), false]);
		out.push([rest.slice(open.index, end.index + ticks.length), true]);
		rest = rest.slice(end.index + ticks.length);
	}
	if (rest) out.push([rest, false]);
	return out;
}

// Stand-in for a held piece while the rest is escaped (a private-use character, never typed).
const HOLD = '\uE0F0';
const HELD = new RegExp(`${HOLD}\\d+${HOLD}`);
const HELD_ALL = new RegExp(`${HOLD}(\\d+)${HOLD}`, 'g');

function escapePlain(text: string, keepers: RegExp[]): string {
	const keep: string[] = [];
	const hold = (s: string) => `${HOLD}${keep.push(s) - 1}${HOLD}`;
	let t = text;
	for (const re of keepers) t = t.replace(re, hold);
	t = t
		.replace(/<br\s*\/?>/gi, hold) // line breaks in table cells: meant as breaks
		.replace(/<(?:https?|mailto):[^\s<>]+>/gi, hold) // autolinks
		.replace(/\]\((?:<[^>\n]*>|[^)\s]*)(?:\s+"[^"\n]*")?\)/g, hold) // link targets
		.replace(/\bhttps?:\/\/[^\s<>]+/gi, hold) // bare web addresses
		.replace(/\\\((.+?)\\\)/g, (_m, x: string) => hold(`$${x.trim()}$`))
		.replace(/\\\[(.+?)\\\]/g, (_m, x: string) => hold(`$$${x.trim()}$$`))
		.replace(/\$\$[^$\n]+\$\$/g, hold)
		.replace(MATH_SPAN, (m, x: string) => (LATEX_LIKE.test(x) && !SHELL_VAR.test(x) ? hold(m) : m));
	t = t
		.replace(/(?<!\\)\$/g, '\\$')
		.replace(/(?<!\\)<(?=[A-Za-z/!?])/g, '\\<')
		.replace(/(?<!\\)\[\[/g, '\\[\\[')
		.replace(/(^|[\s(])#(?=[^\s#])/g, '$1\\#')
		.replace(/(?<!\\)%%/g, '\\%\\%')
		.replace(/(?<!\\)==/g, '\\=\\=');
	// Held pieces can hold other held pieces: put back until none is left.
	while (HELD.test(t)) t = t.replace(HELD_ALL, (_m, i: string) => keep[Number(i)] ?? '');
	return t;
}

function escapeLine(line: string, keepers: RegExp[]): string {
	return codeSpans(line).map(([s, code]) => (code ? s : escapePlain(s, keepers))).join('');
}

const shifted = (level: number) => '#'.repeat(Math.min(6, level + HEADING_SHIFT));

/**
 * The line-by-line walk shared by noteText and shiftHeadings. `escape` false: only the
 * headings move; lines that start an HTML block are left alone until the next blank line.
 */
function walk(md: string, escape: boolean, keepers: RegExp[]): string {
	const lines = md.replace(/\r\n?/g, '\n').split('\n');
	const out: string[] = [];
	let fence: { char: string; len: number } | null = null;
	let mathBlock = false;
	let indentedCode = false;
	let html = false;
	let inList = false;
	let blankBefore = true;
	let paraStart = -1;
	for (const line of lines) {
		const trimmed = line.trim();
		if (fence) {
			out.push(line);
			const c = FENCE_CLOSE.exec(line);
			if (c && c[1]![0] === fence.char && c[1]!.length >= fence.len) fence = null;
			continue;
		}
		if (mathBlock) {
			if (trimmed === '\\]') {
				out.push(line.replace('\\]', '$$$$'));
				mathBlock = false;
			} else {
				out.push(line);
				if (trimmed.endsWith('$$')) mathBlock = false;
			}
			continue;
		}
		if (!trimmed) {
			out.push(line);
			blankBefore = true;
			indentedCode = false;
			html = false;
			paraStart = -1;
			continue;
		}
		if (indentedCode || html) {
			out.push(line);
			blankBefore = false;
			continue;
		}
		const wasBlank = blankBefore;
		blankBefore = false;
		if (LIST_ITEM.test(line)) inList = true;
		else if (wasBlank && !INDENTED.test(line)) inList = false;
		// Indented code: after a blank line, outside a list, not continuing a paragraph.
		if (escape && wasBlank && !inList && INDENTED.test(line)) {
			indentedCode = true;
			out.push(line);
			continue;
		}
		const f = FENCE_OPEN.exec(line);
		if (f && !(f[2]![0] === '`' && f[3]!.includes('`'))) {
			fence = { char: f[2]![0]!, len: f[2]!.length };
			out.push(line);
			paraStart = -1;
			continue;
		}
		if (trimmed === '$$' || trimmed === '\\[' || (trimmed.startsWith('$$') && !trimmed.slice(2).includes('$$'))) {
			mathBlock = true;
			out.push(trimmed === '\\[' ? line.replace('\\[', '$$$$') : line);
			paraStart = -1;
			continue;
		}
		if (paraStart >= 0 && SETEXT.test(line)) {
			const level = trimmed[0] === '=' ? 1 : 2;
			const text = out.splice(paraStart).map((l) => l.trim()).join(' ');
			out.push(`${shifted(level)} ${text}`);
			paraStart = -1;
			continue;
		}
		const h = ATX.exec(line);
		if (h) {
			out.push(`${h[1]}${shifted(h[2]!.length)}${escape ? escapeLine(h[3]!, keepers) : h[3]}`);
			paraStart = -1;
			continue;
		}
		if (!escape && /^ {0,3}</.test(line)) {
			html = true;
			out.push(line);
			paraStart = -1;
			continue;
		}
		const paragraph = !inList && !NOT_PARAGRAPH.test(line) && !/^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(line);
		if (paragraph && paraStart < 0) paraStart = out.length;
		else if (!paragraph) paraStart = -1;
		out.push(escape ? escapeLine(line, keepers) : line);
	}
	return out.join('\n');
}

/**
 * Chat text as the chat showed it: HTML-like tags, wiki links, tags, comments and lone
 * dollar signs shown as written, ChatGPT's \( \) and \[ \] math as Obsidian math, and the
 * text's own headings two levels below the note's speaker headings.
 */
export function noteText(md: string, options: NoteTextOptions = {}): string {
	return walk(md, true, options.keep ?? []);
}

/** Only the headings two levels down (for Markdown the plugin built around the chat's text, e.g. ChatGPT layouts). */
export function shiftHeadings(md: string): string {
	return walk(md, false, []);
}

/** A whole message that is one JSON object or array, in a ```json block; null when it is not. */
export function jsonBlock(text: string): string | null {
	const t = text.trim();
	if (!/^[[{]/.test(t) || !/[\]}]$/.test(t)) return null;
	try {
		const v = JSON.parse(t) as unknown;
		if (v === null || typeof v !== 'object') return null;
	} catch {
		return null;
	}
	const longest = Math.max(2, ...[...t.matchAll(/`+/g)].map((m) => m[0].length));
	const fence = '`'.repeat(longest + 1);
	return `${fence}json\n${t}\n${fence}`;
}
