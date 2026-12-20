import { apiVersion, Notice, Platform, Plugin, setIcon } from 'obsidian';
import { chatsOf, everyChat, trimAll, trimLogLine, type ChatRaws } from './trim-versions';
import { appendLog, setLogComputer } from './log';
import { Arrivals, MAX_WAIT_MS } from './computers/arrivals';
import { ChatLinkModal } from './ui/gemini-link';
import { errorLogAccounts, flushErrorLog, initErrorLog, pruneErrors } from './error-log';
import { autoRunsOf, handoffNote, MIN_INTERVAL_MINUTES, type ChatgptAccount, type ClaudeAccount, type GeminiAccount, type LumoAccount, type Settings } from './settings';
import { accountsOf, hasPastedSession, loginRef, SITE_LABEL, withAccount, type AnyAccount } from './accounts';
import { coolingUntil, type Cooling } from './rate-limit';
import { normalizeSettings } from './migrate';
import { AIChatBridgeSettingTab } from './ui/settings-tab';
import { anyDesktopEnabled, elsewhereText, runDesktopSync, type DesktopOnly } from './desktop/sync';
import { folderExists, layoutMoves, moveToAppLayout, pruneEmpty } from './desktop/layout';
import { masterRaw, mirrorRaw } from './raw-folders';
import { allRawMoves, moveRawFiles } from './raw-move';
import { refreshIndex, type ReindexResult, reindexText } from './reindex';
import { mergeLogLine, mergeReportText, runMerge, writeMergeReport, type MergePreview, type MergeResult, type PreviewGroup } from './merge-run';
import { mayStartWhileMergeWaits, MERGE_NOT_STARTED_TEXT, MERGE_NOT_STOPPED_TEXT, MERGE_WAITING_TEXT, startMergeWhenIdle } from './merge-wait';
import { MergeModal } from './ui/merge-modal';
import { runSync } from './sync';
import { diagnoseActiveChat } from './diagnose';
import { encryptedNote, stoppedByEncryption } from './encrypted-notes';
import { testMobileConnection } from './mobile/connection-test';
import { RemoteSync } from './remote/controller';
import { ComputerStore } from './computers/store';
import { ALIVE_EVERY_MS, busyText, type BusyMarker } from './computers/busy';
import { joinSaved, splitSettings } from './computers/split';
import { syncedLastHere } from './computers/merge';
import { ConfirmModal } from './ui/modals';
import { findFile } from './vaultio';
import { followRename } from './follow';
import { moveChatFolder, type ChatFolderMoveResult } from './chat-folder-move';
import { chatFolderStorage, type ChatFolderTarget } from './chat-folder-target';
import { closeLoginWindows, isLoggedIn, type LoginRef, type Provider } from './login';
import { StopError } from './api';
import { runGptSync } from './chatgpt/sync';
import { registerLayoutIcons } from './chatgpt/layout-view';
import { setPromptBox } from './prompt-box';
import { registerPromptBoxView } from './prompt-box-view';
import { retrofitPromptBoxes } from './prompt-box-retrofit';
import { runLumoSync } from './lumo/sync';
import { runGeminiSync } from './gemini/sync';
import { runStudioSync } from './studio/sync';
import { anyHermesEnabled, runHermesSync } from './hermes/sync';
import { anyMemoryEnabled, runMemorySync } from './memory/sync';
import { chatCountStatus, SyncProgress } from './progress';
import { dailyUpkeep, updateLive } from './handoff/run';
import { copyHandover, HandoverModal } from './ui/handover-modal';
import { EnrolModal } from './ui/enrol-modal';
import { chatOfNote } from './handoff/core';
import { renameOldSystemFiles } from './system-names';
import { localDate } from './naming';
import { DESKTOP_ALL, DESKTOP_EVERY_ACCOUNT, HERMES, MEMORY, runKey, type LastRun, type RunOutcome } from './last-run';
import { hasArchiveToRestore, restoreSavedChats, separateSavedChats, type ArchiveTarget } from './archive-local';
import { archiveSummary } from './archive-move';
import { LinkManager } from './link/manager';
import type { TokenStore } from './link/server';
import { browserNameProblem, isMadeUpBrowserName, kindName, LINK_PROVIDERS, pickBrowser, secretTokenStore, usesBrowserLink } from './link/account';
import { setBrowserLink } from './transport';
import { t } from './i18n';

type SyncTrigger = 'manual' | 'auto' | 'resume';

/** One run of one thing: an account's website, or the desktop apps. */
type Target =
	| ArchiveTarget & { forceFull?: boolean }
	| { kind: 'lumo'; account: LumoAccount }
	| { kind: 'gemini'; account: GeminiAccount }
	| { kind: 'studio'; account: GeminiAccount }
	| { kind: 'desktop'; only?: DesktopOnly; label?: string }
	| { kind: 'hermes'; profileId?: string; label?: string }
	| { kind: 'memory' };

/** web = the provider's chat website; studio = Google AI Studio, which shares the Google login. */
export type Surface = 'web' | 'desktop' | 'studio';

export default class AIChatBridge extends Plugin {
	settings!: Settings;
	private running = false;
	/** Saved notes are being brought in line with "Show your messages in a box". */
	private promptBoxPass = false;
	/** The running work is a project-list fetch, not a sync. */
	private fetchingList = false;
	private timer: number | null = null;
	/** When the automatic sync timer fires next (ms), or null when it is off. */
	private nextAutoAt: number | null = null;
	/** The AI memory sync's own timer (Memory tab), apart from the chat sync's. */
	private memoryTimer: number | null = null;
	private gptResumeTimer: number | null = null;
	private showingGptCooldown = false;
	private unloaded = false;
	/**
	 * Sources that stopped with an error (run key -> label). The automatic sync skips only these
	 * until they sync without an error again, by hand or otherwise; everything else keeps syncing.
	 */
	private paused = new Map<string, string>();

	/** Status bar text while a sync runs (empty otherwise). */
	private statusEl: HTMLElement | null = null;
	private ribbonEl: HTMLElement | null = null;
	/** Stop was asked for: the running sync ends after its current chat. */
	private stopRequested = false;
	/** "Merge N chats" was pressed during a sync: it starts when that sync ends (merge-wait.ts). */
	private mergeWaiting = false;
	/** The merge is running: the Sync button and the status bar do not stop it, only the Stop command does. */
	private merging = false;
	/** Waiting for the running sync to end (the waiting merge). */
	private idleWaiters: (() => void)[] = [];
	/** Which account (or desktop app) is syncing right now. */
	private current: { provider?: Provider; id?: string; hermes?: boolean; memory?: boolean } | null = null;
	private progress: SyncProgress | null = null;
	private readonly busyListeners = new Set<() => void>();
	/** The Sync button across devices: this one syncs, or asks the one that does. */
	readonly remote = new RemoteSync(this);
	/** Settings split between data.json (shared) and this computer's own file (see computers/). */
	readonly computers = new ComputerStore(() => this.app.vault.adapter, () => this.manifest?.dir);
	/** The Browser link server: runs only while an account uses the link, and only on a computer. */
	readonly browserLink = new LinkManager(
		() => ({ store: this.linkTokens(), port: this.settings.browserLinkPort, onPaired: (browser: string) => this.namePairedBrowser(browser), onLinked: (browser: string, kind: string | undefined) => this.nameByKind(browser, kind) }),
		() => Platform.isDesktopApp,
	);

	/** Paired browsers' names, kept on this computer only (browser IDs differ per computer). */
	browserNames(): Record<string, string> {
		const v: unknown = this.app.loadLocalStorage('ai-chatbridge-browser-names');
		return typeof v === 'object' && v !== null && !Array.isArray(v) ? { ...(v as Record<string, string>) } : {};
	}

	setBrowserName(browser: string, name: string): void {
		const names = this.browserNames();
		names[browser] = name.trim().slice(0, 60) || names[browser] || 'Browser';
		this.app.saveLocalStorage('ai-chatbridge-browser-names', names);
	}

	/** The name the pairing window asked for, used once by the next browser that pairs. */
	pendingBrowserName: string | null = null;

	private namePairedBrowser(browser: string): void {
		const names = this.browserNames();
		// A name typed in the pairing window is used unless it is made up or another browser's; then the browser's own kind names it.
		const others = Object.entries(names).filter(([id]) => id !== browser).map(([, n]) => n);
		if (this.pendingBrowserName && !browserNameProblem(this.pendingBrowserName, others)) this.setBrowserName(browser, this.pendingBrowserName);
		else if (!names[browser]) this.setBrowserName(browser, `Browser ${Object.keys(names).length + 1}`);
		this.pendingBrowserName = null;
	}

	/** The paired browser an account's Browser link requests go to: its own pick, else a connected one no other account picked (pickBrowser). */
	linkBrowserFor(login: LoginRef): string | undefined {
		const account = (accountsOf(this.settings, login.provider) as AnyAccount[] | undefined)?.find((a) => a.id === login.id);
		const own = (account as GeminiAccount | undefined)?.web.linkBrowser || undefined;
		if (own) return own;
		const claimed = LINK_PROVIDERS.flatMap((p) => accountsOf(this.settings, p)
			.filter((a) => a !== account)
			.map((a) => (a as GeminiAccount).web.linkBrowser)
			.filter((b): b is string => !!b));
		return pickBrowser(undefined, claimed, this.browserLink.server?.linkedBrowsers() ?? []);
	}

	/** A browser still under a made-up name ("Browser 2") is named after what it is: "Chrome", "Edge 2"… */
	private nameByKind(browser: string, kind: string | undefined): void {
		const names = this.browserNames();
		if (!kind || !isMadeUpBrowserName(names[browser])) return;
		const taken = Object.entries(names).filter(([id]) => id !== browser).map(([, n]) => n);
		this.setBrowserName(browser, kindName(kind, taken));
	}

	/** The extension's token, in Obsidian's secret storage on this computer. */
	linkTokens(): TokenStore {
		return secretTokenStore(this.app.secretStorage);
	}

	/** Starts or stops the Browser link server to match the accounts, and keeps its port. */
	async updateBrowserLink(): Promise<void> {
		const wanted = this.settings.gemini.some((a) => usesBrowserLink('gemini', a))
			|| this.settings.claude.some((a) => usesBrowserLink('claude', a))
			|| this.settings.chatgpt.some((a) => usesBrowserLink('chatgpt', a));
		await this.browserLink.update(wanted);
		const port = this.browserLink.server?.port;
		if (port && port !== this.settings.browserLinkPort) {
			this.settings.browserLinkPort = port;
			await this.saveSettings();
		}
	}
	/** data.json changed on disk during a sync: read it once the sync is done. */
	private externalPending = false;
	/** The last "Refresh index" result, shown in the settings. */
	lastReindex: (ReindexResult & { at: number }) | null = null;

	async onload() {
		this.unloaded = false;
		await this.loadSettings();
		await initErrorLog(this.app.vault.adapter, this.manifest?.dir, errorLogEnvironment(this.manifest?.version ?? '?'));
		void pruneErrors(errorLogAccounts(this.settings).map((a) => a.source));
		// Pick up an active cooldown saved by a version that had no automatic retry.
		let adopted = false;
		for (const { web } of this.settings.chatgpt) {
			if (web.resumeAfter429 === undefined && (web.cooldownUntil ?? 0) > Date.now()) {
				web.resumeAfter429 = { consecutive: 1, forceFull: false };
				adopted = true;
			}
		}
		if (adopted) await this.saveSettings();
		// Browser link: which accounts use it, and its server (started only if one does).
		setBrowserLink((login) => {
			const account = (accountsOf(this.settings, login.provider) as AnyAccount[] | undefined)?.find((a) => a.id === login.id);
			return !!account && usesBrowserLink(login.provider, account as GeminiAccount);
		}, () => this.browserLink.server, (login) => this.linkBrowserFor(login));
		void this.updateBrowserLink();
		registerLayoutIcons(this);
		registerPromptBoxView(this);
		this.statusEl = this.addStatusBarItem();
		// While a sync runs, selecting the status bar text stops it (a merge only says how to stop it).
		this.registerDomEvent(this.statusEl, 'click', () => {
			if (this.syncing) this.pressStop();
		});
		this.ribbonEl = this.addRibbonIcon('refresh-cw', this.idleSyncLabel(), () => this.pressSync());
		this.ribbonEl.addClass('ccs-ribbon');
		this.remote.onChange(() => this.busyChanged());

		this.addCommand({
			id: 'sync-or-ask',
			name: t('main.command.syncOrAsk'),
			icon: 'refresh-cw',
			callback: () => this.pressSync(),
		});

		this.addCommand({
			id: 'sync-claude-chats',
			name: t('main.command.syncClaude'),
			callback: () => void this.sync('manual'),
		});

		this.addCommand({
			id: 'sync-chatgpt-chats',
			name: t('main.command.syncChatgpt'),
			callback: () => void this.syncGpt('manual'),
		});

		this.addCommand({
			id: 'sync-lumo-chats',
			name: t('main.command.syncLumo'),
			callback: () => void this.syncLumo('manual'),
		});

		this.addCommand({
			id: 'sync-gemini-chats',
			name: t('main.command.syncGemini'),
			callback: () => void this.syncGemini('manual'),
		});

		this.addCommand({
			id: 'save-gemini-chat-by-link',
			name: t('main.command.saveGeminiChatByLink'),
			callback: () => new ChatLinkModal(this.app, this, null).open(),
		});

		this.addCommand({
			id: 'reconcile-chatgpt-chats',
			name: t('main.command.reconcileChatgpt'),
			callback: () => void this.syncGpt('manual', true),
		});

		this.addCommand({
			id: 'cancel-chatgpt-retry',
			name: t('main.command.cancelRetry'),
			checkCallback: (checking) => {
				if (this.running || !this.nextGptResume()) return false;
				if (!checking) void this.cancelGptResume();
				return true;
			},
		});

		this.addCommand({
			id: 'sync-desktop-app-chats',
			name: t('main.command.syncDesktop'),
			callback: () => void this.syncDesktop('manual'),
		});

		this.addCommand({
			id: 'sync-hermes-chats',
			name: t('main.command.syncHermes'),
			callback: () => void this.syncHermes('manual'),
		});

		this.addCommand({
			id: 'sync-ai-memory',
			name: t('main.command.syncMemory'),
			callback: () => void this.syncMemory('manual'),
		});

		this.addCommand({
			id: 'update-active-context',
			name: t('main.command.updateActiveContext'),
			callback: () => void this.upkeepHandoff(true),
		});

		this.addCommand({
			id: 'hand-over-chat',
			name: t('main.command.handOver'),
			callback: () => new HandoverModal(this.app, this.settings).open(),
		});
		// Right-click on a synced chat note (file list, tab menu): hand it over directly.
		this.registerEvent(
			this.app.workspace.on('file-menu', (menu, file) => {
				const item = chatOfNote(this.settings, file.path);
				if (!item) return;
				menu.addItem((i) =>
					i
						.setTitle(t('main.menu.handOverChat'))
						.setIcon('forward')
						.onClick(() => void copyHandover(this.app, this.settings, item)),
				);
			}),
		);

		this.addCommand({
			id: 'move-to-app-layout',
			name: t('main.command.moveToAppLayout'),
			callback: () => void this.moveToAppLayout(),
		});

		this.addCommand({
			id: 'sync-all-chats',
			name: t('main.syncAllChats'),
			// A phone or tablet cannot sync itself, so there this asks the computer.
			callback: () => (Platform.isMobile ? this.pressSync() : void this.syncAll('manual')),
		});

		this.addCommand({
			id: 'choose-computer',
			name: t('enrol.command'),
			callback: () => {
				if (this.awaitingEnrolment) this.askEnrolment();
				else new Notice(t('enrol.already', { computer: this.computers.here }));
			},
		});

		this.addCommand({
			id: 'stop-sync',
			name: t('main.command.stopSync'),
			checkCallback: (checking) => {
				if (!this.syncing || this.stopRequested) return false;
				if (!checking) this.requestStop();
				return true;
			},
		});

		this.addCommand({
			id: 'refresh-index',
			name: t('main.command.refreshIndex'),
			callback: () => void this.refreshIndexNow(),
		});

		this.addCommand({
			id: 'redraw-all-notes',
			name: t('main.command.redrawAll'),
			callback: () => void this.redrawAllNotes(),
		});

		this.addCommand({
			id: 'merge-chat-copies',
			name: t('main.command.mergeCopies'),
			callback: () => this.openMergePreview(),
		});

		this.addCommand({
			id: 'diagnose-chat-downloads',
			name: t('main.command.diagnose'),
			callback: () => void diagnoseActiveChat(this),
		});

		this.addCommand({
			id: 'test-mobile-connection',
			name: t('main.command.testMobile'),
			callback: () => void testMobileConnection(this),
		});

		this.addSettingTab(new AIChatBridgeSettingTab(this.app, this));
		this.app.workspace.onLayoutReady(() => {
			this.restartTimer();
			this.restartMemoryTimer();
			// The Active Context upkeep every hour (the daily part runs once a day); see startUpkeep.
			this.registerInterval(window.setInterval(() => void this.upkeepHandoff(false), 3_600_000));
			const watch = this.remote.start();
			for (const ref of watch.events) this.registerEvent(ref);
			this.registerInterval(watch.interval);
			this.scheduleGptResume();
			// Not yet enrolled in this vault (a copy, a backup, a new computer): nothing below writes
			// or syncs by itself until you say which computer this is (C07).
			if (this.awaitingEnrolment) this.askEnrolment();
			else this.startUpkeep();
			if (this.settings.syncOnStartup && !this.awaitingEnrolment) this.scheduleStartupSync();
			// Files another device's sync tool is bringing in right now: the automatic sync waits for
			// them (computers/arrivals.ts). Registered after load, so the start-up scan does not count.
			const arriving = (path: string): void => {
				if (!this.running && !this.handoffBusy) this.arrivals.note(path, Date.now());
			};
			this.registerEvent(this.app.vault.on('create', (file) => arriving(file.path)));
			this.registerEvent(this.app.vault.on('modify', (file) => arriving(file.path)));
			this.registerEvent(this.app.vault.on('delete', (file) => arriving(file.path)));
			this.registerEvent(this.app.vault.on('rename', (file) => arriving(file.path)));
			// Moves/renames in Obsidian update the index (registered after load, so the
			// vault's start-up scan is not mistaken for renames).
			this.registerEvent(
				this.app.vault.on('rename', (file, oldPath) => {
					if (followRename(this.settings, oldPath, file.path) > 0) this.saveSoon();
				}),
			);
		});
	}

	/**
	 * What start-up writes into the vault by itself, once this computer is enrolled: old system file
	 * names -> "_ai-chatbridge-…" once, then the Active Context upkeep; saved notes follow "Show your
	 * messages in a box" (once after 0.59.1, and after each switch); what other computers synced is
	 * checked against the vault's files, now that they are known.
	 */
	private startUpkeep(): void {
		void this.renameSystemFiles().then(() => this.upkeepHandoff(false));
		void this.applyPromptBoxToNotes();
		void this.mergeOtherComputers();
	}

	/** This device is not yet enrolled in this vault (computers/store.ts): nothing runs or writes by itself. A phone never syncs by itself, so it is never asked. */
	get awaitingEnrolment(): boolean {
		return !Platform.isMobile && this.computers.pending !== null;
	}

	private enrolModal: EnrolModal | null = null;

	/** "Which computer is this?", once at a time. */
	askEnrolment(): void {
		const pending = this.computers.pending;
		if (!pending || Platform.isMobile || this.enrolModal) return;
		this.statusEl?.setText(t('main.status.enrolFirst'));
		const modal = new EnrolModal(this.app, pending, (choice) => this.enrolHere(choice));
		const close = modal.onClose.bind(modal);
		modal.onClose = () => {
			close();
			this.enrolModal = null;
		};
		this.enrolModal = modal;
		modal.open();
	}

	/** Your answer: kept on this device for this vault, the settings read again under that computer, then everything starts as usual. */
	async enrolHere(choice: 'carryOn' | 'new'): Promise<void> {
		if (this.unloaded || !this.computers.pending) return;
		this.computers.enrol(this.deviceStorage(), choice);
		await this.loadSettings();
		await this.saveSettings();
		this.restartTimer();
		this.restartMemoryTimer();
		this.scheduleGptResume();
		this.startUpkeep();
		this.busyChanged();
		new Notice(t('enrol.done', { computer: this.computers.here }), 10_000);
	}

	/** Obsidian's storage for this vault on this device. */
	private deviceStorage(): { load(key: string): unknown; save(key: string, value: unknown): void } {
		return { load: (key) => this.app.loadLocalStorage(key) as unknown, save: (key, value) => this.app.saveLocalStorage(key, value) };
	}

	/** Files changing in the vault without this plugin writing them (computers/arrivals.ts). */
	readonly arrivals = new Arrivals();

	/**
	 * Waits while another device's files are still arriving, at most five minutes. A sync started
	 * by hand never waits. True when the sync may go on.
	 */
	private async untilVaultQuiet(): Promise<boolean> {
		const started = Date.now();
		let said = false;
		for (;;) {
			const wait = this.arrivals.waitMs(Date.now());
			if (wait <= 0 || Date.now() - started >= MAX_WAIT_MS) break;
			if (!said) {
				said = true;
				this.statusEl?.setText(t('main.status.vaultArriving'));
			}
			await new Promise<void>((resolve) => window.setTimeout(resolve, Math.min(wait + 250, 5000)));
			if (this.unloaded) return false;
		}
		if (said && !this.running) this.refreshIdleStatus();
		return !this.unloaded;
	}

	private saveTimer: number | null = null;
	/** Saves the index once after a burst of renames (e.g. moving a whole folder). */
	private saveSoon() {
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = window.setTimeout(() => {
			this.saveTimer = null;
			void this.saveSettings();
		}, 1000);
	}

	onunload() {
		void flushErrorLog();
		if (this.saveTimer !== null) {
			window.clearTimeout(this.saveTimer);
			this.saveTimer = null;
			void this.saveSettings(); // don't lose a pending index update (queued before the flag below)
		}
		// From here on this copy never saves: after a reload the new copy owns the settings, and a
		// sync still finishing here would write its older index and folders over them.
		this.unloaded = true;
		// A running sync stops before its next chat (it may still be fetching one).
		this.stopRequested = true;
		this.remote.stop();
		this.wakeIdleWaiters(); // a waiting merge gives up and says so
		this.clearGptResumeTimer();
		this.statusEl?.setText('');
		closeLoginWindows();
		void this.browserLink.stop();
		setBrowserLink(() => false, () => null); // a reloaded copy sets its own
		if (this.timer !== null) window.clearInterval(this.timer);
		if (this.memoryTimer !== null) window.clearInterval(this.memoryTimer);
	}

	private clearGptResumeTimer(): void {
		if (this.gptResumeTimer !== null) window.clearTimeout(this.gptResumeTimer);
		this.gptResumeTimer = null;
		if (this.showingGptCooldown) this.statusEl?.setText('');
		this.showingGptCooldown = false;
	}

	/** Every account whose automatic retry after a 429 is waiting, soonest first. Each cools down on its own. */
	private waitingRetries(): { target: Target; state: Cooling }[] {
		const s = this.settings;
		const all: { target: Target; state: Cooling }[] = [
			...s.chatgpt.map((account) => ({ target: { kind: 'chatgpt' as const, account }, state: account.web })),
			...s.claude.map((account) => ({ target: { kind: 'claude' as const, account }, state: account.web })),
			...s.lumo.map((account) => ({ target: { kind: 'lumo' as const, account }, state: account.web })),
			...s.gemini.map((account) => ({ target: { kind: 'gemini' as const, account }, state: account.web })),
			...s.gemini.filter((account) => account.studio.enabled).map((account) => ({ target: { kind: 'studio' as const, account }, state: account.studio })),
		];
		return all.filter((w) => w.state.resumeAfter429).sort((a, b) => (a.state.cooldownUntil ?? 0) - (b.state.cooldownUntil ?? 0));
	}

	/** The account whose automatic retry comes first (the name dates from when only ChatGPT had one). */
	private nextGptResume(): { target: Target; state: Cooling } | undefined {
		return this.waitingRetries()[0];
	}

	private gptLabel(account: ChatgptAccount): string {
		return withAccount('ChatGPT', this.settings.chatgpt, account);
	}

	private scheduleGptResume(): void {
		this.clearGptResumeTimer();
		if (this.unloaded || this.running) return;
		const next = this.nextGptResume();
		// Idle: nothing running or waiting.
		if (!next) {
			this.statusEl?.setText(this.idleStatus());
			return;
		}
		const gpt = next.state;
		const label = this.targetLabel(next.target);
		// Only ChatGPT counts its chats while it waits.
		const count = next.target.kind === 'chatgpt' ? chatCountStatus(next.target.account.web.chatProgress, label) : '';
		const delay = Math.max(0, (gpt.cooldownUntil ?? 0) - Date.now());
		if (delay > 0) {
			const seconds = Math.ceil(delay / 1000);
			const minutes = String(Math.floor(seconds / 60)).padStart(2, '0');
			const remainder = String(seconds % 60).padStart(2, '0');
			this.statusEl?.setText(t('main.status.retryIn', { what: count ? `${count} ·` : label, minutes, seconds: remainder }));
			this.showingGptCooldown = true;
		}
		this.gptResumeTimer = window.setTimeout(() => {
			this.gptResumeTimer = null;
			// A running sync will re-arm the timer when it releases the guard.
			if (this.unloaded || this.running || !gpt.resumeAfter429) return;
			// A web retry is a web fetch: only on a computer that runs everything by itself.
			if (autoRunsOf(this.settings) !== 'all') return;
			if ((gpt.cooldownUntil ?? 0) > Date.now()) {
				this.scheduleGptResume();
				return;
			}
			void this.guarded('resume', () => this.runOne(next.target, 'resume')).catch(() => {
				this.clearGptResumeTimer();
				new Notice(t('main.notice.retryFailed'));
			});
		}, Math.min(delay, 1000));
	}

	private async cancelGptResume(): Promise<void> {
		this.clearGptResumeTimer();
		for (const { state } of this.waitingRetries()) state.resumeAfter429 = null;
		await this.saveSettings();
		this.scheduleGptResume();
		new Notice(t('main.notice.retryCanceled'));
	}

	/** Idle status bar text: the next automatic sync time while it is on, and which sources it leaves out after an error. */
	private idleStatus(): string {
		if (this.awaitingEnrolment) return t('main.status.enrolFirst');
		if (this.timer === null || this.nextAutoAt === null) return '';
		const paused = [...new Set(this.paused.values())];
		const time = formatClock(this.nextAutoAt);
		return paused.length ? t('main.status.nextSyncWaiting', { time, sources: paused.join(', ') }) : t('main.status.nextSync', { time });
	}

	/** Refreshes the idle text when nothing is running or counting down. */
	private refreshIdleStatus(): void {
		if (this.unloaded || this.running || this.showingGptCooldown || this.nextGptResume()) return;
		this.statusEl?.setText(this.idleStatus());
	}

	/** Seconds after start-up before "Sync all" runs, so Obsidian and other plugins can settle first. */
	private static readonly STARTUP_DELAY_SECONDS = 10;

	/** Runs "Sync all" once, shortly after Obsidian has started. Quiet, like the automatic sync. */
	private scheduleStartupSync(): void {
		this.statusEl?.setText(t('main.status.startupIn', { seconds: AIChatBridge.STARTUP_DELAY_SECONDS }));
		const startTimer = window.setTimeout(() => {
			if (this.unloaded) return;
			this.refreshIdleStatus();
			void this.syncAll('auto');
		}, AIChatBridge.STARTUP_DELAY_SECONDS * 1000);
		this.register(() => window.clearTimeout(startTimer));
	}

	restartTimer() {
		if (this.timer !== null) window.clearInterval(this.timer);
		this.timer = null;
		this.nextAutoAt = null;
		const m = this.settings.intervalMinutes;
		// "Off" on this computer: no timer, so the status bar shows no next sync either.
		if (m >= MIN_INTERVAL_MINUTES && autoRunsOf(this.settings) !== 'off') {
			const every = m * 60_000;
			this.nextAutoAt = Date.now() + every;
			this.timer = window.setInterval(() => {
				this.nextAutoAt = Date.now() + every;
				this.refreshIdleStatus(); // shows the new time even if this run is skipped
				void this.syncAll('auto');
			}, every);
			this.registerInterval(this.timer);
		}
		this.refreshIdleStatus();
	}

	/** The AI memory sync on its own interval (0 = off). Quiet, and skipped while another sync runs. */
	restartMemoryTimer() {
		if (this.memoryTimer !== null) window.clearInterval(this.memoryTimer);
		this.memoryTimer = null;
		const m = this.settings.memory.intervalMinutes;
		if (m < MIN_INTERVAL_MINUTES) return;
		this.memoryTimer = window.setInterval(() => void this.syncMemory('auto'), m * 60_000);
		this.registerInterval(this.memoryTimer);
	}

	/** Can this account's website be synced right now? */
	async canSyncWeb(provider: Provider, account: AnyAccount): Promise<boolean> {
		// A Browser link account always runs: a closed browser is reported as a skip.
		if (usesBrowserLink(provider, account as GeminiAccount)) return true;
		if (await isLoggedIn(loginRef(provider, account))) return true;
		return hasPastedSession(provider, account);
	}

	/**
	 * The accounts a provider-wide sync should run. With several accounts, ones you are not
	 * logged in to are left out; a single account always runs, so its "not logged in" is shown.
	 */
	private async webAccounts<T extends AnyAccount>(provider: Provider, list: T[]): Promise<T[]> {
		if (list.length === 1) return list;
		const out: T[] = [];
		for (const account of list) if (await this.canSyncWeb(provider, account)) out.push(account);
		return out;
	}

	private notLoggedIn(provider: Provider, trigger: SyncTrigger): void {
		if (trigger === 'manual') new Notice(t('main.notice.noneLoggedIn', { site: SITE_LABEL[provider] }));
	}

	/**
	 * Everything from Claude: every claude.ai account, then Claude Code on this computer for every
	 * account that has it turned on. One part stopping does not hold back the others.
	 */
	async sync(trigger: 'manual' | 'auto') {
		await this.guarded(trigger, async () => {
			const accounts = await this.webAccounts('claude', this.settings.claude);
			const desktop = this.settings.claude.some((a) => a.desktop.enabled);
			if (!accounts.length && !desktop) this.notLoggedIn('claude', trigger);
			for (const account of accounts) await this.runPart({ kind: 'claude', account }, trigger);
			if (desktop) await this.runPart({ kind: 'desktop', only: { provider: 'claude' }, label: 'Claude Code' }, trigger);
		});
	}

	/** Everything from ChatGPT: every ChatGPT account, then Codex on this computer for every account that has it turned on. */
	async syncGpt(trigger: 'manual' | 'auto', forceFull = false) {
		await this.guarded(trigger, async () => {
			const accounts = await this.webAccounts('chatgpt', this.settings.chatgpt);
			const desktop = this.settings.chatgpt.some((a) => a.desktop.enabled);
			if (!accounts.length && !desktop) this.notLoggedIn('chatgpt', trigger);
			for (const account of accounts) await this.runPart({ kind: 'chatgpt', account, forceFull }, trigger);
			if (desktop) await this.runPart({ kind: 'desktop', only: { provider: 'chatgpt' }, label: 'Codex' }, trigger);
		});
	}

	/** Every Lumo account. */
	async syncLumo(trigger: 'manual' | 'auto') {
		await this.guarded(trigger, async () => {
			const accounts = await this.webAccounts('lumo', this.settings.lumo);
			if (!accounts.length) this.notLoggedIn('lumo', trigger);
			for (const account of accounts) await this.runOne({ kind: 'lumo', account }, trigger);
		});
	}

	/** Every Google account: its Gemini chats, then its AI Studio prompts. */
	async syncGemini(trigger: 'manual' | 'auto') {
		await this.guarded(trigger, async () => {
			const accounts = await this.webAccounts('gemini', this.settings.gemini);
			if (!accounts.length) this.notLoggedIn('gemini', trigger);
			for (const account of accounts) await this.runGoogle(account, trigger);
		});
	}

	/** Gemini, then AI Studio if it is on. Returns false if either stopped. */
	private async runGoogle(account: GeminiAccount, trigger: SyncTrigger): Promise<boolean> {
		const chats = await this.runOne({ kind: 'gemini', account }, trigger);
		if (!account.studio.enabled) return chats;
		return (await this.runOne({ kind: 'studio', account }, trigger)) && chats;
	}

	/** Desktop apps only (Claude Code / Cowork, Codex). */
	async syncDesktop(trigger: 'manual' | 'auto') {
		await this.guarded(trigger, async () => {
			if (!anyDesktopEnabled(this)) {
				if (trigger === 'manual') new Notice(t('main.notice.desktopOff'));
				return;
			}
			await this.runOne({ kind: 'desktop' }, trigger);
		});
	}

	/** Hermes Agent profiles only: every profile turned on, or just one (its Sync button). */
	async syncHermes(trigger: 'manual' | 'auto', profileId?: string) {
		await this.guarded(trigger, async () => {
			if (!anyHermesEnabled(this)) {
				if (trigger === 'manual') new Notice(t('main.notice.hermesOff'));
				return;
			}
			const profile = profileId ? this.settings.hermes.profiles.find((p) => p.id === profileId) : undefined;
			await this.runOne({ kind: 'hermes', profileId, label: profile ? `Hermes ${profile.label}` : undefined }, trigger);
		});
	}

	/** AI memory snapshots: every source turned on in the Memory tab. Not part of "Sync all". */
	async syncMemory(trigger: 'manual' | 'auto') {
		// AI memory asks the websites too: by itself only where everything may run.
		if (trigger !== 'manual' && autoRunsOf(this.settings) !== 'all') return;
		await this.guarded(trigger, async () => {
			if (!anyMemoryEnabled(this)) {
				if (trigger === 'manual') new Notice(t('main.notice.memoryOff'));
				return;
			}
			await this.runOne({ kind: 'memory' }, trigger);
		});
	}

	isSyncingMemory(): boolean {
		return this.syncing && this.current?.memory === true;
	}

	/** The Hermes profile (by ID) or all of Hermes is syncing right now. */
	isSyncingHermes(profileId?: string): boolean {
		return this.syncing && this.current?.hermes === true && (!profileId || this.current.id === profileId || this.current.id === undefined);
	}

	/** One surface of one account (the Sync buttons in the settings). */
	async syncAccount(provider: Provider, account: AnyAccount, surface: Surface) {
		await this.guarded('manual', () => this.runSurface(provider, account, surface));
	}

	private archiveTarget(provider: ArchiveTarget['kind'], id: string): ArchiveTarget | undefined {
		if (provider === 'chatgpt') {
			const account = this.settings.chatgpt.find((a) => a.id === id);
			return account && { kind: provider, account };
		}
		const account = this.settings.claude.find((a) => a.id === id);
		return account && { kind: provider, account };
	}

	async syncArchivedNow(provider: ArchiveTarget['kind'], id: string): Promise<void> {
		await this.changeArchiveNow(provider, id, false);
	}

	async restoreArchivedNow(provider: ArchiveTarget['kind'], id: string): Promise<void> {
		await this.changeArchiveNow(provider, id, true);
	}

	/** Both settings actions operate on vault files under the same guard as a web sync. */
	private async changeArchiveNow(provider: ArchiveTarget['kind'], id: string, restoring: boolean): Promise<void> {
		if (this.unloaded || Platform.isMobile) return;
		if (this.running) new Notice(t('main.archive.waitForCurrent'));
		while (this.running && !this.unloaded) await new Promise<void>((resolve) => this.idleWaiters.push(resolve));
		await this.guarded('manual', async () => {
			const target = this.archiveTarget(provider, id);
			const web = target?.account.web;
			if (!target || !web || (restoring ? web.separateArchived !== false : !web.includeArchived || !web.separateArchived)) return;
			const label = this.targetLabel(target);
			const progress = new SyncProgress(label, this.statusEl, true, undefined, () => this.requestStop());
			this.current = { provider, id };
			this.progress = progress;
			this.busyChanged();
			let unresolved = 0;
			try {
				const update: typeof progress.update = (...args) => {
					if (this.stopRequested) throw new StopError(STOPPED_BY_YOU);
					progress.update(...args);
				};
				if (restoring) await this.restoreArchive(target, update);
				else {
					const result = await separateSavedChats(this, target, update);
					unresolved = result.unresolved;
					const summary = archiveSummary(result.report);
					new Notice(unresolved ? t('main.archive.summaryUnresolved', { label, summary, unresolved }) : t('main.archive.summary', { label, summary }), 8000);
				}
			} catch (error) {
				if (!(error instanceof StopError) || !this.stopRequested) throw error;
				new Notice(t('main.archive.stopped', { label }));
				return;
			} finally {
				progress.finish();
				this.progress = null;
			}
			if (!unresolved || this.stopRequested || !web.includeArchived || !web.separateArchived) return;
			if (target.kind === 'chatgpt') {
				const gpt = target.account.web;
				const deadline = gpt.cooldownUntil ?? 0;
				if (deadline > Date.now()) {
					gpt.resumeAfter429 = { consecutive: gpt.resumeAfter429?.consecutive ?? 1, forceFull: true };
					await this.saveSettings();
					new Notice(t('main.archive.withRetry', { time: formatClock(deadline) }));
					return;
				}
			}
			await this.runOne({ ...target, forceFull: true }, 'manual');
		});
	}

	private async restoreArchive(target: ArchiveTarget, progress: SyncProgress['update']): Promise<void> {
		const { report, retained } = await restoreSavedChats(this, target, progress);
		const vars = { label: this.targetLabel(target), returned: report.moved, skipped: report.skipped.length, failed: report.failed.length };
		new Notice(retained.length ? t('main.archive.restoredKept', { ...vars, kept: retained.length }) : t('main.archive.restored', vars), 10_000);
	}

	/** Everything of one account in one run (the Overview's Sync): website, desktop app, AI Studio. Stop ends it all. */
	async syncWholeAccount(provider: Provider, account: AnyAccount) {
		await this.guarded('manual', async () => {
			const web = await this.canSyncWeb(provider, account);
			const desktop = 'desktop' in account && account.desktop.enabled;
			if (!web && !desktop) {
				new Notice(t('main.notice.accountOff', { account: account.label }));
				return;
			}
			if (web) await this.runSurface(provider, account, 'web');
			if (desktop) await this.runSurface(provider, account, 'desktop');
			if (web && 'studio' in account && account.studio.enabled) await this.runSurface(provider, account, 'studio');
		});
	}

	private async runSurface(provider: Provider, account: AnyAccount, surface: Surface): Promise<void> {
		if (surface === 'desktop') {
			const label = withAccount(provider === 'claude' ? t('main.target.claudeDesktop') : 'Codex', accountsOf(this.settings, provider), account);
			await this.runOne({ kind: 'desktop', only: { provider, id: account.id }, label }, 'manual');
		} else if (surface === 'studio') await this.runOne({ kind: 'studio', account: account as GeminiAccount }, 'manual');
		else if (provider === 'gemini') await this.runOne({ kind: 'gemini', account: account as GeminiAccount }, 'manual');
		else if (provider === 'claude') await this.runOne({ kind: 'claude', account: account as ClaudeAccount }, 'manual');
		else if (provider === 'lumo') await this.runOne({ kind: 'lumo', account: account as LumoAccount }, 'manual');
		else await this.runOne({ kind: 'chatgpt', account: account as ChatgptAccount }, 'manual');
	}

	/**
	 * Moves the synced folders into the layout (Claude/Chat, Claude/Code-Local/<computer> …),
	 * then the raw files after them, so the raw files folder keeps mirroring the transcripts.
	 */
	async moveToAppLayout(): Promise<void> {
		await this.guarded('manual', async () => {
			if (!layoutMoves(this.settings, folderExists(this.app)).length) {
				new Notice(t('main.layout.alreadyDone'));
				return;
			}
			const notice = new Notice(t('main.layout.moving'), 0);
			try {
				const r = await moveToAppLayout(this.app, this.settings, () => this.saveSettings());
				notice.setMessage(t('main.layout.movingRaw'));
				const raw = await moveRawFiles(this.app, this.settings, allRawMoves(this.app, this.settings), () => this.saveSettings());
				// Their old folders in the raw files folder, now empty.
				const root = masterRaw(this.settings);
				if (root !== undefined) {
					for (const from of r.from) {
						await pruneEmpty(this.app, mirrorRaw(from, root));
						await pruneEmpty(this.app, mirrorRaw(from.split('/').slice(0, -1).join('/'), root));
					}
				}
				const lines = [raw.moved ? t('main.layout.movedWithRaw', { moved: r.moved, raw: raw.moved }) : t('main.layout.moved', { moved: r.moved })];
				if (r.conflicts.length) lines.push(t('main.layout.conflicts', { count: r.conflicts.length, files: r.conflicts.slice(0, 5).join(', ') }));
				new Notice(lines.join(' '), 15_000);
			} finally {
				notice.hide();
			}
		});
	}

	async moveChatFolder(target: ChatFolderTarget, from: string, to: string): Promise<ChatFolderMoveResult | undefined> {
		if (this.busy) throw new StopError('Another operation is running. Try again when it has finished.');
		let result: ChatFolderMoveResult | undefined;
		await this.guarded('manual', async () => {
			const storage = chatFolderStorage(this.settings, target);
			if (!storage || storage.folder !== from) throw new StopError('The chat folder changed. Open the settings again and retry.');
			result = await moveChatFolder(this.app, this.settings, storage, to, () => this.saveSettings(), () => this.stopRequested);
		}, { folderMove: true });
		return result;
	}

	/** Shows what "Merge chat copies into one note" would do. Reads only. */
	openMergePreview(): void {
		if (this.mergeWaiting || this.merging) {
			new Notice(this.merging ? t('main.merge.runningPreview') : MERGE_WAITING_TEXT);
			return;
		}
		if (this.running) {
			new Notice(this.fetchingList ? t('main.busy.listLoading') : t('main.merge.syncRunning'));
			return;
		}
		new MergeModal(this.app, this).open();
	}

	/**
	 * Merges each chat's "(updated …)" notes (and the other copies chosen in the preview) into one
	 * note, and writes a report note saying what was done and which links could not be fixed.
	 */
	async mergeCopies(groups: readonly PreviewGroup[], skipped: MergePreview['skipped']): Promise<MergeResult | null> {
		if (this.mergeWaiting || this.merging) {
			new Notice(this.merging ? t('main.merge.alreadyRunning') : MERGE_WAITING_TEXT);
			return null;
		}
		let result: MergeResult | null = null;
		let wait: Notice | null = null;
		const hideWait = () => {
			wait?.hide();
			wait = null;
		};
		this.mergeWaiting = true;
		this.busyChanged();
		try {
			const ran = await startMergeWhenIdle({
				running: () => this.running,
				unloaded: () => this.unloaded,
				idle: () => new Promise<void>((resolve) => this.idleWaiters.push(resolve)),
				waiting: () => {
					wait = new Notice(MERGE_WAITING_TEXT, 0);
				},
				start: async () => {
					let ran = false;
					await this.guarded('manual', async () => {
						ran = true;
						hideWait();
						this.mergeWaiting = false;
						this.merging = true;
						this.busyChanged();
						try {
							result = await this.runMergeNow(groups, skipped);
						} finally {
							this.merging = false;
						}
					}, { merge: true });
					return ran;
				},
			});
			if (!ran) new Notice(t('main.prefixed', { message: MERGE_NOT_STARTED_TEXT }), 15_000);
		} finally {
			hideWait();
			const held = this.mergeWaiting;
			this.mergeWaiting = false;
			this.merging = false;
			this.busyChanged();
			// A retry held back while the merge waited may go now.
			if (held && !this.running) this.scheduleGptResume();
		}
		return result;
	}

	/** The merge itself, inside the sync guard: progress notice, report note and log line, also when stopped. */
	private async runMergeNow(groups: readonly PreviewGroup[], skipped: MergePreview['skipped']): Promise<MergeResult> {
		const notice = new Notice(t('main.merge.merging'), 0);
		let at = 0;
		try {
			let r: MergeResult;
			try {
				r = await runMerge(this.app, this.settings, groups, () => this.saveSettings(), (done, total, name) => {
					at = done;
					notice.setMessage(t('main.merge.progress', { current: done + 1, total, name }));
					this.statusEl?.setText(t('main.merge.status', { current: done + 1, total }));
				}, () => this.stopRequested);
			} catch (e) {
				// Something outside a single chat went wrong: still say how far it got.
				const message = e instanceof Error ? e.message : String(e);
				console.error('AI ChatBridge: the merge ended with an error', message);
				r = { merged: 0, notesTrashed: 0, versionsKept: 0, linksFixed: 0, filesMoved: 0, linksLeft: [], left: [], failed: [`The merge ended with an error: ${message}`], stopped: `at chat ${at + 1} of ${groups.length} by an error` };
			}
			await this.saveSettings();
			const problems = r.linksLeft.length + r.failed.length;
			r.report = await writeMergeReport(this.app, this.settings, 'merge report', mergeReportText(groups, skipped, r), mergeLogLine(r));
			const head = r.stopped ? t('main.merge.headStopped', { stopped: r.stopped, merged: r.merged }) : t('main.merge.head', { merged: r.merged });
			const vars = { head, trashed: r.notesTrashed, fixed: r.linksFixed, report: r.report };
			new Notice(problems ? t('main.merge.resultProblems', { ...vars, problems }) : t('main.merge.result', vars), 20_000);
			return r;
		} finally {
			notice.hide();
		}
	}

	/** Finds chats moved outside Obsidian and points the sync history at them. */
	async refreshIndexNow(): Promise<ReindexResult | null> {
		if (this.running) {
			new Notice(this.fetchingList ? t('main.busy.listLoading') : t('main.reindex.syncRunning'));
			return null;
		}
		const r = refreshIndex(this.app, this.settings);
		if (r.relinked) await this.saveSettings();
		this.lastReindex = { ...r, at: Date.now() };
		new Notice(reindexText(r), 10_000);
		return r;
	}

	/**
	 * "Redraw all notes" (Pascal's idea in issue #119): remembers when it was asked for, so each
	 * provider's next sync draws every saved note again from its raw file (restore.ts), then
	 * starts a sync (or asks the computer, on a device that does not sync itself).
	 */
	async redrawAllNotes(): Promise<void> {
		this.settings.redrawAll = new Date().toISOString();
		await this.saveSettings();
		new Notice(t('main.notice.redrawAsked'), 10_000);
		if (this.remote.role === 'requester') void this.remote.ask();
		else if (!this.running) void this.syncAll('manual');
	}

	/** What the Sync button says while nothing runs. */
	private idleSyncLabel(): string {
		return this.remote.role === 'requester' ? t('main.askComputer') : t('main.syncAllChats');
	}

	/** The Sync button (ribbon, command): a Writer syncs or stops its sync, a Requester asks. */
	pressSync(): void {
		if (this.remote.role === 'requester') void this.remote.ask();
		else if (this.syncing) this.pressStop();
		else void this.syncAll('manual');
	}

	/**
	 * "Sync all" because another device asked. Exactly what the automatic sync does: quiet,
	 * ChatGPT cooldowns left alone, and a source that stopped with an error stays paused until
	 * someone syncs it by hand here (the asking device is told which ones wait).
	 */
	async syncAllRequested(): Promise<void> {
		await this.syncAll('auto');
	}

	/** The sources the automatic sync skips until they are synced by hand, by label. */
	pausedSources(): string[] {
		return [...new Set(this.paused.values())];
	}

	/** Every account you are logged in to, one after the other, then the desktop apps. */
	async syncAll(trigger: 'manual' | 'auto') {
		// Nothing runs by itself on a computer set to "off" (General > Computers); by hand it runs in full.
		if (trigger !== 'manual' && autoRunsOf(this.settings) === 'off') return;
		await this.guarded(trigger, async () => {
			const start = Date.now();
			try {
				await this.syncAllParts(trigger);
			} finally {
				// Only a run that got as far as syncing something is remembered as "Sync all".
				if (Object.values(this.settings.lastRuns).some((r) => r.at >= start)) {
					this.settings.lastAll = { start, at: Date.now(), trigger, stopped: this.stopRequested };
					await this.saveSettings();
				}
			}
		});
	}

	private async syncAllParts(trigger: 'manual' | 'auto') {
		// "Local sessions only" on this computer: a run that starts by itself asks no website at all.
		const web = trigger === 'manual' || autoRunsOf(this.settings) === 'all';
		const claude: ClaudeAccount[] = [];
		for (const a of web ? this.settings.claude : []) if (await this.canSyncWeb('claude', a)) claude.push(a);
		const gpt: ChatgptAccount[] = [];
		for (const a of web ? this.settings.chatgpt : []) if (await this.canSyncWeb('chatgpt', a)) gpt.push(a);
		const lumo: LumoAccount[] = [];
		for (const a of web ? this.settings.lumo : []) if (await this.canSyncWeb('lumo', a)) lumo.push(a);
		const gemini: GeminiAccount[] = [];
		for (const a of web ? this.settings.gemini : []) if (await this.canSyncWeb('gemini', a)) gemini.push(a);
		const desktop = anyDesktopEnabled(this);
		const hermes = anyHermesEnabled(this);
		if (!claude.length && !gpt.length && !lumo.length && !gemini.length && !desktop && !hermes) {
			if (trigger === 'manual') new Notice(t('main.notice.syncAllNotLoggedIn'));
			return;
		}
		// One source that fails (an expired login, say) must not keep the others from syncing:
		// each runs on its own. Only your Stop ends the run, and runOne skips the rest after it.
		// An account paused after a 429 only waits (its own retry comes); the others still run.
		const held = (c: Cooling): boolean => trigger !== 'manual' && (!!c.resumeAfter429 || coolingUntil(c) > 0);
		for (const account of claude) if (!held(account.web)) await this.runPart({ kind: 'claude', account }, trigger);
		for (const account of gpt) if (!held(account.web)) await this.runPart({ kind: 'chatgpt', account }, trigger);
		for (const account of lumo) if (!held(account.web)) await this.runPart({ kind: 'lumo', account }, trigger);
		for (const account of gemini) {
			if (!held(account.web)) await this.runPart({ kind: 'gemini', account }, trigger);
			if (account.studio.enabled && !held(account.studio)) await this.runPart({ kind: 'studio', account }, trigger);
		}
		if (desktop) await this.runPart({ kind: 'desktop' }, trigger);
		if (hermes) await this.runPart({ kind: 'hermes' }, trigger);
		// The accounts this run left out (not logged in, browser closed, paused after an error):
		// their covered earlier versions need only the vault. Chats already looked at above are
		// not read again (trim-versions.ts `versionsChecked`).
		if (!this.stopRequested) await this.trimChats(everyChat(this.settings), 'Accounts not synced this time');
	}

	/** One part of Sync all: an error is shown and recorded, then the next part runs. */
	private async runPart(target: Target, trigger: SyncTrigger): Promise<void> {
		try {
			await this.runOne(target, trigger);
		} catch (e) {
			const message = e instanceof Error ? e.message : String(e);
			console.error(`AI ChatBridge: ${this.targetLabel(target)} failed`, message);
			new Notice(t('main.notice.partFailed', { label: this.targetLabel(target), message }), 15_000);
		}
	}

	/** One sync at a time. (A source that stopped with an error is skipped by runOne, not here.) */
	private async guarded(trigger: SyncTrigger, fn: () => Promise<unknown>, opts: { merge?: boolean; folderMove?: boolean } = {}) {
		if (this.unloaded) return;
		// A phone or tablet cannot sync by itself yet: it has no login windows and must not write
		// beside the computer that does. There the sync button asks the computer (remote/).
		if (Platform.isMobile) {
			if (trigger === 'manual') new Notice(t('main.notice.mobileCannotSync'), 10_000);
			return;
		}
		// Not enrolled in this vault yet (C07): nothing syncs, not even by hand, until you say which
		// computer this is; by hand the question comes up.
		if (this.awaitingEnrolment) {
			if (trigger === 'manual') this.askEnrolment();
			return;
		}
		// A merge waiting for the running sync goes next; only a sync started by hand may go first.
		if (!opts.merge && !mayStartWhileMergeWaits(trigger, this.mergeWaiting)) return;
		if (this.running) {
			if (trigger === 'manual' && !opts.merge) new Notice(this.fetchingList ? t('main.busy.listLoading') : t('main.busy.syncRunning'));
			return;
		}
		// Files still arriving from another device (its notes, its history): an automatic sync, a
		// retry and another device's request wait until the vault is quiet; by hand it goes at once.
		if (trigger !== 'manual' && !opts.merge && !opts.folderMove) {
			if (!(await this.untilVaultQuiet())) return;
			if (this.running) return; // something started while we waited
		}
		// Notes another plugin holds encrypted right now (Protected Note, issue #162): nothing is
		// written into them. Said for a run by hand, and once for the automatic ones.
		if (opts.folderMove) {
			if ((await encryptedNote(this.app, this.settings)) !== null) throw new StopError(t('main.notice.notesEncrypted'));
		} else if (await this.notesEncrypted(trigger === 'manual' || !!opts.merge)) return;
		if (this.running) return; // something started while we looked
		// Another computer syncing this vault right now would write the same notes. You may still
		// go ahead by hand; the automatic sync, a retry and another device's request just wait.
		const other = await this.computers.busyElsewhere();
		if (other) {
			if (opts.folderMove) throw new StopError('Another computer is syncing. Wait for that sync before moving the folder.');
			if (trigger !== 'manual') return;
			if (!(await this.syncAnyway(other))) return;
		}
		if (this.running || this.unloaded) return; // something started while we looked
		if (!opts.merge && !mayStartWhileMergeWaits(trigger, this.mergeWaiting)) return;
		this.clearGptResumeTimer();
		this.running = true;
		this.stopRequested = false;
		this.busyChanged();
		const started = Date.now();
		let alive: number | null = null;
		try {
			// What the other computers synced since we last looked, so it is not fetched again.
			await this.mergeOtherComputers();
			await this.computers.markRunning(started);
			alive = window.setInterval(() => void this.computers.markRunning(started), ALIVE_EVERY_MS);
			await fn();
		} finally {
			if (alive !== null) window.clearInterval(alive);
			await this.computers.markIdle();
			this.running = false;
			this.stopRequested = false;
			this.current = null;
			this.busyChanged();
			this.scheduleGptResume();
			if (this.externalPending) void this.onExternalSettingsChange();
			this.wakeIdleWaiters();
			if (!this.fetchingList) void this.upkeepHandoff(false);
		}
	}

	private encryptedSaid = false;
	/**
	 * True while the vault's notes are encrypted by another plugin (encrypted-notes.ts): no sync,
	 * merge, folder move or Active Context upkeep runs then. `say`: with a notice every time (a
	 * run by hand); otherwise the notice comes once, until the notes read as usual again.
	 */
	private async notesEncrypted(say: boolean): Promise<boolean> {
		if ((await encryptedNote(this.app, this.settings)) === null) {
			this.encryptedSaid = false;
			return false;
		}
		if (say || !this.encryptedSaid) new Notice(t('main.notice.notesEncrypted'), 15_000);
		this.encryptedSaid = true;
		return true;
	}

	/** Once per vault, on a device that syncs (two devices renaming at once would clash). */
	private async renameSystemFiles(): Promise<void> {
		if (this.unloaded || Platform.isMobile) return;
		try {
			if (await renameOldSystemFiles(this.app, this.settings)) await this.saveSettings();
		} catch (e) {
			console.error('AI ChatBridge: renaming system files failed', e);
		}
	}

	private handoffBusy = false;

	/**
	 * Active Context upkeep (General tab): Live sessions after every sync; the archive pass and
	 * stale "Now" lines once a day. `byHand` runs everything now and reports the result.
	 */
	async upkeepHandoff(byHand: boolean): Promise<void> {
		const h = this.settings.handoff;
		if (this.unloaded || Platform.isMobile || this.handoffBusy) return;
		if (!byHand && this.awaitingEnrolment) return; // not enrolled here yet (C07)
		if (!h.enabled) {
			if (byHand) new Notice(t('main.handoff.off'));
			return;
		}
		// Several computers on this vault: the timed upkeep is left to the one that synced last, so
		// the note is not rewritten by two computers at once. By hand it always runs here.
		if (!byHand && this.computers.shared && !syncedLastHere(this.settings.lastRuns)) return;
		if (await this.notesEncrypted(byHand)) return;
		this.handoffBusy = true;
		try {
			const today = localDate(new Date().toISOString());
			let daily = null;
			if (byHand || h.lastDaily !== today) {
				daily = await dailyUpkeep(this.app, h, today, byHand);
				if (daily.found) await this.saveSettings();
			}
			const found = await updateLive(this.app, this.settings, Date.now());
			if (!found) {
				if (byHand) new Notice(t('main.handoff.isFolder', { note: handoffNote(h) }));
				return;
			}
			if (byHand) {
				const parts = [daily?.created ? t('main.handoff.made', { folder: h.folder }) : t('main.handoff.updated')];
				if (daily?.moved) parts.push(t('main.handoff.moved', { count: daily.moved }));
				if (daily?.flagged) parts.push(t('main.handoff.flagged', { count: daily.flagged }));
				new Notice(t('main.handoff.done', { parts: parts.join(', ') }));
			}
		} catch (e) {
			console.error('AI ChatBridge: Active Context upkeep failed', e);
			if (byHand) new Notice(t('main.handoff.failed', { error: e instanceof Error ? e.message : String(e) }));
		} finally {
			this.handoffBusy = false;
		}
	}

	/** The running sync has ended: a waiting merge may start. */
	private wakeIdleWaiters(): void {
		const waiters = this.idleWaiters;
		this.idleWaiters = [];
		for (const fn of waiters) fn();
	}

	/** Asks whether to sync while another computer is syncing. */
	private syncAnyway(other: BusyMarker): Promise<boolean> {
		return new Promise((resolve) => {
			let yes = false;
			const modal = new ConfirmModal(this.app, t('main.syncAnyway.title'),
				t('main.syncAnyway.body', { busy: busyText(other, formatClock) }),
				t('main.syncAnyway.button'), () => {
					yes = true;
				});
			const close = modal.onClose.bind(modal);
			modal.onClose = () => {
				close();
				resolve(yes);
			};
			modal.open();
		});
	}

	/** Brings in what the other computers synced (see computers/merge.ts). */
	async mergeOtherComputers(): Promise<number> {
		try {
			const n = await this.computers.mergeOthers(this.settings, (path) => findFile(this.app, path) !== null);
			// Several computers on this vault: each keeps its own log note (log.ts).
			setLogComputer(this.computers.shared ? this.computers.here : undefined);
			if (this.joining) await this.settleJoining();
			if (n) await this.saveSettings();
			return n;
		} catch (e) {
			console.error('AI ChatBridge: could not read the other computers\' history', e instanceof Error ? e.message : e);
			return 0;
		}
	}

	/** Set at load when this computer has no file of its own yet; settled at the first look at the others. */
	private joining = false;

	/**
	 * A computer joining a vault that another computer already syncs fetches no web chats by itself
	 * until you choose so (General > Computers): one computer fetches them, each captures its own
	 * sessions (plan B, 2026-12-19). Saved at once, so the choice is in this computer's own file.
	 * Alone in its vault (a new vault, or the first computer) nothing changes.
	 */
	private async settleJoining(): Promise<void> {
		this.joining = false;
		if (!this.computers.shared || this.settings.autoRunsHere !== undefined || Platform.isMobile) return;
		this.settings.autoRunsHere = 'local';
		await this.saveSettings();
		new Notice(t('main.notice.autoRunsLocal', { computer: this.computers.here }), 20_000);
	}

	/** data.json was changed by another computer (through the vault's sync): take its settings, keep our history. */
	async onExternalSettingsChange(): Promise<void> {
		if (this.unloaded) return;
		if (this.running) {
			this.externalPending = true;
			return;
		}
		this.externalPending = false;
		const loaded = (await this.loadData()) as unknown;
		if (!this.computers.isNewShared(loaded)) return;
		const { local } = splitSettings(this.settings, this.computers.here);
		this.settings = normalizeSettings(joinSaved(loaded, local)).settings;
		this.computers.noteShared(loaded);
		this.restartTimer();
		this.restartMemoryTimer();
		this.busyChanged();
	}

	/** A sync (not a project-list fetch) is running, so it can be stopped. */
	get syncing(): boolean {
		return this.running && !this.fetchingList;
	}

	get stopping(): boolean {
		return this.stopRequested;
	}

	/** This account (or this account's desktop app, also as part of its provider's button) is the one syncing right now. */
	isSyncing(provider: Provider, id: string): boolean {
		return this.syncing && this.current?.provider === provider && (this.current.id === id || this.current.id === undefined);
	}

	/** Ends the running sync after its current chat. Everything saved so far stays saved. */
	requestStop(): void {
		if (!this.syncing || this.stopRequested) return;
		this.stopRequested = true;
		this.progress?.stopping();
		this.statusEl?.setText(t('main.status.stopping'));
		if (!this.progress) new Notice(t('main.notice.stopping'));
		this.busyChanged();
	}

	/**
	 * The Sync button, the status bar and **Stop all**: stop a sync, but not a running merge, which
	 * a press meant as "sync" would cut off part-way. The Stop command still stops a merge.
	 */
	pressStop(): void {
		if (this.merging) {
			new Notice(MERGE_NOT_STOPPED_TEXT, 15_000);
			return;
		}
		this.requestStop();
	}

	/** Calls `fn` whenever a sync starts, stops or is asked to stop. Returns the way to stop listening. */
	onBusyChange(fn: () => void): () => void {
		this.busyListeners.add(fn);
		return () => this.busyListeners.delete(fn);
	}

	private busyChanged(): void {
		const running = this.syncing;
		if (this.ribbonEl) {
			setIcon(this.ribbonEl, running ? 'square' : 'refresh-cw');
			this.ribbonEl.setAttr('aria-label', running ? (this.stopRequested ? t('main.ribbon.stopping') : this.merging ? t('main.ribbon.merging') : t('main.ribbon.stop')) : this.idleSyncLabel());
			this.ribbonEl.toggleClass('is-syncing', running);
		}
		const stoppable = running && !this.stopRequested;
		this.statusEl?.toggleClass('ccs-status-stoppable', stoppable);
		if (stoppable) this.statusEl?.setAttr('aria-label', this.merging ? t('main.status.mergingLabel') : t('main.status.selectToStop'));
		else this.statusEl?.removeAttribute('aria-label');
		for (const fn of [...this.busyListeners]) {
			try {
				fn();
			} catch {
				this.busyListeners.delete(fn);
			}
		}
	}

	/**
	 * Brings the saved notes in line with "Show your messages in a box": boxes or unboxes your messages
	 * in every saved note, once per change of the setting. Waits for a running sync; never overlaps one.
	 */
	async applyPromptBoxToNotes(): Promise<void> {
		// One pass at a time; a switch during a pass is picked up when it ends (the loop looks again).
		if (this.promptBoxPass) return;
		this.promptBoxPass = true;
		try {
			while (!this.unloaded && this.settings.promptBoxNotes !== this.settings.promptBox && (this.settings.promptBox || this.settings.promptBoxNotes !== undefined)) {
				while (this.running && !this.unloaded) await new Promise<void>((resolve) => this.idleWaiters.push(resolve));
				if (this.unloaded || this.running) continue;
				const on = this.settings.promptBox;
				let r;
				try {
					r = await this.exclusive(() => retrofitPromptBoxes(this.app, this.settings, on, () => this.unloaded, () => this.saveSettings()));
				} catch (e) {
					// Tried again at the next start or switch; notes done so far are fine either way.
					console.error('AI ChatBridge: could not bring the saved notes in line with "Show your messages in a box"', e instanceof Error ? e.message : e);
					return;
				}
				if (this.unloaded) return;
				this.settings.promptBoxNotes = on;
				await this.saveSettings();
				if (r.changed) new Notice(t(on ? 'main.promptBox.boxed' : 'main.promptBox.unboxed', { n: r.changed }), 8000);
			}
		} finally {
			this.promptBoxPass = false;
		}
	}

	/** A sync or a project-list fetch is under way. */
	get busy(): boolean {
		return this.running || this.mergeWaiting;
	}

	/** Runs work that must not overlap a sync, such as fetching the project list. */
	async exclusive<T>(fn: () => Promise<T>): Promise<T> {
		if (this.running) throw new StopError('A sync is running. Try again when it has finished.');
		this.clearGptResumeTimer();
		this.running = true;
		this.fetchingList = true;
		this.busyChanged();
		try {
			return await fn();
		} finally {
			this.running = false;
			this.fetchingList = false;
			this.busyChanged();
			this.scheduleGptResume();
			this.wakeIdleWaiters();
		}
	}

	private targetLabel(target: Target): string {
		if (target.kind === 'claude') return withAccount('claude.ai', this.settings.claude, target.account);
		if (target.kind === 'chatgpt') return this.gptLabel(target.account);
		if (target.kind === 'lumo') return withAccount('Lumo', this.settings.lumo, target.account);
		if (target.kind === 'gemini') return withAccount('Gemini', this.settings.gemini, target.account);
		if (target.kind === 'studio') return withAccount('AI Studio', this.settings.gemini, target.account);
		if (target.kind === 'hermes') return target.label ?? 'Hermes';
		if (target.kind === 'memory') return t('main.target.aiMemory');
		return target.label ?? t('main.target.desktopApps');
	}

	/** Runs one account or the desktop apps and shows the result. Returns false if it stopped. */
	private async runOne(target: Target, trigger: SyncTrigger): Promise<boolean> {
		// After a stop, the accounts still queued in this run are skipped.
		if (this.stopRequested) return false;
		const key = this.runKeyOf(target);
		// A source that stopped with an error waits for you; the automatic sync leaves it out.
		if (trigger === 'auto' && this.paused.has(key)) return false;
		const label = this.targetLabel(target);
		// Progress bar in a notice (manual syncs) and a percentage in the status bar (all syncs).
		const progress = new SyncProgress(label, this.statusEl, trigger === 'manual',
			target.kind === 'chatgpt' ? () => chatCountStatus(target.account.web.chatProgress, label) : undefined,
			() => this.requestStop());
		this.progress = progress;
		this.current = target.kind === 'memory'
			? { memory: true }
			: target.kind === 'hermes'
			? { hermes: true, id: target.profileId }
			: target.kind === 'desktop'
			? { provider: target.only?.provider, id: target.only?.id }
			: { provider: target.kind === 'studio' ? 'gemini' : target.kind, id: target.account.id };
		this.busyChanged();
		// Every sync reports progress before each chat: a stop ends it there, between two chats.
		const update: typeof progress.update = (...args) => {
			if (this.stopRequested) throw new StopError(STOPPED_BY_YOU);
			progress.update(...args);
		};
		let r;
		const started = Date.now();
		try {
			if ((target.kind === 'claude' || target.kind === 'chatgpt') && hasArchiveToRestore(target)) {
				try {
					await this.restoreArchive(target, update);
				} catch (error) {
					if (!(error instanceof StopError) || !this.stopRequested) throw error;
					new Notice(t('main.archive.stopped', { label }));
					return false;
				}
			}
			r = target.kind === 'claude' ? await runSync(this, target.account, update)
				: target.kind === 'chatgpt' ? await runGptSync(this, target.account, update, target.forceFull)
				: target.kind === 'lumo' ? await runLumoSync(this, target.account, update)
				: target.kind === 'gemini' ? await runGeminiSync(this, target.account, update)
				: target.kind === 'studio' ? await runStudioSync(this, target.account, update)
				: target.kind === 'hermes' ? await runHermesSync(this, update, target.profileId)
				: target.kind === 'memory' ? await runMemorySync(this, update)
				: await runDesktopSync(this, update, undefined, undefined, target.only);
		} catch (e) {
			this.paused.set(key, label);
			await this.recordRun(target, label, trigger, 'error', undefined, e instanceof Error ? e.message : String(e));
			throw e;
		} finally {
			progress.finish();
			this.progress = null;
		}
		await this.recordRun(target, label, trigger,
			this.stopRequested ? 'stopped'
				: 'linkSkipped' in r && r.linkSkipped ? 'waiting'
				: 'nothingSelected' in r && r.nothingSelected ? 'nothing-selected'
				: r.stopped ? ('resumeAt' in r && typeof r.resumeAt === 'number' ? 'waiting' : 'error')
				: 'ok',
			r,
			this.stopRequested ? undefined : ('linkSkipped' in r && r.linkSkipped ? r.linkSkipped : undefined) ?? r.stopped ?? ('missing' in r && r.missing.length ? t('main.result.skippedNotFound', { names: r.missing.join(', ') }) : 'nothing' in r && r.nothing.length ? t('main.result.nothingToRead', { names: r.nothing.join(', ') }) : undefined));
		if (this.stopRequested) {
			const saved = r.newCount + r.changedCount;
			const moved = 'archive' in r && r.archive?.moved ? t('main.result.stoppedMoved', { moved: r.archive.moved }) : '';
			new Notice(saved ? t('main.result.stoppedSaved', { label, saved, moved }) : t('main.result.stoppedNothing', { label, moved }), 8000);
			return false;
		}
		if ('nothingSelected' in r && r.nothingSelected) {
			if (trigger === 'manual') new Notice(t('main.result.nothingSelected', { label }));
			return true;
		}
		// Browser link out of reach: this account is skipped. Not an error, so the automatic sync
		// keeps trying it and the other accounts carry on.
		if ('linkSkipped' in r && r.linkSkipped) {
			this.paused.delete(key);
			new Notice(t('main.result.skipped', { label, reason: r.linkSkipped }), 10_000);
			return true;
		}
		if (r.stopped) {
			if ('resumeAt' in r && typeof r.resumeAt === 'number') {
				new Notice(t('main.result.waiting', { label, reason: r.stopped }), 15_000);
				return false;
			}
			// The lock came while it ran (encrypted-notes.ts): nothing is wrong with this source, so
			// the automatic sync takes it up again once the notes read as usual.
			if (!stoppedByEncryption(started)) this.paused.set(key, label);
			new Notice(t('main.result.syncStopped', { label, reason: r.stopped }), 15_000);
			return false;
		}
		this.paused.delete(key);
		await this.trimVersions(target, label);
		const archive = 'archive' in r ? r.archive : undefined;
		if (trigger === 'manual' || r.written.length || r.restored.length || archive?.moved || archive?.skipped.length || archive?.failed.length) {
			const active = 'active' in r && r.active ? t('main.result.stillActive', { count: r.active }) : '';
			const more = (r.leftForLater ? t('main.result.leftForLater', { count: r.leftForLater }) : '') + active;
			const restored = r.restored.length ? t('main.result.restored', { count: r.restored.length }) : '';
			// Hermes profiles whose state.db is gone were skipped; say so, so a quiet result isn't a surprise.
			const gone = 'missing' in r && r.missing.length ? t('main.result.skippedNotFound', { names: r.missing.join(', ') }) : 'nothing' in r && r.nothing.length ? t('main.result.nothingToRead', { names: r.nothing.join(', ') }) : '';
			// A one-account desktop run: say so when another account has sessions waiting.
			const others = 'elsewhere' in r ? elsewhereText(r.elsewhere) : '';
			const archiveStatus = archive ? t('main.result.archived', { moved: archive.moved, skipped: archive.skipped.length, failed: archive.failed.length }) : '';
			const counts = t('main.result.counts', { label, newCount: r.newCount, changed: r.changedCount, unchanged: r.unchanged, extra: `${restored}${more}` });
			// Issue #141: files still missing (refused, waiting for their retry) are named, so a sync never looks complete while they are.
			const waitingFiles = 'pendingAssets' in r && r.pendingAssets ? t('main.result.filesWaiting', { count: r.pendingAssets }) : '';
			new Notice([counts, waitingFiles, archiveStatus, gone, others].filter(Boolean).join(' '), others ? 15_000 : undefined);
		}
		return true;
	}

	/**
	 * After a part synced without trouble: its earlier versions that the newest raw file fully
	 * holds go to Obsidian's trash (trim-versions.ts). A failure here never fails the sync.
	 */
	private async trimVersions(target: Target, label: string): Promise<void> {
		if (target.kind === 'memory') return;
		await this.trimChats(target.kind === 'desktop' || target.kind === 'hermes' ? chatsOf(this.settings, target.kind) : chatsOf(this.settings, target.kind, target.account.id), label);
	}

	/** Trims these chats' covered earlier versions; the log line names them under `label`. */
	private async trimChats(chats: ChatRaws[], label: string): Promise<void> {
		try {
			const now = new Date();
			const r = await trimAll(this.app, chats, now, () => this.stopRequested);
			if (!r.looked) return;
			await this.saveSettings();
			const line = trimLogLine(label, r, now);
			if (line) await appendLog(this.app, this.settings.logPath, line, now);
		} catch (e) {
			console.error('AI ChatBridge: removing covered earlier versions failed', e instanceof Error ? e.message : e);
		}
	}

	/** Where a run's result is filed, so the settings can show it (see last-run.ts). */
	private runKeyOf(target: Target): string {
		if (target.kind === 'hermes') return HERMES;
		if (target.kind === 'memory') return MEMORY;
		if (target.kind === 'desktop') return target.only ? runKey('desktop', target.only.provider, target.only.id ?? DESKTOP_EVERY_ACCOUNT) : DESKTOP_ALL;
		if (target.kind === 'studio') return runKey('studio', 'gemini', target.account.id);
		return runKey('web', target.kind, target.account.id);
	}

	private async recordRun(target: Target, label: string, trigger: SyncTrigger, outcome: RunOutcome, r?: { newCount: number; changedCount: number; unchanged: number; restored: unknown[]; leftForLater?: number; adopted?: number }, note?: string): Promise<void> {
		const run: LastRun = {
			at: Date.now(),
			trigger,
			outcome,
			label,
			newCount: r?.newCount ?? 0,
			changedCount: r?.changedCount ?? 0,
			unchanged: r?.unchanged ?? 0,
			restored: r?.restored.length ?? 0,
			leftForLater: r?.leftForLater ?? 0,
			...(r?.adopted ? { adopted: r.adopted } : {}),
		};
		if (note) run.note = note.length > 300 ? `${note.slice(0, 300)}…` : note;
		this.settings.lastRuns[this.runKeyOf(target)] = run;
		try {
			await this.saveSettings();
		} catch (e) {
			console.error('AI ChatBridge: could not save the last run', e instanceof Error ? e.message : e);
		}
	}

	async loadSettings() {
		const loaded = (await this.loadData()) as unknown;
		// This device's name for this vault, kept on the device itself (computers/store.ts `identify`).
		try {
			// Where this vault is on this computer: a copy elsewhere is not enrolled (C07).
			const vault = Platform.isMobile ? undefined : (this.app.vault.adapter as { getBasePath?: () => string }).getBasePath?.();
			await this.computers.identify(this.deviceStorage(), undefined, undefined, vault);
		} catch (e) {
			console.error('AI ChatBridge: could not settle this computer\'s name', e instanceof Error ? e.message : e);
		}
		// data.json holds what you set; this computer's file what it synced (see computers/).
		const { raw, firstSplit, putAside, ownMissing } = await this.computers.load(loaded);
		const { settings, migrated } = normalizeSettings(raw);
		this.settings = settings;
		// No file of this computer yet: once the other computers' files have been read after
		// start-up, a computer joining a vault another one already syncs is set to its own sessions only.
		this.joining = !!ownMissing && settings.autoRunsHere === undefined;
		setPromptBox(settings.promptBox);
		if (migrated) await this.keepOldSettings(loaded);
		if (firstSplit) {
			await this.keepOldSettings(loaded, 'data.before-computers.json');
			await this.saveSettings();
			if (putAside) new Notice(t('main.notice.historyPutAside'), 15_000);
		}
	}

	/** One copy of the settings from before a change of format, in case you ever go back a version. */
	private async keepOldSettings(loaded: unknown, name = 'data.before-accounts.json'): Promise<void> {
		const dir = this.manifest?.dir;
		if (!dir) return;
		const path = `${dir}/${name}`;
		try {
			const adapter = this.app.vault.adapter;
			if (!(await adapter.exists(path))) await adapter.write(path, JSON.stringify(loaded));
		} catch (e) {
			console.error('AI ChatBridge: could not keep a copy of the old settings', e instanceof Error ? e.message : e);
		}
	}

	private settingsWrite: Promise<void> = Promise.resolve();

	async saveSettings() {
		if (this.unloaded) return; // see onunload
		const write = this.settingsWrite.then(() => this.computers.save(this.settings, (data) => this.saveData(data)));
		this.settingsWrite = write.catch(() => undefined);
		await write;
	}
}

export { reindexText } from './reindex';

/** The message a sync stops with when you select Stop. */
export const STOPPED_BY_YOU = 'Stopped by you.';

/** Local time as HH:MM (24-hour). */
export function formatClock(ms: number): string {
	const d = new Date(ms);
	return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** Plugin, Obsidian and system, for the error log (no names, no paths). */
export function errorLogEnvironment(version: string): string {
	const system = Platform.isIosApp ? 'iOS' : Platform.isAndroidApp ? 'Android' : Platform.isMacOS ? 'macOS' : Platform.isWin ? 'Windows' : Platform.isLinux ? 'Linux' : 'unknown system';
	return `AI ChatBridge ${version} · Obsidian ${apiVersion} · ${system}`;
}
