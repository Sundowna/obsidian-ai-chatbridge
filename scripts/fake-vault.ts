// Reading and rewriting files in a test vault that is a Map of path -> content.
// Spread it into a fake vault next to its own create/getAbstractFileByPath.

import { TFile } from 'obsidian';

type Content = string | ArrayBuffer;
interface Named {
	path: string;
}

const text = (v: Content | undefined): string => (v === undefined ? '' : typeof v === 'string' ? v : new TextDecoder().decode(v));

function bytes(v: Content | undefined): ArrayBuffer {
	if (v !== undefined && typeof v !== 'string') return v;
	const u = new TextEncoder().encode(v ?? '');
	return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength);
}

/** `asText`: keep binary writes as text too (for vaults whose Map holds strings only). */
export function readWrite<T extends Content>(files: Map<string, T>, asText = true) {
	return {
		read: async (f: Named) => text(files.get(f.path)),
		cachedRead: async (f: Named) => text(files.get(f.path)),
		readBinary: async (f: Named) => bytes(files.get(f.path)),
		modify: async (f: Named, d: string) => void files.set(f.path, d as T),
		process: async (f: Named, fn: (current: string) => string) => {
			const next = fn(text(files.get(f.path)));
			files.set(f.path, next as T);
			return next;
		},
		modifyBinary: async (f: Named, d: ArrayBuffer) => void files.set(f.path, (asText ? text(d) : d) as T),
		createBinary: async (p: string, d: ArrayBuffer) => {
			if (files.has(p)) throw new Error('exists ' + p);
			files.set(p, (asText ? text(d) : d) as T);
		},
	};
}

/** A vault file as Obsidian lists it (path, name, extension). */
function listed(path: string): TFile {
	const name = path.split('/').pop() ?? path;
	const dot = name.lastIndexOf('.');
	return Object.assign(new TFile(path, { size: 0 }), { path, name, basename: dot > 0 ? name.slice(0, dot) : name, extension: dot > 0 ? name.slice(dot + 1) : '' });
}

/** Simple `key: value` front matter, quotes taken off. Enough for uuid:, session:, session_id: and raw:. */
function frontMatter(t: string): Record<string, string> | undefined {
	const m = /^---\n([\s\S]*?)\n---/.exec(t.replace(/\r\n/g, '\n'));
	if (!m) return undefined;
	const fm: Record<string, string> = {};
	for (const line of m[1]!.split('\n')) {
		const kv = /^([\w-]+):\s*(.*)$/.exec(line);
		if (!kv) continue;
		let v = kv[2]!.trim();
		if (/^"(.*)"$/.test(v)) v = JSON.parse(v) as string;
		else if (/^'(.*)'$/.test(v)) v = v.slice(1, -1).replace(/''/g, "'");
		fm[kv[1]!] = v;
	}
	return fm;
}

/** A metadata cache over any vault: `paths` lists the files there now, `content` reads one. */
export function metadataOver(paths: () => string[], content: (path: string) => string) {
	return {
		getFileCache: (f: Named) => ({ frontmatter: frontMatter(content(f.path)) }),
		// A link resolves to the one file with that name (or that name plus an extension); a link
		// with a folder in it (as the plugin writes raw: links) to that path, as Obsidian does.
		getFirstLinkpathDest: (link: string) => {
			const hit = paths().find((p) => {
				const n = link.includes('/') ? p : p.split('/').pop()!;
				return n === link || n.replace(/\.[^.]+$/, '') === link;
			});
			return hit ? listed(hit) : null;
		},
	};
}

/** Files as Obsidian's vault.getFiles() lists them. */
export const listFiles = (paths: string[]): TFile[] => paths.map(listed);

/**
 * What the sync's look-up by chat ID (reindex.ts `vaultLookup`) reads: the vault's file list and
 * the metadata cache, built from a Map vault. Spread `getFiles` into the fake vault and set
 * `metadataCache` on the fake app.
 */
export function lookupParts<T extends Content>(files: Map<string, T>) {
	return {
		getFiles: () => listFiles([...files.keys()]),
		metadataCache: metadataOver(() => [...files.keys()], (p) => text(files.get(p))),
	};
}
