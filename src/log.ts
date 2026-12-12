// Appends one line per run to the log note, grouped by "## YYYY-MM". With several computers on
// one vault, each computer has a log note of its own.

import { App, normalizePath, TFile } from 'obsidian';
import { isEncryptedText } from './encrypted-notes';
import { ensureFolder, findFile } from './vaultio';

let logComputer: string | undefined;

/**
 * Several computers sync this vault: each writes its own log note, "<log> (<computer>).md", so
 * no file has two writers (a sync tool would keep both versions of a note two computers added a
 * line to). Undefined = one computer, the log note as set.
 */
export function setLogComputer(name: string | undefined): void {
	logComputer = name?.trim() || undefined;
}

/** Where this computer's log lines go: the log note itself, or its own copy beside it. */
export function logPathFor(logPath: string, computer: string | undefined): string {
	const path = normalizePath(logPath);
	if (!computer) return path;
	const dot = path.lastIndexOf('.');
	const slash = path.lastIndexOf('/');
	return dot > slash ? `${path.slice(0, dot)} (${computer})${path.slice(dot)}` : `${path} (${computer})`;
}

/** Where this computer's log lines go right now. */
export const currentLogPath = (logPath: string): string => logPathFor(logPath, logComputer);

export async function appendLog(app: App, logPath: string, line: string, when: Date): Promise<void> {
	const path = logPathFor(logPath, logComputer);
	const month = `${when.getFullYear()}-${String(when.getMonth() + 1).padStart(2, '0')}`;
	const existing = findFile(app, path);

	if (!(existing instanceof TFile)) {
		await ensureFolder(app, path.split('/').slice(0, -1).join('/'));
		await app.vault.create(path, `---\nunread: true\n---\n\n## ${month}\n${line}\n`);
		return;
	}
	// Encrypted by another plugin right now (encrypted-notes.ts): a line added to the ciphertext
	// would keep the log from ever being decrypted. This line is given up; the log stays whole.
	let encrypted = false;
	await app.vault.process(existing, (data) => {
		if (isEncryptedText(data)) {
			encrypted = true;
			return data;
		}
		let d = data.replace(/\s*$/, '\n');
		if (!d.includes(`## ${month}`)) d += `\n## ${month}\n`;
		return `${d}${line}\n`;
	});
	if (encrypted) return;
	await app.fileManager.processFrontMatter(existing, (fm: Record<string, unknown>) => {
		fm.unread = true;
	});
}
