// Notes another plugin holds encrypted (issue #162).
//
// Protected Note's "File encryption" turns every note into "PNENC1:<ciphertext>" while the vault
// is locked and back when you unlock it; it only decrypts a file that still starts with that
// marker. A sync writing meanwhile would add its log line and properties to the ciphertext of the
// log note (which Protected Note then no longer decrypts) and take every encrypted note for one
// you edited. So no run starts while notes are encrypted, and a note or log that turns up
// encrypted during a run (the lock came while it ran) is left exactly as it is.

import { TFile, type App } from 'obsidian';
import { StopError } from './api';
import { t } from './i18n';
import { currentLogPath } from './log';
import { allEntries } from './reindex';
import { handoffNote, type Settings } from './settings';
import { findFile } from './vaultio';

/** What Protected Note puts at the very start of a note it encrypted. */
export const ENCRYPTED_MARK = 'PNENC1:';

export const isEncryptedText = (text: string): boolean => text.startsWith(ENCRYPTED_MARK);

/** A note the sync was about to rewrite is encrypted: the sync stops, the note stays as it is. */
export class EncryptedNotesError extends StopError {
	constructor(path: string) {
		super(t('sync.encrypted.stopped', { note: path }));
		lastStop = Date.now();
	}
}

let lastStop = 0;
/** A run that began at `since` met an encrypted note: it stopped for that, not for a fault of its source. */
export const stoppedByEncryption = (since: number): boolean => lastStop >= since;

/** How many saved chats' notes are looked at before a run, spread over all of them. */
const SAMPLE = 12;

/**
 * Protected Note's own word that its notes are encrypted now: file encryption on for the whole
 * vault and the notes not decrypted yet. With one protected folder, only the notes themselves say.
 */
function protectedNoteEncrypted(app: App): boolean {
	const plugins = (app as unknown as { plugins?: { plugins?: Record<string, { settings?: unknown } | undefined> } }).plugins?.plugins;
	const s = plugins?.['protected-note']?.settings as { folder?: unknown; fileEncrypt?: { encrypt?: unknown; isAlreadyEncrypted?: unknown } | null } | undefined;
	if (!s || typeof s !== 'object' || !s.fileEncrypt) return false;
	const wholeVault = !s.folder || s.folder === '/';
	return wholeVault && s.fileEncrypt.encrypt === true && s.fileEncrypt.isAlreadyEncrypted === true;
}

/**
 * Asked before every run: the path of a note that is encrypted right now ('' when Protected Note
 * says so itself), or null when the vault reads as usual. Looks at the log note, the Active
 * Context note and a few saved chats spread over the whole history, never at every note.
 */
export async function encryptedNote(app: App, s: Settings): Promise<string | null> {
	if (protectedNoteEncrypted(app)) return '';
	const paths = [currentLogPath(s.logPath)];
	if (s.handoff.enabled) paths.push(handoffNote(s.handoff));
	const notes = [...new Set(allEntries(s).map((e) => e.md))];
	const step = Math.max(1, Math.ceil(notes.length / SAMPLE));
	for (let i = 0; i < notes.length; i += step) paths.push(notes[i]!);
	if (notes.length > 1) paths.push(notes[notes.length - 1]!);
	for (const path of new Set(paths)) {
		const file = path ? findFile(app, path) : null;
		if (!(file instanceof TFile)) continue;
		try {
			if (isEncryptedText(await app.vault.cachedRead(file))) return path;
		} catch {
			// Not readable right now: no reason to hold the sync back.
		}
	}
	return null;
}
