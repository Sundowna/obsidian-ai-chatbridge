// This computer's name, for the folders that hold sessions stored on it ("Code-Local/Tower").

import { safeTitle } from './naming';

export const UNNAMED_COMPUTER = 'This computer';

/**
 * The computer's own name out of its network name. macOS and Linux report the name with the
 * network's ending ("My-MacBook.local", "tower.fritz.box"), which changes with the
 * network; only the first part is the computer. An IP address is no name at all.
 */
export function hostLabel(hostname: string): string {
	const name = hostname.trim();
	if (/^\d{1,3}(\.\d{1,3}){3}$/.test(name) || name.includes(':')) return '';
	return name.split('.')[0] ?? '';
}

let kept: string | undefined;

/**
 * The name this device keeps for this vault, settled once at start-up (computers/store.ts
 * `identify`): renaming the computer in its system settings must not orphan its sync history
 * or its "Code-Local/<computer>" folders. Empty = back to the network name.
 */
export function setComputerName(name: string | undefined): void {
	kept = name?.trim() || undefined;
}

/** This device's name as a folder name, e.g. "Tower": the kept one, else the network name. Never empty. */
export function computerName(): string {
	return kept ?? hostComputerName();
}

/** The computer's network name as a folder name, e.g. "Tower". Never empty. */
export function hostComputerName(): string {
	try {
		const req = typeof window === 'undefined' ? undefined : (window as unknown as { require?: (m: string) => unknown }).require;
		const os = typeof req === 'function' ? (req('os') as { hostname(): string }) : null;
		const name = hostLabel(os?.hostname() ?? '');
		return name ? safeTitle(name) : UNNAMED_COMPUTER;
	} catch {
		return UNNAMED_COMPUTER;
	}
}

/** The folder names that hold one subfolder per computer ("Claude/Code-Local/<computer>"). */
const PER_COMPUTER = ['Code-Local', 'Codex-Local'];

/**
 * A local-session folder as this computer uses it. The folder setting lives in data.json, which
 * every computer shares, so it names the computer that set it ("…/Code-Local/Tower"). Inside the
 * layout the part after "Code-Local" or "Codex-Local" is always this computer's own name, so each
 * computer files its own sessions under its own folder and never under another's (plan B, 2026-12-19).
 * A folder outside the layout (chosen by hand) is used as it is.
 */
export function localFolder(folder: string, computer = computerName()): string {
	const parts = folder.split('/');
	const at = parts.findIndex((p, i) => PER_COMPUTER.includes(p) && i > 0 && parts[i - 1] === (p === 'Code-Local' ? 'Claude' : 'ChatGPT'));
	if (at < 0 || at + 1 >= parts.length || !parts[at + 1]) return folder;
	parts[at + 1] = computer;
	return parts.join('/');
}
