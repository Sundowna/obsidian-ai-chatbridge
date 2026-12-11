// Reading and writing the computer files and the busy marker, in the plugin's own folder
// (<vault>/.obsidian/plugins/ai-chatbridge/), which travels with the vault. See split.ts.

import { Platform, type DataAdapter } from 'obsidian';
import { computerName, hostComputerName, setComputerName } from '../computer';
import { normalizeSettings } from '../migrate';
import type { Settings } from '../settings';
import { anyBusyElsewhere, BUSY_FILE, BUSY_FOLDER, idleMarker, parseBusy, runningMarker, type BusyMarker } from './busy';
import { mergeOthers } from './merge';
import {
	COMPUTER_FILE_VERSION, hasMachinePart, isUnsplit, joinSaved, machinePart, machinePaths, parseComputerFile, splitSettings, withoutMachinePart, type ComputerFile,
} from './split';

/** Desktop and Hermes history found in data.json on a computer it did not come from, kept for that one. */
const UNCLAIMED = '_unclaimed.json';
const FOLDER = 'computers';

/** Whether a folder or file path exists on this computer (desktop only). */
function pathExists(path: string): boolean {
	try {
		const req = (window as unknown as { require?: (m: string) => unknown }).require;
		if (typeof req !== 'function') return false;
		const fs = req('fs') as { existsSync(p: string): boolean };
		const os = req('os') as { homedir(): string };
		const full = path.startsWith('~') ? os.homedir() + path.slice(1) : path;
		return fs.existsSync(full);
	} catch {
		return false;
	}
}

/** True when the desktop and Hermes history in `f` belongs to this computer (or it has none). */
export function belongsHere(f: ComputerFile, exists: (p: string) => boolean = pathExists): boolean {
	const paths = machinePaths(f);
	return paths.length === 0 || paths.some((p) => exists(p));
}

export interface Loaded {
	/** data.json joined with this computer's file, for normalizeSettings. */
	raw: unknown;
	/** data.json still held everything: keep a copy and save once, which splits it. */
	firstSplit: boolean;
	/** Desktop or Hermes history that was not this computer's and was put aside. */
	putAside: boolean;
}

/** Obsidian's storage for this vault on this device (app.loadLocalStorage / saveLocalStorage): it never travels. */
export interface DeviceStorage {
	load(key: string): unknown;
	save(key: string, value: unknown): void;
}

export const DEVICE_KEY = 'ai-chatbridge-computer';

const newDeviceId = (): string => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export class ComputerStore {
	/** This computer's name, also its file name. Settled by `identify` at start-up. */
	here = computerName();
	/** This device's own ID, written into its file. */
	private deviceId: string | undefined;
	private seenOthers = false;
	/** When this computer's own file was last saved (ISO), '' = never. */
	private ownSavedAt = '';
	private lastOwn = '';
	private lastShared = '';

	constructor(private readonly adapter: () => DataAdapter, private readonly pluginDir: () => string | undefined) {}

	private dir(): string | null {
		const d = this.pluginDir();
		return d ? `${d}/${FOLDER}` : null;
	}

	private ownPath(): string | null {
		const dir = this.dir();
		return dir ? `${dir}/${this.here}.json` : null;
	}

	/**
	 * Settles this device's name for this vault, once, and keeps it in Obsidian's local storage
	 * (which never travels with the vault): the network name the first time, the kept name ever
	 * after, so renaming the computer does not orphan its history. A second computer with the
	 * same network name is told apart by the device ID in the file and becomes "<name> 2".
	 *
	 * Whose is a file under our name?
	 * - no device ID in it (written before IDs): ours, the name decides, as it always did;
	 * - our ID: ours;
	 * - another ID, and this device has no kept name (first start here, or Obsidian's local
	 *   storage was lost): ours when its desktop or Hermes folders are on this computer; its ID
	 *   becomes ours again. Otherwise, and whenever this device has a kept ID of its own, it is
	 *   another computer's.
	 */
	async identify(storage: DeviceStorage, belongs: (f: ComputerFile) => boolean = belongsHere, host = hostComputerName()): Promise<void> {
		const saved = storage.load(DEVICE_KEY) as { name?: unknown; id?: unknown } | null;
		const savedName = saved && typeof saved.name === 'string' && saved.name.trim() ? saved.name.trim() : undefined;
		const keptId = saved && typeof saved.id === 'string' && saved.id ? saved.id : undefined;
		let id = keptId ?? newDeviceId();
		const base = savedName ?? host;
		const dir = this.dir();
		let name = base;
		if (dir) {
			for (let n = 2; n < 50; n++) {
				const f = parseComputerFile((await this.read(`${dir}/${name}.json`)) ?? '');
				if (!f || f.device === undefined || f.device === id) break;
				if (keptId === undefined && hasMachinePart(f) && belongs(f)) {
					id = f.device; // this computer's own file, its local storage was lost
					break;
				}
				name = `${base} ${n}`;
			}
		}
		this.here = name;
		this.deviceId = id;
		setComputerName(name);
		if (savedName !== name || !saved || saved.id !== id) storage.save(DEVICE_KEY, { name, id });
	}

	private async read(path: string): Promise<string | null> {
		try {
			return (await this.adapter().exists(path)) ? await this.adapter().read(path) : null;
		} catch {
			return null;
		}
	}

	private async write(path: string, text: string): Promise<void> {
		const dir = path.slice(0, path.lastIndexOf('/'));
		if (!(await this.adapter().exists(dir))) await this.adapter().mkdir(dir);
		await this.adapter().write(path, text);
	}

	/** data.json (as loaded) plus this computer's file. Splits an old data.json the first time. */
	async load(shared: unknown): Promise<Loaded> {
		this.lastShared = JSON.stringify(shared ?? null);
		const ownPath = this.ownPath();
		// No plugin folder known (never the case inside Obsidian): everything stays in data.json.
		if (!ownPath) return { raw: shared, firstSplit: false, putAside: false };
		let own = parseComputerFile((await this.read(ownPath)) ?? '');
		if (own) {
			this.lastOwn = comparable(own);
			this.ownSavedAt = own.savedAt;
		}
		if (shared === null || shared === undefined) return { raw: shared, firstSplit: false, putAside: false };
		if (isUnsplit(shared)) {
			// Everything still sits in data.json. Its web history is fine anywhere (combining only
			// adds); its desktop and Hermes history is only right on the computer it came from.
			const { local } = splitSettings(normalizeSettings(shared).settings, this.here);
			let keep = own ?? local;
			let putAside = false;
			if (!own && hasMachinePart(local) && !belongsHere(local)) {
				await this.putAside(machinePart(local));
				keep = withoutMachinePart(local);
				putAside = true;
			}
			return { raw: joinSaved(shared, keep), firstSplit: true, putAside };
		}
		if (!own) own = await this.adoptUnclaimed();
		return { raw: joinSaved(shared, own), firstSplit: false, putAside: false };
	}

	private async putAside(part: ComputerFile): Promise<void> {
		const dir = this.dir();
		if (!dir) return;
		try {
			await this.write(`${dir}/${UNCLAIMED}`, JSON.stringify(part));
		} catch (e) {
			console.error('AI ChatBridge: could not put the other computer\'s history aside', e instanceof Error ? e.message : e);
		}
	}

	/** A new computer with no file yet takes the history put aside earlier, if it was this one's. */
	private async adoptUnclaimed(): Promise<ComputerFile | null> {
		const dir = this.dir();
		if (!dir) return null;
		const f = parseComputerFile((await this.read(`${dir}/${UNCLAIMED}`)) ?? '');
		if (!f || !hasMachinePart(f) || machinePaths(f).length === 0 || !belongsHere(f)) return null;
		// Left empty rather than deleted: nothing in the plugin's folders is ever deleted.
		await this.write(`${dir}/${UNCLAIMED}`, JSON.stringify({ v: COMPUTER_FILE_VERSION, computer: '', savedAt: new Date().toISOString(), accounts: {} }));
		return { ...f, computer: this.here };
	}

	/** Writes data.json (only when what you set changed) and this computer's file (when its history changed). */
	async save(s: Settings, saveData: (data: unknown) => Promise<void>): Promise<void> {
		// No plugin folder known: keep everything in data.json, as before, rather than lose the history.
		if (!this.ownPath()) {
			await saveData(s);
			return;
		}
		const { shared, local } = splitSettings(s, this.here);
		if (this.deviceId) local.device = this.deviceId;
		const sharedText = JSON.stringify(shared);
		if (sharedText !== this.lastShared) {
			await saveData(shared);
			this.lastShared = sharedText;
		}
		// A phone does not sync by itself, so it has no history of its own to keep.
		if (Platform.isMobile) return;
		const text = comparable(local);
		const path = this.ownPath();
		if (!path || text === this.lastOwn) return;
		await this.write(path, JSON.stringify(local));
		this.lastOwn = text;
		this.ownSavedAt = local.savedAt;
	}

	/** data.json changed on disk: is it something other than what we wrote? */
	isNewShared(loaded: unknown): boolean {
		return JSON.stringify(loaded ?? null) !== this.lastShared;
	}

	noteShared(loaded: unknown): void {
		this.lastShared = JSON.stringify(loaded ?? null);
	}

	/** Every other computer's file (and copies a sync tool made of one when both changed it). */
	async others(): Promise<ComputerFile[]> {
		const dir = this.dir();
		if (!dir) return [];
		let files: string[];
		try {
			if (!(await this.adapter().exists(dir))) return [];
			files = (await this.adapter().list(dir)).files;
		} catch {
			return [];
		}
		const out: ComputerFile[] = [];
		const own = this.ownPath();
		for (const path of files) {
			if (!path.endsWith('.json') || path === own || path.endsWith(`/${UNCLAIMED}`)) continue;
			const f = parseComputerFile((await this.read(path)) ?? '');
			if (f) out.push(f);
		}
		this.seenOthers = out.some((f) => f.computer !== this.here);
		return out;
	}

	/**
	 * This computer's place among the computers on this vault when one of them is to answer a
	 * request (remote/): the number of others whose history file was saved after ours, so the
	 * computer that synced last goes first. A computer with no file yet goes last.
	 */
	async turnRank(): Promise<number> {
		const names = new Set<string>();
		for (const f of await this.others()) if (f.computer !== this.here && f.savedAt > this.ownSavedAt) names.add(f.computer);
		return names.size;
	}

	/** Whether another computer's history file was there at the last look: this vault has several computers. */
	get shared(): boolean {
		return this.seenOthers;
	}

	/** Brings in what the other computers synced. Returns how many chats were learned or updated. */
	async mergeOthers(s: Settings, exists: (path: string) => boolean): Promise<number> {
		if (Platform.isMobile) return 0;
		return mergeOthers(s, await this.others(), this.here, exists);
	}

	// --- the busy marker ---------------------------------------------------------

	/** This computer's own marker: "busy/<computer>.json". No other computer writes it. */
	private busyPath(): string | null {
		const d = this.pluginDir();
		return d ? `${d}/${BUSY_FOLDER}/${this.here}.json` : null;
	}

	/** Every marker there is: one per computer, a sync tool's clash copies, and the old shared file. */
	async busyMarkers(): Promise<BusyMarker[]> {
		const d = this.pluginDir();
		if (!d) return [];
		const paths = [`${d}/${BUSY_FILE}`];
		try {
			if (await this.adapter().exists(`${d}/${BUSY_FOLDER}`)) paths.push(...(await this.adapter().list(`${d}/${BUSY_FOLDER}`)).files.filter((p) => p.endsWith('.json')));
		} catch {
			// The folder cannot be listed right now: the old file alone.
		}
		const out: BusyMarker[] = [];
		for (const path of paths) {
			const m = parseBusy((await this.read(path)) ?? '');
			if (m) out.push(m);
		}
		return out;
	}

	/** Another computer that is syncing right now, or null. */
	async busyElsewhere(now = Date.now()): Promise<BusyMarker | null> {
		return anyBusyElsewhere(await this.busyMarkers(), this.here, now);
	}

	async markRunning(startedAt: number): Promise<void> {
		await this.writeBusy(runningMarker(this.here, startedAt, Date.now()));
	}

	async markIdle(): Promise<void> {
		await this.writeBusy(idleMarker(this.here, Date.now()));
	}

	private async writeBusy(m: BusyMarker): Promise<void> {
		const path = this.busyPath();
		if (!path) return;
		try {
			await this.write(path, JSON.stringify(m));
		} catch (e) {
			console.error('AI ChatBridge: could not write the busy marker', e instanceof Error ? e.message : e);
		}
	}
}

/** A computer file without its save time, to tell whether anything changed. */
function comparable(f: ComputerFile): string {
	return JSON.stringify({ ...f, savedAt: '' });
}
