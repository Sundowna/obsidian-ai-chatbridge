// Which files a sync saves (Pascal's idea in issue #119): groups of file types you can leave out,
// extra endings to leave out, and a largest size. Everything is saved unless you say otherwise.
// A file is judged by its name ending, its type (MIME) or what the provider says it is, and,
// once fetched, by its real bytes (ChatGPT pictures can come without an ending). Text the chat
// itself holds (pasted text, widgets, artifacts written into the chat) is never left out.

import { pictureFormat } from './lumo/assets';

export const FILE_GROUPS = ['pictures', 'documents', 'text', 'media', 'archives', 'cad', 'other'] as const;
export type FileGroup = (typeof FILE_GROUPS)[number];

export interface FileRules {
	/** Groups not saved. */
	skipGroups?: FileGroup[];
	/** Extra endings not saved, as typed: "stl, .mp4 zip". */
	skipEndings?: string;
	/** Largest file saved, in MB; 0 or missing = no limit. */
	maxMb?: number;
}

const ENDINGS: Record<Exclude<FileGroup, 'other'>, string[]> = {
	pictures: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'heic', 'heif', 'tif', 'tiff', 'avif', 'ico'],
	documents: ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'rtf', 'epub', 'pages', 'numbers', 'key'],
	text: ['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'jsonl', 'xml', 'html', 'htm', 'css', 'yaml', 'yml', 'toml', 'ini', 'log', 'tex', 'py', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'java', 'c', 'h', 'cpp', 'hpp', 'cs', 'go', 'rs', 'rb', 'php', 'swift', 'kt', 'sh', 'ps1', 'bat', 'sql', 'r', 'lua', 'ipynb'],
	media: ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'mp4', 'mov', 'avi', 'mkv', 'webm', 'm4v', 'wmv'],
	archives: ['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz'],
	cad: ['stl', 'step', 'stp', 'iges', 'igs', 'obj', 'fbx', '3mf', 'dwg', 'dxf', 'blend', 'gltf', 'glb', 'skp', 'f3d', 'ply', '3ds', 'sldprt', 'sldasm', 'ifc'],
};
const GROUP_OF = new Map<string, FileGroup>(Object.entries(ENDINGS).flatMap(([g, list]) => list.map((e) => [e, g as FileGroup] as const)));

/** The name's ending, lower case without the dot, or '' (no ending, or one longer than 10 characters). */
export function endingOf(name: string): string {
	const base = name.slice(name.lastIndexOf('/') + 1);
	const dot = base.lastIndexOf('.');
	if (dot <= 0 || base.length - dot > 11) return '';
	return base.slice(dot + 1).toLowerCase();
}

/** "stl, .MP4  zip" -> {stl, mp4, zip}. */
export function parseEndings(text: string | undefined): Set<string> {
	return new Set((text ?? '').split(/[\s,;]+/).map((e) => e.trim().replace(/^\*?\./, '').toLowerCase()).filter((e) => /^[a-z0-9]{1,10}$/.test(e)));
}

/** What a file to save is known as: its name, and when known its size, type and whether the provider calls it a picture. */
export interface FileFacts {
	name: string;
	sizeBytes?: number;
	mime?: string;
	isImage?: boolean;
	/** The fetched bytes (their first few are enough): a picture without an ending is told by them. */
	bytes?: Uint8Array;
}

/** The group a file falls in. */
export function fileGroup(f: FileFacts): FileGroup {
	const byName = GROUP_OF.get(endingOf(f.name));
	if (byName) return byName;
	const mime = (f.mime ?? '').toLowerCase();
	if (f.isImage || mime.startsWith('image/') || (f.bytes && pictureFormat(f.bytes))) return 'pictures';
	if (mime.startsWith('audio/') || mime.startsWith('video/')) return 'media';
	if (mime === 'application/pdf') return 'documents';
	if (mime.startsWith('text/')) return 'text';
	if (/zip|x-7z|x-rar|x-tar|gzip/.test(mime)) return 'archives';
	return 'other';
}

/** No rule set: every file is saved, as before. */
export function noRules(r: FileRules | undefined): boolean {
	return !r || (!(r.skipGroups?.length) && parseEndings(r.skipEndings).size === 0 && !(r.maxMb && r.maxMb > 0));
}

/**
 * Why the rules leave this file out, or null to save it. Call it before a download with what
 * the provider says (name, size, type) and again after it with the real size and bytes.
 */
export function ruledOut(r: FileRules | undefined, f: FileFacts): string | null {
	if (noRules(r)) return null;
	const rules = r!;
	const ending = endingOf(f.name);
	if (ending && parseEndings(rules.skipEndings).has(ending)) return `.${ending} files are left out`;
	const group = fileGroup(f);
	if (rules.skipGroups?.includes(group)) return `${group} are left out`;
	const max = rules.maxMb && rules.maxMb > 0 ? rules.maxMb * 1024 * 1024 : 0;
	if (max && f.sizeBytes !== undefined && f.sizeBytes > max) return `larger than ${rules.maxMb} MB`;
	return null;
}

/**
 * Kept in a file index for a file the rules left out, so it is not asked for again every sync.
 * It starts like the other "skipped" marks, so Refresh index and the other computers' merge leave
 * it alone. It names the rules it was made under: once they change, the file is looked at again.
 */
export const RULED_MARK = 'skipped: file rules ';
export const ruledMark = (r: FileRules | undefined): string => `${RULED_MARK}${rulesKey(r)}`;
export const isRuledMark = (p: string | undefined): boolean => !!p && p.startsWith(RULED_MARK);
/** Left out under the rules in force now (not to be fetched again yet). */
export const stillRuledOut = (p: string | undefined, r: FileRules | undefined): boolean => isRuledMark(p) && p === ruledMark(r) && !noRules(r);

/**
 * A chat whose files the rules left out under other rules than today's: its files are judged
 * again at this sync, whether or not the chat changed (the same for every provider).
 */
export const ruledAgain = (entry: { ruledUnder?: string } | undefined, r: FileRules | undefined): boolean => !!entry?.ruledUnder && entry.ruledUnder !== rulesKey(r);

/** After a chat's files were judged: remember the rules only while they left something out. */
export function noteRuled(entry: { ruledUnder?: string }, leftOut: number, r: FileRules | undefined): void {
	if (leftOut > 0) entry.ruledUnder = rulesKey(r);
	else delete entry.ruledUnder;
}

/** A short key of the rules: when it changes, files left out before are looked at again. */
export function rulesKey(r: FileRules | undefined): string {
	if (noRules(r)) return '';
	const groups = [...(r!.skipGroups ?? [])].sort().join(',');
	const endings = [...parseEndings(r!.skipEndings)].sort().join(',');
	return `${groups}|${endings}|${r!.maxMb && r!.maxMb > 0 ? r!.maxMb : 0}`;
}

/** The rules as saved, with anything odd dropped (a hand-edited or older data.json). */
export function cleanFileRules(v: unknown): FileRules {
	const o = typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {};
	const groups = Array.isArray(o.skipGroups) ? o.skipGroups.filter((g): g is FileGroup => (FILE_GROUPS as readonly unknown[]).includes(g)) : [];
	const out: FileRules = {};
	if (groups.length) out.skipGroups = [...new Set(groups)];
	if (typeof o.skipEndings === 'string' && o.skipEndings.trim()) out.skipEndings = o.skipEndings;
	if (typeof o.maxMb === 'number' && Number.isFinite(o.maxMb) && o.maxMb > 0) out.maxMb = o.maxMb;
	return out;
}
