// What claude.ai's tool steps show in the chat (issue #119), read from the chat JSON asked for
// with render_all_tools=true. Pure code, testable offline.
//
// Seen live 2026-11-30 (25 chats):
//   tool_result.content[] { type: "image", file_uuid, preview_url, thumbnail_url }  screenshots of tools
//   tool_result.content[] { type: "image_gallery", images[] { url, title, page_url, … } }  image search
//   tool_result.content[] { type: "knowledge", title, url, metadata { site_name, … } }  web search / fetch sources
//   tool_result.content[] { type: "text", text }  everything else
//   tool_use { name: "…show_widget", input { title, widget_code } }  a drawn widget (SVG or HTML)
// Seen 2026-11-05 (a research report, found missing from its note 2026-12-12):
//   tool_use { name: "artifacts", input { command: "create", id, type: "text/markdown", title, content, language, md_citations } }
//   an artifact written into the chat; "rewrite" replaces its content, "update" swaps old_str for new_str
// Which steps are shown is decided by the kind of result, which stays the same whatever the tool
// is called; only the widget needs its tool name. Unknown kinds are counted, never guessed.

import type { Chat, ContentBlock } from './types';
import type { FileTask } from './files';
import { isUuid } from './schema';
import { noteText } from './note-text';

/** Result kinds the note knows how to show (or knowingly leaves to the tool-step count). */
export const KNOWN_RESULT_KINDS = new Set(['text', 'image', 'image_gallery', 'knowledge']);

/** Longest string kept inside a tool step in the raw file; longer ones are cut (Codex keeps 50,000 too). */
export const RAW_TOOL_TEXT_LIMIT = 50_000;

/** A step of claude.ai's own artifacts tool (a report, a document, code, a drawing written into the chat). */
export function isArtifactStep(b: ContentBlock): boolean {
	return b.type === 'tool_use' && b.name === 'artifacts' && str(obj(b.input)?.id) !== '';
}

/** An artifact as the chat holds it after its last step. */
export interface ChatArtifact {
	id: string;
	title: string;
	/** Its file name beside the note. */
	name: string;
	isImage: boolean;
	content: string;
	/** Index key of the saved file; a later version of the artifact gets a new key, so it is saved too. */
	key: string;
}

const CODE_ENDINGS: Record<string, string> = { python: 'py', javascript: 'js', typescript: 'ts', jsx: 'jsx', tsx: 'tsx', html: 'html', css: 'css', json: 'json', bash: 'sh', shell: 'sh', sql: 'sql', java: 'java', c: 'c', cpp: 'cpp', csharp: 'cs', go: 'go', rust: 'rs', ruby: 'rb', php: 'php', swift: 'swift', kotlin: 'kt', yaml: 'yml', markdown: 'md', xml: 'xml' };

/** The file ending for an artifact's type (claude.ai's own type names), "txt" when unknown. */
function artifactEnding(type: string, language: string): string {
	if (type === 'text/markdown') return 'md';
	if (type === 'text/html') return 'html';
	if (type === 'image/svg+xml') return 'svg';
	if (type === 'application/vnd.ant.mermaid') return 'mmd';
	if (type === 'application/vnd.ant.react') return 'jsx';
	return CODE_ENDINGS[language.toLowerCase()] ?? 'txt';
}

/**
 * The artifacts written into a chat, each as its last step left it (every branch, in the order
 * stored). "create" and "rewrite" set the content, "update" swaps one piece of it; a step that
 * cannot be applied (no content yet, the piece not found) changes nothing. Nothing is guessed.
 */
export function chatArtifacts(chat: Chat): Map<string, ChatArtifact> {
	const state = new Map<string, { title: string; type: string; language: string; content: string; versions: number }>();
	for (const m of chat.chat_messages) {
		for (const b of m.content ?? []) {
			if (!isArtifactStep(b)) continue;
			const input = obj(b.input)!;
			const id = str(input.id);
			const had = state.get(id);
			let content: string | undefined;
			if (input.command === 'update') {
				const from = str(input.old_str);
				if (had && from && typeof input.new_str === 'string' && had.content.includes(from)) content = had.content.replace(from, () => str(input.new_str));
			} else if (typeof input.content === 'string') {
				content = input.content;
			}
			if (content === undefined) continue;
			state.set(id, {
				title: str(input.title).trim() || had?.title || 'Artifact',
				type: str(input.type) || had?.type || '',
				language: str(input.language) || had?.language || '',
				content,
				versions: (had?.versions ?? 0) + 1,
			});
		}
	}
	const out = new Map<string, ChatArtifact>();
	for (const [id, a] of state) {
		const ending = artifactEnding(a.type, a.language);
		const name = a.title.toLowerCase().endsWith(`.${ending}`) ? a.title : `${a.title}.${ending}`;
		out.set(id, { id, title: a.title, name, isImage: ending === 'svg', content: a.content, key: `artifact:${id}:${a.versions}` });
	}
	return out;
}

/** Width of an image-search picture in the note. */
export const GALLERY_WIDTH = 240;

const obj = (x: unknown): Record<string, unknown> | null => (typeof x === 'object' && x !== null && !Array.isArray(x) ? (x as Record<string, unknown>) : null);
const arr = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const str = (x: unknown): string => (typeof x === 'string' ? x : '');

/** A widget's tool step: its name ends in "show_widget" (prefixes vary: "visualize:" in plain chats, "mcp__visualize__" in Claude Code). */
export function isWidgetStep(b: ContentBlock): boolean {
	return b.type === 'tool_use' && typeof b.name === 'string' && /(^|[_:])show_widget$/.test(b.name) && typeof obj(b.input)?.widget_code === 'string';
}

/** Index key of a widget saved as a file. */
export const widgetKey = (b: ContentBlock): string => `widget:${str(b.id) || str(obj(b.input)?.title)}`;

/** "svg" when the widget is one SVG picture, else "html". */
export function widgetFormat(code: string): 'svg' | 'html' {
	return /^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(code) && /<\/svg>\s*$/i.test(code) ? 'svg' : 'html';
}

/**
 * claude.ai's widget colour ramps (50, 200, 600, 800, 100 stops), as its widget guide lists them
 * (seen 2026-11-30). A widget relies on the chat page for these classes; a saved file brings its own.
 */
const RAMPS: Record<string, [string, string, string, string, string]> = {
	purple: ['#EEEDFE', '#AFA9EC', '#534AB7', '#3C3489', '#CECBF6'],
	teal: ['#E1F5EE', '#5DCAA5', '#0F6E56', '#085041', '#9FE1CB'],
	coral: ['#FAECE7', '#F0997B', '#993C1D', '#712B13', '#F5C4B3'],
	pink: ['#FBEAF0', '#ED93B1', '#993556', '#72243E', '#F4C0D1'],
	gray: ['#F1EFE8', '#B4B2A9', '#5F5E5A', '#444441', '#D3D1C7'],
	blue: ['#E6F1FB', '#85B7EB', '#185FA5', '#0C447C', '#B5D4F4'],
	green: ['#EAF3DE', '#97C459', '#3B6D11', '#27500A', '#C0DD97'],
	amber: ['#FAEEDA', '#EF9F27', '#854F0B', '#633806', '#FAC775'],
	red: ['#FCEBEB', '#F09595', '#A32D2D', '#791F1F', '#F7C1C1'],
};

function widgetStyle(): string {
	const shapes = (c: string) => `.c-${c}>rect,.c-${c}>circle,.c-${c}>ellipse,.c-${c}>polygon,rect.c-${c},circle.c-${c},ellipse.c-${c}`;
	const light: string[] = [];
	const dark: string[] = [];
	for (const [c, [s50, s200, s600, s800, s100]] of Object.entries(RAMPS)) {
		light.push(`${shapes(c)}{fill:${s50};stroke:${s600}}.c-${c}>.t,.c-${c}>.th{fill:${s800}}.c-${c}>.ts{fill:${s600}}`);
		dark.push(`${shapes(c)}{fill:${s800};stroke:${s200}}.c-${c}>.t,.c-${c}>.th{fill:${s100}}.c-${c}>.ts{fill:${s200}}`);
	}
	return [
		'svg{--p:#2C2C2A;--s:#5F5E5A;--t:#888780;--b:#B4B2A9;--bg2:#FFFFFF;--text-primary:var(--p);--text-secondary:var(--s);--text-muted:var(--t);--border:var(--b);--surface-1:#F8F8F6;--surface-2:#FFFFFF;font-family:system-ui,sans-serif}',
		'.t,.th{font-size:14px;fill:var(--p)}.th{font-weight:500}.ts{font-size:12px;fill:var(--s)}',
		'.box{fill:var(--surface-1);stroke:var(--b)}.arr{stroke:var(--t);stroke-width:1.5;fill:none}.leader{stroke:var(--t);stroke-width:.5;stroke-dasharray:4 3;fill:none}',
		...light,
		`@media (prefers-color-scheme:dark){svg{--p:#F1EFE8;--s:#B4B2A9;--t:#888780;--b:#5F5E5A;--bg2:#2C2C2A;--surface-1:#2C2C2A;--surface-2:#2C2C2A}${dark.join('')}}`,
	].join('');
}

/**
 * A widget's SVG as a file that shows on its own: with the SVG namespace (without it nothing
 * shows) and claude.ai's widget classes (colours, text sizes, arrows) defined inside it.
 */
export function standaloneSvg(code: string): string {
	return code.replace(/<svg\b([^>]*)>/i, (_m, found: string) => {
		let attrs = found;
		const ns = /\sxmlns=/.test(attrs) ? '' : ' xmlns="http://www.w3.org/2000/svg"';
		// "100%" fills the chat's column; a file on its own needs a real size, else it shows tiny.
		const box = /\sviewBox="\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)\s*"/i.exec(attrs);
		if (box && !/\swidth="\s*\d+(\.\d+)?(px)?\s*"/i.test(attrs)) {
			attrs = attrs.replace(/\s(width|height)="[^"]*"/gi, '') + ` width="${box[1]}" height="${box[2]}"`;
		}
		return `<svg${ns}${attrs}><style>${widgetStyle()}</style>`;
	});
}

/**
 * An interactive widget as a page a browser opens on its own: claude.ai's page colours and fonts
 * it relies on, light and dark. The widget's own code is kept as it was.
 */
export function standaloneHtml(code: string, title: string): string {
	const esc = title.replace(/[<>&"]/g, (ch) => `&#${ch.charCodeAt(0)};`);
	const vars = ':root{--text-primary:#2C2C2A;--text-secondary:#5F5E5A;--text-muted:#888780;--border:#D3D1C7;--border-strong:#B4B2A9;--surface-0:#F1EFE8;--surface-1:#F8F8F6;--surface-2:#FFFFFF;--bg-neutral:#F1EFE8;--radius:8px;--font-sans:system-ui,sans-serif;--font-mono:ui-monospace,monospace;--p:var(--text-primary);--s:var(--text-secondary);--t:var(--text-muted);--b:var(--border);--bg2:var(--surface-2)}'
		+ '@media (prefers-color-scheme:dark){:root{--text-primary:#F1EFE8;--text-secondary:#B4B2A9;--text-muted:#888780;--border:#444441;--border-strong:#5F5E5A;--surface-0:#1F1F1E;--surface-1:#2C2C2A;--surface-2:#2C2C2A;--bg-neutral:#2C2C2A}}'
		+ 'body{margin:24px auto;max-width:720px;padding:0 16px;font:16px/1.6 var(--font-sans);color:var(--text-primary);background:var(--surface-1)}';
	return `<!doctype html>\n<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc}</title><style>${vars}</style></head><body>\n${code}\n</body></html>\n`;
}

/** The items a tool result holds (content may be one object or a list). */
export function resultItems(b: ContentBlock): Record<string, unknown>[] {
	const c = b.content;
	return (Array.isArray(c) ? c : [c]).map(obj).filter((x): x is Record<string, unknown> => x !== null);
}

/**
 * Files the tool steps show: pictures tools returned (fetched by their file ID, like uploads),
 * pictures in a message that are not in its file list, widgets and artifacts written into the
 * chat (both saved from the chat itself, no download). Every branch, each once.
 */
export function toolFiles(chat: Chat): FileTask[] {
	const seen = new Set<string>();
	const out: FileTask[] = [];
	let pictures = 0;
	for (const m of chat.chat_messages) {
		const listed = new Set([...(m.files ?? []), ...(m.attachments ?? [])].map((f) => f.file_uuid));
		for (const b of m.content ?? []) {
			const pics: unknown[] = b.type === 'image' && !listed.has(str(b.file_uuid)) ? [b.file_uuid] : b.type === 'tool_result' ? resultItems(b).filter((it) => it.type === 'image').map((it) => it.file_uuid) : [];
			for (const id of pics) {
				if (!isUuid(id) || seen.has(id)) continue;
				seen.add(id);
				out.push({ fileUuid: id, name: `Picture ${++pictures}.png`, kind: 'artifact', isImage: true });
			}
			for (const f of sentFileIds(b)) {
				if (seen.has(f.id)) continue;
				seen.add(f.id);
				out.push({ fileUuid: f.id, name: f.name, kind: 'artifact', isImage: /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(f.name), sent: true });
			}
			if (isWidgetStep(b)) {
				const key = widgetKey(b);
				if (seen.has(key)) continue;
				seen.add(key);
				const input = obj(b.input)!;
				const code = str(input.widget_code);
				const title = str(input.title).trim() || 'Widget';
				const svg = widgetFormat(code) === 'svg';
				out.push({ fileUuid: key, name: `${title}.${svg ? 'svg' : 'html'}`, kind: 'artifact', isImage: svg, text: svg ? standaloneSvg(code) : standaloneHtml(code, title) });
			}
		}
	}
	for (const a of chatArtifacts(chat).values()) out.push({ fileUuid: a.key, name: a.name, kind: 'artifact', isImage: a.isImage, text: a.content });
	return out;
}

/** Result kinds in the chat that the note does not know, for the sync log. */
export function unknownResultKinds(chat: Chat): string[] {
	const kinds = new Set<string>();
	for (const m of chat.chat_messages) {
		for (const b of m.content ?? []) {
			if (b.type !== 'tool_result') continue;
			for (const it of resultItems(b)) {
				const k = str(it.type);
				if (k && !KNOWN_RESULT_KINDS.has(k)) kinds.add(k);
			}
		}
	}
	return [...kinds];
}

/** Did this saved chat lose its tool steps to claude.ai's placeholder (saved before issue #119)? */
export function hasToolPlaceholders(raw: string): boolean {
	return raw.includes('This block is not supported on your current device yet');
}

/**
 * Cuts every string longer than RAW_TOOL_TEXT_LIMIT inside tool steps (their input and result),
 * in place. Text, reasoning and files are never touched. Returns how many strings were cut.
 */
export function cutLongToolText(json: unknown): number {
	let cut = 0;
	const walk = (x: unknown, depth: number): unknown => {
		if (depth > 12) return x;
		if (typeof x === 'string') {
			if (x.length <= RAW_TOOL_TEXT_LIMIT) return x;
			cut++;
			return `${x.slice(0, RAW_TOOL_TEXT_LIMIT)}\n… [cut by AI ChatBridge: ${x.length - RAW_TOOL_TEXT_LIMIT} more characters]`;
		}
		if (Array.isArray(x)) {
			for (let i = 0; i < x.length; i++) x[i] = walk(x[i], depth + 1);
			return x;
		}
		const o = obj(x);
		if (o) for (const k of Object.keys(o)) o[k] = walk(o[k], depth + 1);
		return x;
	};
	for (const m of arr(obj(json)?.chat_messages)) {
		for (const b of arr(obj(m)?.content)) {
			const block = obj(b);
			if (!block) continue;
			if (block.type === 'tool_use') block.input = walk(block.input, 0);
			else if (block.type === 'tool_result') {
				block.content = walk(block.content, 0);
				if ('display_content' in block) block.display_content = walk(block.display_content, 0);
			}
		}
	}
	return cut;
}

/** A web address safe to link: http(s) only. */
export function webUrl(x: unknown): string | null {
	const u = str(x).trim();
	return /^https?:\/\/[^\s<>]+$/i.test(u) ? u : null;
}

/** Text safe inside a Markdown link or picture label. */
export function label(x: unknown, fallback: string): string {
	const t = str(x).replace(/[\r\n]+/g, ' ').replace(/[[\]|]/g, ' ').replace(/\s+/g, ' ').trim();
	return t || fallback;
}

/** A web page an answer or a tool step is based on. */
export interface WebSource {
	title: string;
	url: string;
	site?: string;
}

/** The sources with a web address, each address once. */
export function cleanSources(list: { title?: unknown; url?: unknown; site?: unknown }[]): WebSource[] {
	const out = new Map<string, WebSource>();
	for (const x of list) {
		const url = webUrl(x.url);
		if (!url || out.has(url)) continue;
		const site = label(x.site, '');
		out.set(url, { title: label(x.title, ''), url, ...(site ? { site } : {}) });
	}
	return [...out.values()];
}

/** The folded list of sources a note shows. */
export function sourcesCallout(list: WebSource[]): string {
	const lines = list.map((x) => `> - [${x.title || x.site || 'source'}](<${x.url}>)${x.site && x.title ? ` · ${x.site}` : ''}`);
	return [`> [!info]- Sources (${list.length})`, ...lines].join('\n');
}

/** Pictures of an image search: each small, linked to its page. Empty when none has a web address. */
export function galleryLine(pics: { url?: unknown; page?: unknown; title?: unknown }[]): string {
	return pics.flatMap((p) => {
		const url = webUrl(p.url);
		if (!url) return [];
		const img = `![${label(p.title, 'picture')}|${GALLERY_WIDTH}](<${url}>)`;
		const page = webUrl(p.page);
		return [page ? `[${img}](<${page}>)` : img];
	}).join(' ');
}

/**
 * The pages a Claude Code search or fetch step read, from its call and its result's text. Seen
 * 2026-12-02: WebSearch answers 'Links: [{"title","url"}]' on one line (desktop), or a title line
 * followed by its address line (claude.ai); WebFetch names its page only in the call.
 */
export function webStepSources(name: unknown, input: unknown, result: unknown, failed: boolean): WebSource[] {
	if (failed) return [];
	if (name === 'WebFetch') {
		const url = webUrl(obj(input)?.url);
		return url ? cleanSources([{ url, title: url.replace(/^https?:\/\/(www\.)?/i, '').replace(/[?#].*$/, '').replace(/\/$/, '') }]) : [];
	}
	if (name !== 'WebSearch') return [];
	const text = typeof result === 'string' ? result : arr(result).map((x) => str(obj(x)?.text)).join('\n');
	const json = /^Links: (\[.*\])\s*$/m.exec(text)?.[1];
	if (json) {
		try {
			return cleanSources(arr(JSON.parse(json)).map((x) => obj(x) ?? {}));
		} catch {
			return [];
		}
	}
	return cleanSources([...text.matchAll(/^(\S.*)\r?\n(https?:\/\/\S+)[ \t]*$/gm)].map((m) => ({ title: m[1], url: m[2] })));
}

/** Files a SendUserFile step sent: "  <path> → file_uuid: <id>" lines in its result (seen 2026-12-02). */
export function sentFileIds(result: ContentBlock): { name: string; id: string }[] {
	if (result.type !== 'tool_result' || result.name !== 'SendUserFile') return [];
	const text = resultItems(result).map((x) => str(x.text)).join('\n');
	return [...text.matchAll(/^\s*(\S.*?) → file_uuid: ([0-9a-f-]{36})\s*$/gm)]
		.filter((m) => isUuid(m[2]))
		.map((m) => ({ name: m[1]!.replace(/\\/g, '/').split('/').pop()!, id: m[2]! }));
}

/** One line of chat text inside Markdown the plugin builds. */
const line = (x: unknown): string => noteText(str(x).replace(/\s+/g, ' ').trim()).replace(/\|/g, '/').replace(/^#+\s*/, '');

/**
 * claude.ai's own display steps as Markdown (seen 2026-12-02; tool prefixes vary): a chart as a
 * table of its numbers, a map as its places, link previews and starter tasks as lists. Null when
 * the step is none of these or holds nothing readable.
 */
export function displayStep(b: ContentBlock): string | null {
	if (b.type !== 'tool_use' || typeof b.name !== 'string') return null;
	const kind = /(?:^|[_:])(chart|places_map|link_preview|starter_tasks)_display_v\d+$/.exec(b.name)?.[1];
	const input = obj(b.input);
	if (!kind || !input) return null;
	if (kind === 'chart') {
		const series = arr(input.series).map((x) => ({ name: line(obj(x)?.name), values: arr(obj(x)?.values) })).filter((x) => x.values.length);
		if (!series.length) return null;
		const x = arr(obj(input.x_axis)?.data);
		const cell = (v: unknown) => (typeof v === 'number' ? String(v) : line(v));
		const rows = Array.from({ length: Math.max(x.length, ...series.map((q) => q.values.length)) }, (_v, i) => `| ${[cell(x[i]), ...series.map((q) => cell(q.values[i]))].join(' | ')} |`);
		const about = [str(input.style) ? `${line(input.style)} chart` : 'chart', line(obj(input.y_axis)?.title)].filter(Boolean).join(', ');
		return [`**${line(input.title) || 'Chart'}** (${about})`, '', `|  | ${series.map((q) => q.name).join(' | ')} |`, `| --- |${series.map(() => ' --- |').join('')}`, ...rows].join('\n');
	}
	const items = kind === 'places_map' ? arr(input.locations) : kind === 'link_preview' ? arr(input.links) : arr(input.tasks);
	const lines = items.flatMap((x) => {
		const it = obj(x);
		if (!it) return [];
		if (kind === 'places_map') {
			const { latitude: lat, longitude: lon } = it;
			if (typeof lat !== 'number' || typeof lon !== 'number') return [];
			return [`- 📍 [${label(it.name, 'place')}](<https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=16/${lat}/${lon}>)${line(it.notes) ? ` – ${line(it.notes)}` : ''}`];
		}
		if (kind === 'link_preview') {
			const url = webUrl(it.url);
			return url ? [`- [${label(it.title, 'link')}](<${url}>)${line(it.snippet) ? ` – ${line(it.snippet)}` : ''}`] : [];
		}
		return line(it.title) ? [`- **${line(it.title)}**${line(it.description) ? ` – ${line(it.description)}` : ''}`] : [];
	});
	return lines.length ? lines.join('\n') : null;
}

/** Marks where a drawing stood in an answer; the renderer replaces it (kept as written by noteText). */
const DRAWING = /\uE000SVG(\d+)\uE000/g;
export const DRAWING_MARKER = /\uE000SVG\d+\uE000/g;

/**
 * Drawings written into an answer as <svg>…</svg> (Gemini, AI Studio), taken out of the text.
 * Code blocks and inline code stay as written. Google turns the namespace address into a Markdown
 * link ("[http…](http…)", seen 2026-12-02): undone.
 */
export function takeDrawings(text: string): { text: string; svgs: string[] } {
	const svgs: string[] = [];
	const out = text.split(/(```[^]*?(?:```|$)|`[^`\n]*`)/).map((piece, i) => (i % 2 ? piece : piece.replace(/<svg\b[^]*?<\/svg>/gi, (svg) => {
		let code = svg.replace(/\[(https?:\/\/[^\]\s]+)\]\(\1\)/g, '$1');
		if (!/<svg\b[^>]*\sxmlns=/i.test(code)) code = code.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
		svgs.push(code);
		return `\uE000SVG${svgs.length - 1}\uE000`;
	})));
	return { text: out.join(''), svgs };
}

/** Puts the saved drawings back where they stood. */
export function placeDrawings(md: string, pathOf: (n: number) => string | undefined): string {
	return md.replace(DRAWING, (_m, n: string) => {
		const path = pathOf(Number(n));
		return path ? `![[${path}]]` : '*(Drawing, not saved)*';
	});
}

/** A document or page Claude made on claude.ai in this step: its address and title. */
export function madeDocument(use: ContentBlock, result: ContentBlock | undefined): { url: string; title: string } | null {
	if (use.type !== 'tool_use' || typeof use.name !== 'string') return null;
	const input = obj(use.input);
	const create = obj(obj(input?.container)?.create);
	const artifact = /https:\/\/claude\.ai\/(?:code\/)?artifact\/[A-Za-z0-9_-]+/;
	if (/Claude[ _]Docs/.test(use.name) && create) {
		const url = artifact.exec(str(create.artifact))?.[0] ?? (result && result.is_error !== true ? artifact.exec(JSON.stringify(result.content))?.[0] : undefined);
		return url ? { url, title: label(create.name, 'Claude Doc') } : null;
	}
	if (/(^|[_:])create_from_type$/.test(use.name) && result && result.is_error !== true) {
		const url = artifact.exec(JSON.stringify(result.content))?.[0];
		return url ? { url, title: label(input?.title, 'Artifact') } : null;
	}
	return null;
}
