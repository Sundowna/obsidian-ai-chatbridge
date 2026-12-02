// Files that belong to a desktop session: Claude Code (Claude desktop app's Code tab) and
// Codex (ChatGPT desktop app). Pure code, no Obsidian.
//
// Shapes seen 2026-11-12 in ~/.claude/projects/<folder>/<session>.jsonl:
//   You:    "user" records with { type: "image", source: { type: "base64", media_type, data } }
//           (the app also adds a text "[Image: source: <temp path>]" for each pasted image).
//   Claude: tool_use "Write" { file_path, content }, "Edit" { file_path, old_string, new_string, replace_all },
//           "MultiEdit" { file_path, edits[] }, "NotebookEdit" { notebook_path },
//           "…show_widget" { title, widget_code } (a drawing or interactive widget; seen 2026-12-02),
//           "SendUserFile" { files[] }, "Artifact" { file_path?, files?, root?, url?, title? }
//           whose tool_result says "... Artifact at https://claude.ai/artifact/<id> ...",
//           and Claude Docs (an MCP "batch" call with a "container") whose result links the doc.
// Codex, seen 2026-11-12 in ~/.codex/sessions/**/rollout-*.jsonl (item_completed records):
//   You:    UserMessage text starting "# Files mentioned by the user:" with "## <name>: <path>"
//           per attached file ("Image attachment: true" for images), then "## My request:";
//           each image also as a { type: "local_image", path } block (often a temp file that is
//           gone later), and inline as { type: "input_image", image_url: "data:…;base64,…" } in
//           the "response_item" copy of the same message.
//   Codex:  FileChange { changes: { <path>: { type: "add", content } | { type: "update", unified_diff }
//           | { type: "delete" } } }.
// The file content is read from disk at sync time (its latest version). A file that is gone
// from disk falls back to what the session itself wrote, if it holds the whole file.

import { isUuid } from '../schema';
import { obj, str } from './turns';
import { isWidgetStep, standaloneHtml, standaloneSvg, widgetFormat, widgetKey } from '../tool-content';
import type { ContentBlock } from '../types';

export type SessionFileKind = 'artifact' | 'attachment';

export interface SessionFile {
	kind: SessionFileKind;
	/** Stable ID across syncs: "image:…" (pasted image), "attach:…" (attached file), "widget:…" (drawn in the chat), "picture:…" (a tool returned it) or the lower-case source path. */
	key: string;
	/** File name to save it under. */
	name: string;
	/** Where it is on this computer (artifacts). */
	source?: string;
	/** Content the session holds itself: an image's bytes, or a file Claude wrote in full. */
	base64?: string;
	text?: string;
	/** claude.ai's ID of a file Claude sent you (cloud sessions fetch it by this). */
	fileUuid?: string;
	bytes?: ArrayBuffer;
	/** Sent to you or published on purpose (any file type), not just written along the way. */
	explicit: boolean;
}

export interface SessionLink {
	url: string;
	title: string;
	kind: 'artifact' | 'doc';
}

/** Marker the parser leaves in a prompt where a pasted image was; the renderer replaces it. */
export const imageMarker = (key: string) => `\uE000IMG:${key}\uE000`;
export const IMAGE_MARKER = /\uE000IMG:([^\uE000]+)\uE000/g;

/** Files Claude wrote along the way that count as results (not source code or config). */
const DOC_EXT = /\.(md|markdown|txt|html?|pdf|docx?|xlsx?|pptx?|odt|ods|odp|rtf|csv|tsv|svg|png|jpe?g|gif|webp|bmp|mp3|wav|m4a|mp4|webm|mov|epub|canvas|excalidraw)$/i;
const ARTIFACT_URL = /https:\/\/claude\.ai\/(?:code\/)?artifact\/[A-Za-z0-9_-]+/g;
const MEDIA_EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'application/pdf': 'pdf' };

const isAbs = (p: string) => /^[a-zA-Z]:[\\/]/.test(p) || /^[\\/]/.test(p);
const slashes = (p: string) => p.replace(/\\/g, '/');
export function resolvePath(p: string, base: string | undefined): string {
	const s = slashes(p.trim());
	if (isAbs(s) || !base) return s;
	return `${slashes(base).replace(/\/+$/, '')}/${s.replace(/^\.\//, '')}`;
}
const baseNameOf = (p: string) => slashes(p).split('/').pop() || p;

export class SessionFileCollector {
	private readonly files = new Map<string, SessionFile>();
	private readonly links = new Map<string, SessionLink>();
	/** tool_use id -> what to do with its result. */
	private readonly pending = new Map<string, { kind: 'artifact' | 'doc'; title: string; skip: Set<string> }>();
	private imageCount = 0;
	/** SendUserFile steps waiting for their result, which names each file's claude.ai ID. */
	private readonly sends = new Set<string>();
	/** Tool pictures by content, so one seen twice is saved once. */
	private readonly pictureKeys = new Map<string, string>();

	/** A pasted image; returns the marker to put in the prompt. */
	image(recordId: string, block: Record<string, unknown>): string | null {
		const src = obj(block.source);
		const data = str(src?.data);
		if (src?.type !== 'base64' || !data) return null;
		const n = ++this.imageCount;
		const key = `image:${recordId}:${n}`;
		const ext = MEDIA_EXT[str(src.media_type) ?? ''] ?? 'png';
		this.files.set(key, { kind: 'attachment', key, name: `Image ${n}.${ext}`, base64: data, explicit: true });
		return imageMarker(key);
	}

	/** A pasted document (PDF etc.), if the app ever sends one inline. */
	document(recordId: string, block: Record<string, unknown>): void {
		const src = obj(block.source);
		const data = str(src?.data);
		if (src?.type !== 'base64' || !data) return;
		const key = `doc:${recordId}:${this.files.size}`;
		const ext = MEDIA_EXT[str(src.media_type) ?? ''] ?? 'bin';
		const name = str(block.title) ?? `Document.${ext}`;
		this.files.set(key, { kind: 'attachment', key, name, base64: data, explicit: true });
	}

	/** Codex: an image you attached (its file, else the copy the thread holds); returns its marker. */
	localImage(path: string, dataUrl?: string): string {
		const source = slashes(path.trim());
		const key = `image:${source.toLowerCase()}`;
		if (!this.files.has(key)) {
			const n = ++this.imageCount;
			const m = dataUrl ? /^data:([^;,]+);base64,(.*)$/s.exec(dataUrl) : null;
			const ext = /\.([A-Za-z0-9]{2,5})$/.exec(source)?.[1] ?? MEDIA_EXT[m?.[1] ?? ''] ?? 'png';
			this.files.set(key, { kind: 'attachment', key, name: `Image ${n}.${ext}`, source, base64: m?.[2], explicit: true });
		}
		return imageMarker(key);
	}

	/** Codex: a file you attached to a message; returns its marker. */
	attached(path: string): string {
		const source = slashes(path.trim());
		const key = `attach:${source.toLowerCase()}`;
		if (!this.files.has(key)) this.files.set(key, { kind: 'attachment', key, name: baseNameOf(source), source, explicit: true });
		return imageMarker(key);
	}

	/** Codex: files it added, changed or deleted in one step. */
	fileChanges(changes: Record<string, unknown>): void {
		for (const [p, c] of Object.entries(changes)) {
			const ch = obj(c);
			const type = str(ch?.type);
			const path = slashes(p);
			if (type === 'delete') {
				// Made and removed again in this thread: a working file, not a result.
				const known = this.files.get(path.toLowerCase());
				if (known?.kind === 'artifact' && !known.explicit) this.files.delete(known.key);
				continue;
			}
			const f = this.artifact(path, false);
			// Only a new file's content is whole; after a change, only the file on disk is trusted.
			if (f) f.text = type === 'add' ? str(ch?.content) : undefined;
		}
	}

	private artifact(path: string, explicit: boolean): SessionFile | undefined {
		if (!path) return undefined;
		path = slashes(path);
		const key = path.toLowerCase();
		const known = this.files.get(key);
		if (known) {
			if (explicit) known.explicit = true;
			return known;
		}
		if (!explicit && !DOC_EXT.test(path)) return undefined;
		const f: SessionFile = { kind: 'artifact', key, name: baseNameOf(path), source: path, explicit };
		this.files.set(key, f);
		return f;
	}

	/** Codex: a picture it made, kept by the session itself ({ result: base64, savedPath }); returns its marker. */
	madePicture(item: Record<string, unknown>): string | null {
		const path = str(item.savedPath);
		const data = str(item.result);
		if (!path || !isAbs(path)) return null;
		const f = this.artifact(path, true)!;
		if (data && /^[A-Za-z0-9+/=\s]+$/.test(data)) f.base64 ??= data;
		return imageMarker(f.key);
	}

	/**
	 * Codex: files an answer shows, as markers (seen 2026-12-02): its drawings (visualize{"path":…}), pictures
	 * and documents linked by their path on this computer, cited files and pages. Links to
	 * source code and everything inside code stay as written.
	 */
	shownInAnswer(text: string): string {
		return text.split(/(```[^]*?(?:```|$)|`[^`\n]*`)/).map((piece, i) => {
			if (i % 2) return piece;
			const mark = (path: string, explicit: boolean, else_: string): string => {
				const p = path.trim().replace(/^<|>$/g, '').replace(/^file:\/\/\//, '');
				const f = isAbs(p) && !/:\d+$/.test(p) ? this.artifact(p, explicit) : undefined;
				return f ? imageMarker(f.key) : else_;
			};
			return piece
				.replace(/\uE200visualize\uE202(\{[^\uE201]*\})\uE201/g, (m, json: string) => {
					const path = /"path":\s*"((?:[^"\\]|\\.)*)"/.exec(json)?.[1];
					return path ? mark(path.replace(/\\\\/g, '\\'), true, m) : m;
				})
				.replace(/!\[[^\]\n]*\]\(((?:file:\/\/\/)?[A-Za-z]:[\\/][^)\n]+|\/[^)\n]+)\)/g, (m, path: string) => mark(path, true, m))
				.replace(/(?<!!)\[[^\]\n]*\]\(((?:file:\/\/\/)?[A-Za-z]:[\\/][^)\n]+)\)/g, (m, path: string) => mark(path, false, m))
				.replace(/:codex-file-citation\{[^}\n]*?path="([^"\n]+)"[^}\n]*\}/g, (m, path: string) => mark(path, true, m))
				.replace(/::page-preview\{page_id="([\w-]+)"\}/g, '[Page](https://chatgpt.com/space/$1)');
		}).join('');
	}

	/** Pictures a tool returned (a screenshot, a picture Claude read), each saved once; returns the markers to show them. */
	toolPictures(block: Record<string, unknown>): string[] {
		if (!Array.isArray(block.content)) return [];
		return this.pictures(block.content.map((x) => {
			const item = obj(x);
			const src = obj(item?.source);
			return item?.type === 'image' && src?.type === 'base64' ? { data: str(src.data), media: str(src.media_type) } : {};
		}), str(block.tool_use_id));
	}

	/** Codex: pictures in a tool's output ({ type: "input_image", image_url: "data:…" }). */
	outputPictures(payload: Record<string, unknown>): string[] {
		if (!Array.isArray(payload.output)) return [];
		return this.pictures(payload.output.map((x) => {
			const m = obj(x)?.type === 'input_image' ? /^data:([^;,]+);base64,(.*)$/s.exec(str(obj(x)?.image_url) ?? '') : null;
			return m ? { data: m[2], media: m[1] } : {};
		}), str(payload.call_id));
	}

	private pictures(list: { data?: string; media?: string }[], id: string | undefined): string[] {
		const out: string[] = [];
		for (const [i, { data, media }] of list.entries()) {
			if (!data) continue;
			let key = this.pictureKeys.get(data);
			if (!key) {
				key = `picture:${id ?? this.files.size}:${i}`;
				this.pictureKeys.set(data, key);
				this.files.set(key, { kind: 'artifact', key, name: `Picture ${this.pictureKeys.size}.${MEDIA_EXT[media ?? ''] ?? 'png'}`, base64: data, explicit: true });
			}
			out.push(imageMarker(key));
		}
		return out;
	}

	/** A widget drawn in the chat, saved from the session itself; returns the marker to put in the answer. */
	widget(block: Record<string, unknown>): string | null {
		const step = block as ContentBlock;
		if (!isWidgetStep(step)) return null;
		const input = obj(step.input)!;
		const code = str(input.widget_code) ?? '';
		const title = str(input.title)?.trim() || 'Widget';
		const key = widgetKey(step);
		const svg = widgetFormat(code) === 'svg';
		this.files.set(key, { kind: 'artifact', key, name: `${title}.${svg ? 'svg' : 'html'}`, text: svg ? standaloneSvg(code) : standaloneHtml(code, title), explicit: true });
		return imageMarker(key);
	}

	/** Notes a file or page a step made; returns the markers of files it sent you, to show them there. */
	toolUse(block: Record<string, unknown>, cwd: string | undefined): string[] {
		const name = str(block.name) ?? '';
		const input = obj(block.input) ?? {};
		const id = str(block.id);
		const at = (p: unknown) => (typeof p === 'string' && p.trim() ? resolvePath(p, cwd) : '');
		if (name === 'Write') {
			const f = this.artifact(at(input.file_path), false);
			if (f) f.text = str(input.content);
		} else if (name === 'Edit' || name === 'MultiEdit') {
			const f = this.artifact(at(input.file_path), false);
			if (!f || f.text === undefined) return [];
			const edits = name === 'Edit' ? [input] : (Array.isArray(input.edits) ? input.edits.map(obj).filter((e) => !!e) : []);
			for (const e of edits) {
				const from = str(e.old_string);
				const to = str(e.new_string) ?? '';
				if (!from || !f.text.includes(from)) {
					f.text = undefined; // can't follow the edit: only the file on disk is trusted
					return [];
				}
				f.text = e.replace_all === true ? f.text.split(from).join(to) : f.text.replace(from, () => to);
			}
		} else if (name === 'NotebookEdit') {
			this.artifact(at(input.notebook_path), false);
		} else if (name === 'SendUserFile') {
			if (id) this.sends.add(id);
			return (Array.isArray(input.files) ? input.files : []).flatMap((p) => {
				const f = this.artifact(at(p), true);
				return f ? [imageMarker(f.key)] : [];
			});
		} else if (name === 'Artifact') {
			const action = str(input.action) ?? 'publish';
			if (action !== 'publish' || input.asset === true) return [];
			const root = typeof input.root === 'string' ? resolvePath(input.root, cwd) : cwd;
			const page = at(input.file_path);
			if (page) this.artifact(page, true);
			const files = obj(input.files);
			for (const v of files ? Object.values(files) : Array.isArray(input.files) ? input.files : []) {
				const from = typeof v === 'string' ? v : str(obj(v)?.from) ?? str(obj(v)?.path);
				if (from) this.artifact(resolvePath(from, root), true);
			}
			const url = str(input.url);
			const title = str(input.title) ?? (page ? baseNameOf(page).replace(/\.[^.]+$/, '') : 'Artifact');
			if (url) this.addLink(url, title, 'artifact');
			const skip = new Set([str(input.type_url) ?? ''].filter(Boolean));
			if (id) this.pending.set(id, { kind: 'artifact', title, skip });
		} else if (name.startsWith('mcp__') && obj(input.container)) {
			// Claude Docs: a doc is made (or changed) through its "batch"/"update" tools.
			const create = obj(obj(input.container)?.create);
			const title = str(create?.name) ?? 'Claude Doc';
			if (id) this.pending.set(id, { kind: 'doc', title, skip: new Set() });
		}
		return [];
	}

	toolResult(block: Record<string, unknown>): void {
		const id = str(block.tool_use_id);
		if (id && this.sends.has(id)) {
			const sent = typeof block.content === 'string' ? block.content : JSON.stringify(block.content ?? '').replace(/\\n/g, '\n');
			for (const m of sent.matchAll(/^\s*(\S.*?) → file_uuid: ([0-9a-f-]{36})/gm)) {
				const path = slashes(m[1]!);
				const f = this.files.get(path.toLowerCase()) ?? [...this.files.values()].find((x) => x.explicit && x.name === baseNameOf(path) && !x.fileUuid);
				if (f && isUuid(m[2])) f.fileUuid = m[2];
			}
		}
		const p = id ? this.pending.get(id) : undefined;
		if (!p || block.is_error === true) return;
		const text = typeof block.content === 'string' ? block.content : JSON.stringify(block.content ?? '');
		// The first link in the answer is the artifact or doc itself; later ones are types or references.
		const url = [...text.matchAll(ARTIFACT_URL)].map((m) => m[0]).find((u) => !p.skip.has(u));
		if (url) this.addLink(url, p.title, p.kind);
	}

	private addLink(url: string, title: string, kind: 'artifact' | 'doc'): void {
		const known = this.links.get(url);
		if (known) {
			if (known.title === 'Artifact' || known.title === 'Claude Doc') known.title = title;
			return;
		}
		this.links.set(url, { url, title, kind });
	}

	result(): { files: SessionFile[]; links: SessionLink[] } {
		const files = [...this.files.values()];
		// Several files with one name (e.g. many SKILL.md): name each after its folder too.
		const count = new Map<string, number>();
		for (const f of files) count.set(f.name.toLowerCase(), (count.get(f.name.toLowerCase()) ?? 0) + 1);
		for (const f of files) {
			const parent = f.source ? slashes(f.source).split('/').slice(-2, -1)[0] : undefined;
			if (parent && !/^[a-z]:$/i.test(parent) && (count.get(f.name.toLowerCase()) ?? 0) > 1) f.name = `${parent} - ${f.name}`;
		}
		return { files, links: [...this.links.values()] };
	}
}
