// The messages of a raw file, compared across versions (trim-versions.ts, versions.ts
// `keepVersion`). Pure: no Obsidian.

/** A JSON value with its keys sorted, so the same message always reads the same. */
export function canonical(value: unknown): string {
	return JSON.stringify(value, (_key, v: unknown) => {
		if (v === null || typeof v !== 'object' || Array.isArray(v)) return v;
		return Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
	});
}

/** The list each provider keeps its messages in (claude.ai; ChatGPT, Lumo, Hermes, AI Studio; Gemini, Codex cloud; Claude Code cloud). */
const LISTS = ['chat_messages', 'messages', 'turns', 'events'] as const;

/**
 * The messages of one raw file, each as text: a `.jsonl` file's lines (Claude Code and Codex on
 * this computer), else the items of its message list. Null when the file has no shape this
 * pass knows (then nothing is compared, and the version stays).
 */
export function itemsOf(text: string, path: string): string[] | null {
	if (/\.jsonl$/i.test(path)) return text.split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => l.trim() !== '');
	let o: unknown;
	try {
		o = JSON.parse(text);
	} catch {
		return null;
	}
	if (o === null || typeof o !== 'object' || Array.isArray(o)) return null;
	for (const key of LISTS) {
		const list = (o as Record<string, unknown>)[key];
		if (Array.isArray(list)) return list.map(canonical);
	}
	return null;
}

/** True when every message of `earlier` is in `current`, unchanged (as often as it is there). */
export function covers(current: string[], earlier: string[]): boolean {
	const count = new Map<string, number>();
	for (const m of current) count.set(m, (count.get(m) ?? 0) + 1);
	for (const m of earlier) {
		const n = count.get(m) ?? 0;
		if (n === 0) return false;
		count.set(m, n - 1);
	}
	return true;
}

/** The messages of several raw files (new content, not yet in the vault) together; null if one has no known shape. */
export function itemsOfAll(texts: readonly (string | ArrayBuffer)[], path: string): string[] | null {
	const out: string[] = [];
	for (const t of texts) {
		const items = itemsOf(typeof t === 'string' ? t : new TextDecoder().decode(t), path);
		if (!items) return null;
		out.push(...items);
	}
	return out;
}
