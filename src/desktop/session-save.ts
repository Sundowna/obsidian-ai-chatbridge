// Saves a desktop session's files (Claude Code, Codex) into the vault, next to its transcript:
// <folder>/Attachments/<stem>/ (what you pasted) and <folder>/Artifacts/<stem>/ (what Claude or Codex made),
// the same layout as the claude.ai chats. Files outside the vault are only read, never changed.

import { App, TFile } from 'obsidian';
import { KIND_FOLDER, numbered, safeFileName } from '../files';
import { createNew, ensureFolder, findFile, freeFileName } from '../vaultio';
import { sameSaved } from '../adopt';
import type { SessionFile } from './session-files';
import { claudeHome, sameOrUnder, type DesktopFs } from './scan';
import type { DesktopSession } from './types';
import { ruledOut, type FileRules } from '../file-rules';

/** Bigger files are left where they are (videos, datasets). */
const MAX_BYTES = 25 * 1024 * 1024;

export interface FileSaveContext {
	app: App;
	fs: DesktopFs;
	/** The vault's folder on disk: files already inside it are linked, not copied. */
	vaultBase?: string;
	/** Your file rules: which files are left out (file-rules.ts). */
	rules?: FileRules;
}

export interface FileSaveResult {
	/** File key -> vault path, for the transcript and the index. */
	files: Record<string, string>;
	saved: number;
	/** Files your file rules left out. */
	ruledOut: number;
}

function equalBytes(a: ArrayBuffer, b: ArrayBuffer): boolean {
	if (a.byteLength !== b.byteLength) return false;
	const x = new Uint8Array(a);
	const y = new Uint8Array(b);
	for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
	return true;
}

function fromBase64(data: string): ArrayBuffer {
	const bin = atob(data);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out.buffer;
}

const toBuffer = (u: Uint8Array): ArrayBuffer => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
const slashes = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '');

/**
 * A temp folder: Windows (AppData/Local/Temp), Linux (/tmp, /var/tmp) and macOS
 * (/var/folders/…/T, and the same under /private, where macOS really keeps them).
 */
export function inTempFolder(path: string): boolean {
	const p = slashes(path);
	return /\/AppData\/Local\/Temp\//i.test(p) || /^(\/private)?\/(tmp|var\/tmp|var\/folders)\//.test(p);
}

/** Working copies Claude wrote for itself: kept only if it sent or published them. */
function scratch(ctx: FileSaveContext, path: string): boolean {
	return sameOrUnder(path, claudeHome(ctx.fs)) || inTempFolder(path);
}

/**
 * The file's bytes: from disk (its latest version), else what the session itself holds.
 * `fromText`: they are the session's own text (a file it wrote, gone from disk or never there).
 */
async function bytesOf(ctx: FileSaveContext, f: SessionFile): Promise<{ bytes: ArrayBuffer; fromText: boolean } | null> {
	if (f.source) {
		const st = await ctx.fs.stat(f.source);
		if (st && st.size > MAX_BYTES) return null;
		const b = st ? await ctx.fs.readBytes(f.source) : null;
		if (b) return { bytes: toBuffer(b), fromText: false };
	}
	if (f.bytes) return { bytes: f.bytes, fromText: false };
	if (f.base64) return { bytes: fromBase64(f.base64), fromText: false };
	if (f.text !== undefined) return { bytes: toBuffer(new TextEncoder().encode(f.text)), fromText: true };
	return null;
}

export async function saveSessionFiles(
	ctx: FileSaveContext,
	session: Pick<DesktopSession, 'files'>,
	folder: string,
	stem: string,
	previous: Record<string, string> = {},
): Promise<FileSaveResult> {
	const { app } = ctx;
	const out: FileSaveResult = { files: {}, saved: 0, ruledOut: 0 };
	const base = ctx.vaultBase ? slashes(ctx.vaultBase) : undefined;
	for (const f of session.files ?? []) {
		if (f.source && base && sameOrUnder(f.source, base)) {
			// Already a note in this vault: link it where it is.
			const rel = slashes(f.source).slice(base.length + 1);
			const inVault = findFile(app, rel) ?? app.vault.getFiles().find((x) => x.path.toLowerCase() === rel.toLowerCase());
			if (inVault instanceof TFile) out.files[f.key] = inVault.path;
			continue;
		}
		if (f.source && !f.explicit && scratch(ctx, f.source)) continue;
		// Your file rules judge what is read from disk or held as bytes, never the session's own text
		// (a drawing, a file written in full there, even when the file on disk is gone since): like
		// pasted text on claude.ai, it is always saved.
		// A file left out that was saved before stays linked: the rules stop new copies, they never unlink.
		const leaveOut = (): void => {
			const kept = previous[f.key] ? findFile(app, previous[f.key]!) : null;
			if (kept instanceof TFile) out.files[f.key] = kept.path;
			else out.ruledOut++;
		};
		if (ctx.rules && f.source) {
			const st = await ctx.fs.stat(f.source);
			if (st && ruledOut(ctx.rules, { name: f.name, sizeBytes: st.size })) {
				leaveOut();
				continue;
			}
		}
		const got = await bytesOf(ctx, f);
		if (!got) {
			// Gone from this computer, and the history does not know the copy saved earlier (a session
			// taken over from a backup, adopt.ts): the file of that name in the session's folder is it.
			if (!previous[f.key]) {
				const kept = findFile(app, `${folder}/${KIND_FOLDER[f.kind]}/${stem}/${safeFileName(f.name)}`);
				if (kept instanceof TFile) out.files[f.key] = kept.path;
			}
			continue;
		}
		const { bytes } = got;
		if (ctx.rules && !got.fromText && ruledOut(ctx.rules, { name: f.name, sizeBytes: bytes.byteLength, bytes: new Uint8Array(bytes.slice(0, 16)) })) {
			leaveOut();
			continue;
		}
		// Saved before (an earlier version of this session) and unchanged: link that copy.
		const old = previous[f.key] ? findFile(app, previous[f.key]!) : null;
		if (old instanceof TFile && old.stat.size === bytes.byteLength && equalBytes(await app.vault.readBinary(old), bytes)) {
			out.files[f.key] = old.path;
			continue;
		}
		const dir = `${folder}/${KIND_FOLDER[f.kind]}/${stem}`;
		// In the vault already without the history knowing it (a session taken over from a backup
		// or another computer, adopt.ts): linked, no second copy.
		const there = await sameSaved(app, dir, safeFileName(f.name), bytes);
		if (there) {
			out.files[f.key] = there;
			continue;
		}
		await ensureFolder(app, dir);
		const path = `${dir}/${freeFileName(app, dir, safeFileName(f.name), numbered)}`;
		await createNew(app, path, bytes);
		out.files[f.key] = path;
		out.saved++;
	}
	return out;
}
