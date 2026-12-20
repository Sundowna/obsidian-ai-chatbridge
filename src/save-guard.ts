import type { App } from 'obsidian';
import { noteProps } from './adopt';
import { fileStamps } from './quick-check';
import type { IndexEntry } from './types';
import { findFile } from './vaultio';
import { fingerprintText } from './versions';

/** Snapshot only the chat being downloaded. Check again before versioning or journalling. */
export async function guardSave(app: App, index: Record<string, IndexEntry>, id: string, listed: string) {
	const before = index[id];
	const history = JSON.stringify(before);
	const snapshot = async () => {
		if (!before) return '';
		const paths = [before.json, ...(before.older ?? []), before.md];
		const stamps = await Promise.all(paths.map(async path => {
			if (!findFile(app, path)) return null;
			return (await fileStamps(app, [path]))?.[0] ?? fingerprintText(await app.vault.adapter.read(path));
		}));
		return JSON.stringify(stamps);
	};
	const start = await snapshot();
	return async (received: string | number, recovery = false): Promise<boolean> => {
		if (history !== JSON.stringify(index[id])) return false;
		if (!before) return true;
		const incoming = typeof received === 'number' ? received * 1000 : Date.parse(received);
		const previous = Date.parse(before.updated_at);
		const revision = Date.parse(listed);
		if (![incoming, previous, revision].every(Number.isFinite)) return false;
		if (revision < previous || (!recovery && (revision === previous || incoming <= previous))) return false;
		const precision = typeof received === 'number' ? 1000 : 1;
		if (revision - incoming >= precision) return false;
		if (findFile(app, before.md)) {
			const props = noteProps(await app.vault.adapter.read(before.md));
			if (props.uuid && props.uuid !== id) return false;
			const saved = Date.parse(props.updated ?? '');
			if (saved > revision || (!recovery && saved >= incoming)) return false;
		}
		if (findFile(app, before.json)) {
			try {
				const raw = JSON.parse(await app.vault.adapter.read(before.json)) as Record<string, unknown>;
				if ((raw.uuid ?? raw.conversation_id) !== id) return false;
				const saved = typeof raw.update_time === 'number' ? raw.update_time * 1000 : Date.parse(String(raw.updated_at));
				if (saved > incoming || (!recovery && saved === incoming)) return false;
			} catch {
				// Let the provider's existing recovery path handle a damaged archive.
				if (!recovery) return false;
			}
		}
		return start === (await snapshot()) && history === JSON.stringify(index[id]);
	};
}
