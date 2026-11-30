// ChatGPT's older answer blocks as the note shows them. Pure code, no AI.
//   :::writing{variant="email" subject="…"} … :::   a draft to copy (email, document) -> a quote callout named after it
//   :::contextList … :::                           a card in a list (a film, a place)  -> its text; 【{"image_fetch": "…"}】 -> a picture line
// The text inside goes through noteText like any other chat text. Blocks inside code are left alone.

import { noteText, type NoteTextOptions } from '../note-text';

// ChatGPT sometimes leaves an invisible marker character (private use, e.g. U+E206) at the end of the line.
const OPEN = /^:::([\w-]+)(?:\{([^}]*)\})?[ \t\uE000-\uF8FF]*$/;
const CLOSE = /^:::[ \t\uE000-\uF8FF]*$/;
const FENCE = /^[ \t]*(`{3,}|~{3,})/;

const attr = (attrs: string, name: string): string | undefined => new RegExp(`\\b${name}="([^"]*)"`).exec(attrs)?.[1];

/** One line, safe as a callout title. */
const titleText = (s: string): string => noteText(s.replace(/\s+/g, ' ').trim()).replace(/^#+\s*/, '');

const quoted = (md: string): string[] => md.split('\n').map((l) => (l ? `> ${l}` : '>'));

function writingBlock(attrs: string, body: string, options: NoteTextOptions): string {
	const title = attr(attrs, 'title') ?? attr(attrs, 'subject');
	const kind = attr(attrs, 'variant') === 'email' ? 'Email' : 'Draft';
	const head = `> [!quote] ${title ? `${kind}: ${titleText(title)}` : kind}`;
	return [head, ...quoted(noteText(body.replace(/^\n+|\n+$/g, ''), options))].join('\n');
}

function contextBlock(body: string, options: NoteTextOptions): string {
	const kept = body.replace(/【\{"image_fetch":\s*"([^"]*)"\}】/g, (_m, what: string) => `\uE0F1${what}\uE0F1`);
	return noteText(kept.replace(/^\n+|\n+$/g, ''), options)
		.replace(/\uE0F1([^\uE0F1]*)\uE0F1/g, (_m, what: string) => `*(Image: ${titleText(what) || 'picture'}, not saved)*`);
}

/** The text (ChatGPT, Codex) with ChatGPT's :::blocks drawn and everything else shown as written (noteText). */
export function gptNoteText(md: string, options: NoteTextOptions = {}): string {
	const lines = md.replace(/\r\n?/g, '\n').split('\n');
	// Pieces of the answer, joined by one blank line: text between blocks (its blank lines at
	// either end dropped; these edges are never inside code) and the drawn blocks.
	const out: string[] = [];
	let plain: string[] = [];
	let fence: string | null = null;
	const flush = () => {
		const text = plain.join('\n').replace(/^([ \t]*\n)+/, '').replace(/(\n[ \t]*)+$/, '');
		if (text.trim()) out.push(noteText(text, options));
		plain = [];
	};
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i]!;
		const f = FENCE.exec(line);
		if (fence) {
			if (f && f[1]![0] === fence[0] && f[1]!.length >= fence.length && !line.trim().slice(f[1]!.length).trim()) fence = null;
			plain.push(line);
			continue;
		}
		if (f) {
			fence = f[1]!;
			plain.push(line);
			continue;
		}
		const open = OPEN.exec(line);
		const kind = open?.[1];
		if (kind === 'writing' || kind === 'contextList') {
			const end = lines.findIndex((l, k) => k > i && CLOSE.test(l));
			if (end > i) {
				flush();
				const body = lines.slice(i + 1, end).join('\n');
				out.push(kind === 'writing' ? writingBlock(open![2] ?? '', body, options) : contextBlock(body, options));
				i = end;
				continue;
			}
		}
		plain.push(line);
	}
	flush();
	return out.join('\n\n');
}
