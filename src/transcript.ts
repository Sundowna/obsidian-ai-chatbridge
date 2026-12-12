// Turns a chat's JSON into a plain Markdown transcript. Pure code, no AI.

import type { Chat, ChatMessage, ContentBlock, FileRef } from './types';
import { localDateTime, modelProperty } from './naming';
import { fitsInline, PASTE_PREVIEW_LINES, pastedLines, pastedText, type PastedText, type PasteMode } from './files';
import { chatArtifacts, cleanSources, displayStep, galleryLine, isArtifactStep, isWidgetStep, label, madeDocument, resultItems, sentFileIds, sourcesCallout, webStepSources, widgetFormat, widgetKey, type WebSource } from './tool-content';
import { noteText } from './note-text';
import type { ChatArtifact } from './tool-content';

const ROOT_PARENT = '00000000-0000-4000-8000-000000000000';

/**
 * A written chat with edited or regenerated messages is a tree. The version you see in
 * claude.ai is the path from the root to `current_leaf_message_uuid`.
 */
export function activeBranch(chat: Chat): { messages: ChatMessage[]; hasOtherBranches: boolean } {
	const all = chat.chat_messages;
	if (all.some((m) => m.input_mode === 'voice')) return { messages: voiceOrder(all), hasOtherBranches: false };
	const byId = new Map(all.map((m) => [m.uuid, m]));
	const leaf = chat.current_leaf_message_uuid ? byId.get(chat.current_leaf_message_uuid) : undefined;
	if (!leaf) {
		// No usable leaf: fall back to all messages in their stored order.
		const sorted = [...all].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
		return { messages: sorted, hasOtherBranches: false };
	}
	const path: ChatMessage[] = [];
	const seen = new Set<string>();
	let cur: ChatMessage | undefined = leaf;
	while (cur && !seen.has(cur.uuid)) {
		seen.add(cur.uuid);
		path.push(cur);
		const parent: string | undefined = cur.parent_message_uuid;
		cur = parent && parent !== ROOT_PARENT ? byId.get(parent) : undefined;
	}
	path.reverse();
	return { messages: path, hasOtherBranches: path.length < all.length };
}

/** A message's own words, to tell a copy from its original. */
function words(m: ChatMessage): string {
	const blocks = (m.content ?? []).map((b) => (b.type === 'text' && typeof b.text === 'string' ? b.text : '')).join('');
	return (blocks || (typeof m.text === 'string' ? m.text : '')).trim();
}

/**
 * A voice chat (seen 2026-12-08) is not a tree of versions. claude.ai hangs what is spoken on a
 * thread of its own (`input_mode: "voice"`) beside the written one, starts a new thread for each
 * voice session, and leaves `current_leaf_message_uuid` on the written thread: the path to the
 * leaf held 2 of 60 messages. The conversation is every message in the order it happened
 * (`index`). When voice hands work to the written chat, claude.ai copies your request into both
 * threads: the copy right after its original is left out, unless it carries a file of its own.
 */
function voiceOrder(all: ChatMessage[]): ChatMessage[] {
	const sorted = all
		.map((m, at) => ({ m, at }))
		.sort((a, b) => (a.m.index ?? a.at) - (b.m.index ?? b.at) || a.at - b.at)
		.map((x) => x.m);
	const out: ChatMessage[] = [];
	for (const m of sorted) {
		const before = out[out.length - 1];
		const text = words(m);
		const ownFiles = (m.files?.length ?? 0) + (m.attachments?.length ?? 0) > 0;
		if (before && text && !ownFiles && before.sender === m.sender && words(before) === text) continue;
		out.push(m);
	}
	return out;
}

// Without render_all_tools (chats saved before issue #119), claude.ai sent each tool step
// (browser, search, connectors…) as a text block holding only this placeholder.
const TOOL_PLACEHOLDER = /^```\s*\n?\s*This block is not supported on your current device yet\.?\s*\n?\s*```$/;

type Part = { kind: 'text'; md: string } | { kind: 'tool' } | null;

/** Claude's reasoning as a folded callout, like Gemini's and Lumo's notes show theirs. */
function reasoningCallout(text: string): string {
	return ['> [!note]- Reasoning', ...text.trim().split('\n').map((l) => `> ${l}`)].join('\n');
}

function blockToPart(b: ContentBlock, showReasoning = false): Part {
	switch (b.type) {
		case 'text': {
			const t = typeof b.text === 'string' ? b.text.trim() : '';
			if (!t) return null;
			return TOOL_PLACEHOLDER.test(t) ? { kind: 'tool' } : { kind: 'text', md: noteText(t) };
		}
		case 'tool_use':
			return { kind: 'tool' };
		case 'thinking': {
			// Claude's reasoning: always in the raw JSON; in the note only when the account's switch is on.
			const t = showReasoning && typeof b.thinking === 'string' ? b.thinking.trim() : '';
			return t ? { kind: 'text', md: reasoningCallout(noteText(t)) } : null;
		}
		case 'redacted_thinking': // Reasoning claude.ai does not show: kept in the raw JSON, left out here.
		case 'tool_result': // Machine output: kept in the raw JSON.
			return null;
		default:
			return { kind: 'text', md: `*[${b.type} – see raw JSON]*` };
	}
}

function toolLine(n: number): string {
	return `*(${n} tool step${n === 1 ? '' : 's'})*`;
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;

/** One line per file: embedded image, link to the saved file, or just its name. */
function fileLines(list: FileRef[] | undefined, filePaths: Map<string, string>): string[] {
	const out: string[] = [];
	for (const f of list ?? []) {
		const name = typeof f.file_name === 'string' ? f.file_name : '';
		const path = f.file_uuid ? filePaths.get(f.file_uuid) : undefined;
		if (path) out.push(f.file_kind === 'image' || IMAGE_EXT.test(path) ? `![[${path}]]` : `📎 [[${path}|${name || 'file'}]]`);
		else if (name) out.push(`*Attachment: ${name}*`);
	}
	return out;
}

const quoted = (lines: string[]): string[] => lines.map((l) => (l ? `> ${l}` : '>'));

/**
 * Text claude.ai keeps in the chat (issue #64), always as a callout with every line quoted, so
 * headings in the pasted text never become headings of the transcript. Up to 5 lines: all of
 * it. Longer: with "note", all of it; else a saved file's link with its first 5 lines, or (no
 * file saved) all of it folded.
 */
function pastedLine(p: PastedText, filePaths: Map<string, string>, mode: PasteMode): string {
	const label = p.fileName || 'Pasted text';
	const lines = pastedLines(p.text);
	if (fitsInline(p.text)) return [`> [!quote] ${label}`, ...quoted(lines)].join('\n');
	const count = `(${lines.length} lines)`;
	const path = mode === 'file' && p.key ? filePaths.get(p.key) : undefined;
	if (path) return [`> [!quote] [[${path}|${label}]] ${count}`, ...quoted(lines.slice(0, PASTE_PREVIEW_LINES)), '> …'].join('\n');
	return [`> [!quote]${mode === 'note' ? '' : '-'} ${label} ${count}`, ...quoted(lines)].join('\n');
}

function attachmentLines(list: FileRef[] | undefined, filePaths: Map<string, string>, mode: PasteMode): string[] {
	const out: string[] = [];
	for (const a of list ?? []) {
		const pasted = a.file_uuid && filePaths.has(a.file_uuid) ? null : pastedText(a);
		out.push(...(pasted ? [pastedLine(pasted, filePaths, mode)] : fileLines([a], filePaths)));
	}
	return out;
}


/**
 * What a tool step shows in the chat (issue #119): a widget, pictures a tool returned, an image
 * search. Null when it shows nothing beyond the tool-step count.
 */
function shownByTool(b: ContentBlock, filePaths: Map<string, string>, listed: Set<string>, artifacts: Map<string, ChatArtifact>): string[] {
	if (isArtifactStep(b)) {
		// An artifact written into the chat: its saved file (the latest version), linked at each of its steps.
		const a = artifacts.get(String((b.input as Record<string, unknown>).id));
		const path = a ? filePaths.get(a.key) : undefined;
		if (!a || !path) return [a ? `*[artifact "${label(a.title, 'Artifact')}" – not saved]*` : '*[artifact – not saved]*'];
		return [a.isImage ? `![[${path}]]` : `📎 [[${path}|${label(a.title, 'Artifact')}]]`];
	}
	if (isWidgetStep(b)) {
		const input = b.input as Record<string, unknown>;
		const title = label(input.title, 'Widget');
		const path = filePaths.get(widgetKey(b));
		if (!path) return [`*[widget "${title}" – not saved]*`];
		return [widgetFormat(String(input.widget_code)) === 'svg' ? `![[${path}]]` : `📎 [[${path}|${title}]] *(interactive widget: open it in a browser)*`];
	}
	if (b.type === 'image') {
		const id = typeof b.file_uuid === 'string' ? b.file_uuid : '';
		if (listed.has(id)) return []; // shown with the message's files below
		const path = filePaths.get(id);
		return [path ? `![[${path}]]` : '*[picture – not saved]*'];
	}
	if (b.type !== 'tool_result') return [];
	const out: string[] = [];
	for (const it of resultItems(b)) {
		if (it.type === 'image') {
			const path = typeof it.file_uuid === 'string' ? filePaths.get(it.file_uuid) : undefined;
			out.push(path ? `![[${path}]]` : '*[picture – not saved]*');
		} else if (it.type === 'image_gallery') {
			const pics = galleryLine((Array.isArray(it.images) ? it.images : []).map((x) => {
				const p = x as Record<string, unknown>;
				return { url: p.url, page: p.page_url, title: p.title };
			}));
			if (pics) out.push(pics);
		}
	}
	return out;
}

/** Web sources a tool step read (search results, fetched pages): title, address, site. */
function sourcesOf(b: ContentBlock, calls: Map<string, ContentBlock>): WebSource[] {
	if (b.type !== 'tool_result') return [];
	const known = resultItems(b).filter((it) => it.type === 'knowledge').map((it) => {
		const meta = (typeof it.metadata === 'object' && it.metadata !== null ? it.metadata : {}) as Record<string, unknown>;
		return { title: it.title, url: it.url, site: meta.site_name ?? meta.site_domain };
	});
	const call = calls.get(String(b.tool_use_id));
	return cleanSources([...known, ...webStepSources(call?.name ?? b.name, call?.input, b.content, b.is_error === true)]);
}

/** Files Claude sent in this step: linked when saved (by its ID, else by name), else named as not saved. */
function sentFiles(b: ContentBlock, results: Map<string, ContentBlock>, filePaths: Map<string, string>, extraPaths: string[]): string[] {
	if (b.type !== 'tool_use' || b.name !== 'SendUserFile') return [];
	const list = (b.input as { files?: unknown } | undefined)?.files;
	const result = results.get(String(b.id));
	const ids = result ? sentFileIds(result) : [];
	const saved = [...filePaths.values(), ...extraPaths];
	return (Array.isArray(list) ? list : []).filter((x): x is string => typeof x === 'string').map((x) => {
		const name = label(x.replace(/\\/g, '/').split('/').pop(), 'file');
		const id = ids.find((f) => label(f.name, 'file') === name)?.id;
		const path = (id ? filePaths.get(id) : undefined) ?? saved.find((p) => p.endsWith(`/${name}`));
		if (!path) return `📎 ${name} *(not saved)*`;
		return IMAGE_EXT.test(path) ? `![[${path}]]` : `📎 [[${path}|${name}]]`;
	});
}

function messageBody(m: ChatMessage, filePaths: Map<string, string>, mode: PasteMode, showReasoning = false, extraPaths: string[] = [], artifacts = new Map<string, ChatArtifact>()): string {
	const out: string[] = [];
	let tools = 0; // consecutive tool steps, merged into one line
	let sources: WebSource[] = []; // web sources of those steps
	const flushTools = () => {
		if (tools) out.push(toolLine(tools));
		if (sources.length) out.push(sourcesCallout(sources));
		tools = 0;
		sources = [];
	};
	const listed = new Set([...(m.files ?? []), ...(m.attachments ?? [])].map((f) => f.file_uuid ?? ''));
	const docs = new Set<string>();
	const results = new Map((m.content ?? []).filter((b) => b.type === 'tool_result').map((b) => [String(b.tool_use_id), b]));
	const calls = new Map((m.content ?? []).filter((b) => b.type === 'tool_use').map((b) => [String(b.id), b]));
	if (Array.isArray(m.content) && m.content.length > 0) {
		for (const b of m.content) {
			for (const s of sourcesOf(b, calls)) if (!sources.some((x) => x.url === s.url)) sources.push(s);
			const shown = [...shownByTool(b, filePaths, listed, artifacts), ...sentFiles(b, results, filePaths, extraPaths)];
			const doc = madeDocument(b, results.get(String(b.id)));
			if (doc && !docs.has(doc.url)) {
				docs.add(doc.url);
				shown.push(`📄 [${doc.title}](<${doc.url}>)`);
			}
			const display = displayStep(b);
			if (display) shown.push(display);
			if (b.type === 'image') {
				if (shown.length) {
					flushTools();
					out.push(...shown);
				}
				continue;
			}
			const p = blockToPart(b, showReasoning);
			if (p?.kind === 'tool') tools++;
			if (shown.length) {
				flushTools();
				out.push(...shown);
			}
			if (!p || p.kind === 'tool') continue;
			flushTools();
			out.push(p.md);
		}
		flushTools();
	} else if (typeof m.text === 'string' && m.text.trim()) {
		out.push(noteText(m.text.trim()));
	}
	out.push(...attachmentLines(m.attachments, filePaths, mode), ...fileLines(m.files, filePaths));
	return out.join('\n\n') || '*(no text)*';
}

function speaker(sender: string): string {
	if (sender === 'human') return 'You';
	if (sender === 'assistant') return 'Claude';
	return sender;
}

/** YAML-safe string (JSON strings are valid YAML double-quoted strings). */
function y(s: string): string {
	return JSON.stringify(s);
}

export interface TranscriptMeta {
	projectName?: string;
	jsonFileName: string;
	/** file_uuid -> vault path of the downloaded file */
	filePaths?: Map<string, string>;
	/** Files shown in claude.ai's chat view that are not mentioned in the chat data. */
	extraFiles?: { name: string; path: string }[];
	/** Put Claude's reasoning into the note, folded. Off unless the account's switch is on. */
	showReasoning?: boolean;
	/** Long pasted text: linked file with a preview, or all of it in the note (issue #64). */
	pasteMode?: PasteMode;
}

export function renderTranscript(chat: Chat, meta: TranscriptMeta): string {
	const fm = [
		'---',
		`uuid: ${chat.uuid}`,
		`url: https://claude.ai/chat/${chat.uuid}`,
		`created: ${chat.created_at}`,
		`updated: ${chat.updated_at}`,
	];
	if (meta.projectName) fm.push(`project: ${y(meta.projectName)}`);
	if (chat.is_starred === true) fm.push('starred: true');
	// claude.ai names the chat's model at the top of its data (seen 2026-11-27).
	fm.push(...modelProperty([(chat as unknown as { model?: unknown }).model]));
	fm.push(`raw: ${y(`[[${meta.jsonFileName}]]`)}`, 'unread: true', '---', '');

	const { messages, hasOtherBranches } = activeBranch(chat);
	const artifacts = chatArtifacts(chat);
	const body: string[] = [];
	if (hasOtherBranches) {
		body.push(
			'> [!note] This chat has edited or regenerated messages. This transcript shows the current version; all versions are in the raw JSON.',
			'',
		);
	}
	for (const m of messages) {
		const when = m.created_at ? ` · ${localDateTime(m.created_at)}` : '';
		body.push(`## ${speaker(m.sender)}${when}`, '', messageBody(m, meta.filePaths ?? new Map<string, string>(), meta.pasteMode ?? 'file', meta.showReasoning === true, (meta.extraFiles ?? []).map((f) => f.path), artifacts), '');
	}
	if (meta.extraFiles?.length) {
		body.push('## Files', '');
		for (const f of meta.extraFiles) body.push(IMAGE_EXT.test(f.path) ? `![[${f.path}]]` : `📎 [[${f.path}|${f.name}]]`, '');
	}
	return fm.join('\n') + body.join('\n');
}
