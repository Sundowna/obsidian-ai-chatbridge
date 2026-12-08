// Turns a ChatGPT chat's JSON into a plain Markdown transcript. Pure code, no AI.
// One section per turn: your message, then everything ChatGPT did until your next
// message (tool steps collapsed to one line, generated images embedded).

import { cleanSources, galleryLine, sourcesCallout, type WebSource } from '../tool-content';
import { localDateTime, modelProperty } from '../naming';
import { fallbackMarkdown, imageParts, isPaste, pointerId, sandboxKey, sandboxLinks } from './files';
import { fitsInline, PASTE_PREVIEW_LINES, pastedLines, type PasteMode } from '../files';
import { isFileId } from './schema';
import type { GptChat, GptMessage, GptPart } from './types';
import { citeSources, formatCites, type CiteSources } from './cites';
import { layoutMarkdown } from './layout';
import { noteText, shiftHeadings } from '../note-text';
import { gptNoteText } from './directives';
import { hasVideo, isAudioPointer, isTranscription, NO_TRANSCRIPTION, pointerTranscription, transcriptionText } from './voice';

export const isoFromUnix = (s: number): string => new Date(s * 1000).toISOString();

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;

function y(s: string): string {
	return JSON.stringify(s);
}

type Piece = { kind: 'text'; md: string } | { kind: 'tool' };

/**
 * ChatGPT marks names, links, sources and image galleries in its text as
 * U+E200 type U+E202 arg U+E202 arg … U+E201 (seen 2026-11-06). Names and links are
 * kept as plain text, sources (internal numbers only) are dropped; image searches become
 * pictures linked to their pages when the chat names them (issue #119).
 */
function asRecord(value: unknown): Record<string, unknown> {
	return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};
}

/** `layout`: a drawn layout (HTML), where Markdown pictures would not show. */
export function cleanMarkers(text: string, references?: unknown, sources?: CiteSources, layout = false): string {
	const citations = new Map<string, string>();
	const galleries = new Map<string, string>();
	if (Array.isArray(references)) {
		for (const value of references as unknown[]) {
			const ref = asRecord(value);
			if (typeof ref.matched_text !== 'string') continue;
			if ((ref.type === 'image_group' || ref.type === 'image_v2') && Array.isArray(ref.images)) {
				const line = galleryLine((ref.images as unknown[]).map((x) => {
					const p = asRecord(asRecord(x).image_result ?? x);
					return { url: p.content_url, page: p.url, title: p.title };
				}));
				if (line && ref.matched_text.trim()) galleries.set(ref.matched_text, line);
				continue;
			}
			if (!ref.matched_text.includes('\uE200')) continue;
			const candidates = [ref.url];
			for (const field of [ref.items, ref.sources, ref.fallback_items]) {
				if (Array.isArray(field)) for (const item of field as unknown[]) candidates.push(asRecord(item).url);
			}
			if (typeof ref.alt === 'string') {
				for (const match of ref.alt.matchAll(/\]\((https?:\/\/[^)\s]+)\)/g)) candidates.push(match[1]);
			}
			const urls = [...new Set(candidates.filter((url): url is string =>
				typeof url === 'string' && /^https?:\/\/[^<>\s]+$/i.test(url)))];
			if (urls.length) citations.set(ref.matched_text, urls.map((url, i) => '[Source' + (urls.length > 1 ? ' ' + (i + 1) : '') + '](<' + url + '>)').join(', '));
		}
	}
	if (!layout) for (const [mark, line] of galleries) text = text.split(mark).join(line);
	return text.replace(/([^]*)((?:[^]*)*)/g, (marker, kind: string, rest: string) => {
		const citation = citations.get(marker);
		if (citation) return citation;
		const args = rest.split('').slice(1);
		if (kind === 'entity') {
			try {
				const v = JSON.parse(args[0] ?? '') as unknown;
				if (Array.isArray(v) && typeof v[1] === 'string') return v[1];
			} catch {
				/* fall through */
			}
			return '';
		}
		if (kind === 'url' && args.length >= 2 && /^https?:\/\//.test(args[1] ?? '')) return `[${args[0]}](${args[1]})`;
		if (kind === 'cite') {
			const links = sources ? formatCites(args, sources) : '';
			if (links && links !== '[Unresolved source]') return links;
			if (references !== undefined) return '[Unresolved source]';
		}
		return '';
	});
}

/** The answer's Sources list (content_references of type sources_footnote). */
function footnoteSources(references: unknown): WebSource[] {
	return cleanSources((Array.isArray(references) ? references as unknown[] : []).map(asRecord).filter((x) => x.type === 'sources_footnote')
		.flatMap((x) => (Array.isArray(x.sources) ? x.sources as unknown[] : []).map(asRecord)).map((x) => ({ title: x.title, url: x.url, site: x.attribution })));
}

/** ChatGPT's round-bracket math, which Obsidian does not draw, as $ math (outside code). Other answers get this in noteText. */
const inlineMath = (md: string): string => md.split(/(```[^]*?(?:```|$)|`[^`\n]*`)/).map((x, i) => (i % 2 ? x : x.replace(/\\\((.+?)\\\)/g, (_m, t: string) => `$${t.trim()}$`))).join('');

/** What one message adds to the transcript. */
/** ChatGPT's reasoning as a folded callout: each thought's heading and text, as chatgpt.com keeps them. */
function reasoningCallout(thoughts: unknown): string {
	const lines: string[] = [];
	for (const t of Array.isArray(thoughts) ? thoughts : []) {
		const r = asRecord(t);
		const summary = typeof r.summary === 'string' ? r.summary.trim() : '';
		const content = typeof r.content === 'string' ? r.content.trim() : '';
		if (!summary && !content) continue;
		if (lines.length) lines.push('');
		if (summary) lines.push(`**${noteText(summary)}**`);
		if (content) lines.push(...noteText(content).split('\n'));
	}
	return lines.length ? ['> [!note]- Reasoning', ...lines.map((l) => (l ? `> ${l}` : '>'))].join('\n') : '';
}

const quoted = (lines: string[]): string[] => lines.map((l) => (l ? `> ${l}` : '>'));

/**
 * A long paste saved as a note (issue #143), shown like a claude.ai paste: a quote linking the
 * file with its line count and first 5 lines, or all of it with "note" (or when it fits).
 */
function pasteLines(name: string, path: string, text: string, mode: PasteMode): string {
	const lines = pastedLines(text);
	const link = `[[${path}|${name.replace(/[[|\]]/g, '')}]]`;
	if (fitsInline(text)) return [`> [!quote] ${link}`, ...quoted(lines)].join('\n');
	const head = `> [!quote] ${link} (${lines.length} lines)`;
	if (mode === 'note') return [head, ...quoted(lines)].join('\n');
	return [head, ...quoted(lines.slice(0, PASTE_PREVIEW_LINES)), '> …'].join('\n');
}

interface PieceOptions {
	showReasoning: boolean;
	downloading: boolean;
	ruledOut: Set<string>;
	pasteTexts: Map<string, string>;
	pasteMode: PasteMode;
}

function pieces(m: GptMessage, chatId: string, filePaths: Map<string, string>, o: PieceOptions): Piece[] {
	const { showReasoning, downloading } = o;
	const out: Piece[] = [];
	const c = m.content;
	const role = m.author.role;
	const sources = citeSources(m.metadata);
	// The chat's own text is shown as written (note-text.ts); a converted layout already is, so only its headings move.
	const renderText = (value: string, layout = false): string => {
		const marked = cleanMarkers(value, m.metadata?.content_references ?? [], sources, layout).trim();
		const clean = layout ? inlineMath(shiftHeadings(marked)) : gptNoteText(marked);
		if (role !== 'assistant') return clean;
		return sandboxLinks(clean, (label, path, picture) => {
			const local = filePaths.get(sandboxKey(chatId, m.id, path));
			const name = label.replace(/[[|\]]/g, '') || 'Generated file';
			if (local && picture && IMAGE_EXT.test(local)) return `![[${local}]]`;
			return local ? '[[' + local + '|' + name + ']]' : name + ' *(generated file not downloaded)*';
		});
	};
	// A message to a tool (e.g. the image generator's settings) is a tool step.
	if (role === 'assistant' && m.recipient && m.recipient !== 'all') return [{ kind: 'tool' }];
	switch (c.content_type) {
		case 'text':
		case 'multimodal_text': {
			const parts = Array.isArray(c.parts) ? c.parts : [];
			// Newer answers mix layout code (<box>, <grid>, <Cite>, …) into the text and add a flat
			// Markdown version (fallbackMarkdown). Convert the layout to keep its structure; when
			// that is not safe, use the flat version.
			const flat = fallbackMarkdown(m);
			const written = parts.filter((p): p is string => typeof p === 'string').join('\n\n');
			const layout = role === 'assistant' && flat !== null ? layoutMarkdown(written, m.metadata, flat) : null;
			const clean = layout ?? flat;
			if (clean) {
				const t = renderText(clean, layout !== null);
				if (t) out.push({ kind: 'text', md: t });
			}
			const objects = parts.filter((p): p is GptPart => typeof p === 'object' && p !== null);
			// Spoken words come as transcription parts; the audio pointer then needs no line.
			const heard = objects.some((p) => transcriptionText(p) !== null);
			const hasPointer = objects.some(isAudioPointer);
			for (const p of parts) {
				if (typeof p === 'string') {
					if (clean) continue; // the clean version above replaces the text parts
					const t = renderText(p);
					if (t) out.push({ kind: 'text', md: t });
					continue;
				}
				if (p?.content_type === 'image_asset_pointer') {
					const id = pointerId(p.asset_pointer);
					const path = id ? filePaths.get(id) : undefined;
					out.push({ kind: 'text', md: path ? `![[${path}]]` : '*[image – not downloaded]*' });
				} else if (p && isTranscription(p)) {
					const spoken = transcriptionText(p);
					const t = spoken ? renderText(spoken) : '';
					if (t) out.push({ kind: 'text', md: t });
					else if (!heard && !hasPointer) out.push({ kind: 'text', md: NO_TRANSCRIPTION });
				} else if (p && isAudioPointer(p)) {
					if (!heard) {
						const spoken = pointerTranscription(p);
						out.push({ kind: 'text', md: spoken ? renderText(spoken) || NO_TRANSCRIPTION : NO_TRANSCRIPTION });
					}
					if (hasVideo(p)) out.push({ kind: 'text', md: '*[video – see raw JSON]*' });
				} else if (typeof p?.content_type === 'string') {
					out.push({ kind: 'text', md: `*[${p.content_type} – see raw JSON]*` });
				}
			}
			// Uploaded files that are not images: link them.
			const shown = new Set(imageParts(m).map((p) => pointerId(p.asset_pointer)));
			for (const a of Array.isArray(m.metadata?.attachments) ? m.metadata.attachments : []) {
				if (!a?.id || shown.has(a.id)) continue;
				const path = filePaths.get(a.id);
				const pasted = path && isPaste(a) ? o.pasteTexts.get(a.id) : undefined;
				if (path && pasted !== undefined) out.push({ kind: 'text', md: pasteLines(a.name ?? 'Pasted text', path, pasted, o.pasteMode) });
				else if (path) out.push({ kind: 'text', md: IMAGE_EXT.test(path) ? `![[${path}]]` : `📎 [[${path}|${a.name ?? 'file'}]]` });
				// Issue #141: a file the sync downloads but has not saved yet (refused, waiting for its retry)
				// says so, so the note does not look complete while the file is missing.
				// A file your file rules left out is not retried: "not saved", as with Download files off (audit 2026-12-08).
				else if (a.name) out.push({ kind: 'text', md: o.ruledOut.has(a.id) ? `*Attachment: ${a.name} – not saved*` : downloading && isFileId(a.id) ? `*Attachment: ${a.name} – ${NOT_SAVED_YET}*` : `*Attachment: ${a.name}*` });
			}
			// Text a tool sent back (search results etc.) is machine output: one tool line.
			// (Images a tool made – e.g. generated pictures – are always shown.)
			if (role === 'tool' && imageParts(m).length === 0) return [{ kind: 'tool' }];
			const pages = footnoteSources(m.metadata?.content_references);
			if (role === 'assistant' && pages.length) out.push({ kind: 'text', md: sourcesCallout(pages) });
			return out;
		}
		// ChatGPT's reasoning: always in the raw JSON; in the note only when the account's switch is on.
		case 'thoughts': {
			const md = showReasoning ? reasoningCallout((c as unknown as { thoughts?: unknown }).thoughts) : '';
			return md ? [{ kind: 'text', md }] : [];
		}
		case 'reasoning_recap':
		case 'model_editable_context':
			return [];
		case 'code':
		case 'execution_output':
		case 'tether_browsing_display':
		case 'tether_quote':
		case 'system_error':
			return [{ kind: 'tool' }];
		default:
			return [{ kind: 'text', md: `*[${c.content_type} – see raw JSON]*` }];
	}
}

export interface GptTranscriptMeta {
	projectName?: string;
	jsonFileName: string;
	filePaths?: Map<string, string>;
	/** Put ChatGPT's reasoning into the note, folded. Off unless the account's switch is on. */
	showReasoning?: boolean;
	/** Pinned in ChatGPT (its pinned list, read whole each run): `pinned: true` in the properties. */
	pinned?: boolean;
	/** Download files is on: an uploaded file with no saved copy yet is marked "not saved yet" (issue #141). */
	downloadFiles?: boolean;
	/** File IDs your file rules left out (file-rules.ts): "not saved", never "will retry". */
	ruledOut?: Set<string>;
	/** File ID -> text of a saved long paste (issue #143), shown in the note. */
	pasteTexts?: Map<string, string>;
	/** Long pasted text: "file" (default) = 5-line preview, "note" = all of it. */
	pasteMode?: PasteMode;
}

/** After an uploaded file that is downloaded but not saved yet (issue #141). */
export const NOT_SAVED_YET = 'not saved yet, will retry';

export function renderGptTranscript(chat: GptChat, meta: GptTranscriptMeta): string {
	const fm = [
		'---',
		`uuid: ${chat.conversation_id}`,
		`url: https://chatgpt.com/c/${chat.conversation_id}`,
		`created: ${isoFromUnix(chat.create_time)}`,
		`updated: ${isoFromUnix(chat.update_time)}`,
	];
	if (meta.pinned) fm.push('pinned: true');
	if (meta.projectName) fm.push(`project: ${y(meta.projectName)}`);
	// The models that answered, as each answer names it; without any, the chat's own default.
	const answered = chat.messages.filter((m) => m.author.role === 'assistant').map((m) => m.metadata?.model_slug);
	const models = modelProperty(answered);
	fm.push(...(models.length ? models : modelProperty([(chat as unknown as { default_model_slug?: unknown }).default_model_slug])));
	fm.push(`raw: ${y(`[[${meta.jsonFileName}]]`)}`, 'unread: true', '---', '');

	const filePaths = meta.filePaths ?? new Map<string, string>();
	const body: string[] = [];
	let speaker: 'You' | 'ChatGPT' | null = null;
	let when = '';
	let lines: string[] = [];
	let tools = 0;
	const flushTools = () => {
		if (tools) lines.push(`*(${tools} tool step${tools === 1 ? '' : 's'})*`);
		tools = 0;
	};
	const flush = () => {
		flushTools();
		if (speaker) body.push(`## ${speaker}${when}`, '', lines.join('\n\n') || '*(no text)*', '');
		lines = [];
	};

	// A finished answer ends its section, so answers that follow each other without a
	// message from you in between (e.g. scheduled tasks, seen 2026-11-06) each get their own heading.
	let answerFinished = false;
	for (const m of chat.messages) {
		if (m.author.role === 'system' || m.metadata?.is_visually_hidden_from_conversation) continue;
		const who = m.author.role === 'user' ? 'You' : 'ChatGPT';
		if (who !== speaker || who === 'You' || answerFinished) {
			flush();
			speaker = who;
			when = typeof m.create_time === 'number' ? ` · ${localDateTime(isoFromUnix(m.create_time))}` : '';
		}
		answerFinished = who === 'ChatGPT' && m.channel === 'final';
		for (const p of pieces(m, chat.conversation_id, filePaths, { showReasoning: meta.showReasoning === true, downloading: meta.downloadFiles === true, ruledOut: meta.ruledOut ?? new Set<string>(), pasteTexts: meta.pasteTexts ?? new Map<string, string>(), pasteMode: meta.pasteMode ?? 'file' })) {
			if (p.kind === 'tool') tools++;
			else {
				flushTools();
				lines.push(p.md);
			}
		}
	}
	flush();
	return fm.join('\n') + body.join('\n');
}
