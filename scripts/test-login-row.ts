// The login row in an account's settings (#43, 0.58.1 / 0.58.2), drawn for real: "Checking…" on
// the first look per Obsidian session, the light check only where there is one, not while that
// account syncs or pauses, and a row that follows every later answer without being drawn again.
// Added by the fresh-eyes audit of 2026-11-30 (before it, breaking any of this passed every suite).
// Run: npm run test:login-row

// As in Obsidian on a computer: a window with Node's require.
Object.assign(globalThis, { window: globalThis, require });

import { Setting, fakeEl } from 'obsidian';
import { geminiWebPanel, loginRow } from '../src/ui/web-panel';
import { loginRef, SITE_LABEL } from '../src/accounts';
import { loginChecked, logout, noteLoginAccepted, type Provider } from '../src/login';
import { loginStatusText } from '../src/ui/login-status';
import { normalizeSettings } from '../src/migrate';
import { t } from '../src/i18n';
import { fakeElectron } from './fake-electron';
import type AIChatBridge from '../src/main';
import type { AnyAccount } from '../src/accounts';
import type { PanelContext } from '../src/ui/fields';

let failures = 0;
function expect(label: string, ok: boolean, detail = '') {
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
	if (!ok) failures++;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const g = globalThis as unknown as Record<string, unknown>;

const ORG = '11111111-2222-4333-8444-555555555555';
const COOKIE: Record<Provider, string> = { claude: 'sessionKey', chatgpt: '__Secure-next-auth.session-token', gemini: '__Secure-1PSID', lumo: 'AUTH-uid' };

const settings = normalizeSettings({}).settings;
const syncing = new Set<string>();
const plugin = {
	settings,
	syncing: false,
	stopping: false,
	isSyncing: (_p: Provider, id: string) => syncing.has(id),
	onBusyChange: () => () => undefined,
	syncAccount: async () => undefined,
	requestStop: () => undefined,
} as unknown as AIChatBridge;
const ctx = { app: {}, plugin, refresh: () => undefined, openAccount: () => undefined, openHermes: () => undefined } as unknown as PanelContext;

function account(id: string, web: Record<string, unknown> = {}): AnyAccount {
	return { id, label: id, web: { orgId: ORG, index: {}, ...web }, studio: {} } as unknown as AnyAccount;
}

/** Puts a login window holding (or not) a stored login in place, answering the light check with `answer`. */
function electron(provider: Provider, stored: boolean, answer?: { status: number; text: string }) {
	const f = fakeElectron(stored ? COOKIE[provider] : '', { ready: true, ...(answer ? { fetch: answer } : {}) });
	g.electron = f.electron;
	return f;
}

/** Draws the login row and returns it, as the settings would. */
function draw(provider: Provider, acc: AnyAccount): Setting & { desc: string; buttons: { text: string; cta: boolean }[] } {
	const before = Setting.made.length;
	loginRow(ctx, fakeEl() as never, provider, acc, () => '');
	return Setting.made[before] as never;
}

const LOGGED_IN = () => loginStatusText(true, false, '');
const refusedText = (p: Provider) => loginStatusText(true, true, SITE_LABEL[p]);

async function main() {
	const keepElectron = g.electron;
	try {
		// Claude, first look this session, claude.ai refuses the stored login.
		const a1 = account('row-1');
		const f1 = electron('claude', true, { status: 401, text: '' });
		const r1 = draw('claude', a1);
		expect('login row: "Checking…" while the first look runs', r1.desc === t('settings.web.login.checking'), r1.desc);
		await sleep(30);
		expect('login row: the light check asks claude.ai once through the login window', f1.fetched.length === 1 && f1.fetched[0] === 'https://claude.ai/api/organizations', JSON.stringify(f1.fetched));
		expect('login row: refused, the row says so instead of "Logged in."', r1.desc === refusedText('claude'), r1.desc);
		expect('login row: buttons unchanged when refused (Log out, Sync now as the main button)', r1.buttons.map((b) => `${b.text}${b.cta ? '*' : ''}`).join('|') === `${t('settings.web.login.logOut')}|${t('settings.web.syncNow')}*`, JSON.stringify(r1.buttons));

		// Drawn again (the settings reopen): no second check this session, the answer is shown at once.
		const r1b = draw('claude', a1);
		await sleep(30);
		expect('login row: no second check in the same session', f1.fetched.length === 1, JSON.stringify(f1.fetched));
		expect('login row: drawn again, it shows the refused text from the last answer', r1b.desc === refusedText('claude'), r1b.desc);

		// While that account syncs: no check, the stored state shows.
		const a2 = account('row-2');
		const f2 = electron('claude', true, { status: 401, text: '' });
		syncing.add('row-2');
		const r2 = draw('claude', a2);
		await sleep(30);
		syncing.delete('row-2');
		expect('login row: no check while the account syncs', f2.fetched.length === 0 && !loginChecked(loginRef('claude', a2)) && r2.desc === LOGGED_IN(), `${f2.fetched.length} ${r2.desc}`);

		// While the site asked for a pause (429): no check either.
		const a3 = account('row-3', { cooldownUntil: Date.now() + 10 * 60_000 });
		const f3 = electron('claude', true, { status: 401, text: '' });
		const r3 = draw('claude', a3);
		await sleep(30);
		expect('login row: no check during a pause after too many requests', f3.fetched.length === 0 && r3.desc === LOGGED_IN(), `${f3.fetched.length} ${r3.desc}`);

		// An unclear answer: "Logged in." (what is stored), nothing noted.
		const a4 = account('row-4');
		electron('claude', true, { status: 503, text: 'busy' });
		const r4 = draw('claude', a4);
		await sleep(30);
		expect('login row: an unclear answer shows "Logged in." and notes nothing', r4.desc === LOGGED_IN() && !loginChecked(loginRef('claude', a4)), r4.desc);

		// Accepted, then the row follows later answers without being drawn again.
		const a5 = account('row-5');
		electron('claude', true, { status: 200, text: `[{"uuid":"${ORG}"}]` });
		const r5 = draw('claude', a5);
		await sleep(30);
		expect('login row: accepted: "Logged in."', r5.desc === LOGGED_IN(), r5.desc);
		noteLoginAccepted(loginRef('claude', a5), false);
		expect('login row: a failed sync or Fetch projects changes the open row at once', r5.desc === refusedText('claude'), r5.desc);
		noteLoginAccepted(loginRef('claude', { id: 'someone-else' }), false);
		expect('login row: another account\'s answer leaves this row alone', r5.desc === refusedText('claude'));
		await logout(loginRef('claude', a5));
		expect('login row: "Log out" forgets the answer and the open row stops warning', r5.desc === LOGGED_IN(), r5.desc);
		(r5.settingEl as { isConnected: boolean }).isConnected = false;
		noteLoginAccepted(loginRef('claude', a5), false);
		expect('login row: a closed row is no longer redrawn', r5.desc === LOGGED_IN(), r5.desc);

		// ChatGPT has the check too.
		const a6 = account('row-6');
		const f6 = electron('chatgpt', true, { status: 200, text: '{}' });
		const r6 = draw('chatgpt', a6);
		await sleep(30);
		expect('login row: ChatGPT checks chatgpt.com/api/auth/session, no login key = refused', f6.fetched[0] === 'https://chatgpt.com/api/auth/session' && r6.desc === refusedText('chatgpt'), `${JSON.stringify(f6.fetched)} ${r6.desc}`);

		// Gemini (and AI Studio) and Lumo have no light check, but their row follows a sync's answer.
		for (const p of ['gemini', 'lumo'] as const) {
			const a = account(`row-${p}`);
			const f = electron(p, true, { status: 401, text: '' });
			const r = draw(p, a);
			await sleep(30);
			expect(`login row: ${p}: no light check, "Logged in." from the stored login`, f.fetched.length === 0 && r.desc === LOGGED_IN(), `${f.fetched.length} ${r.desc}`);
			noteLoginAccepted(loginRef(p, a), false);
			expect(`login row: ${p}: a sync's refusal shows at once`, r.desc === refusedText(p), r.desc);
		}

		// Nothing stored: "Not logged in", Log in as the main button, no check.
		const a7 = account('row-7');
		const f7 = electron('claude', false, { status: 401, text: '' });
		const r7 = draw('claude', a7);
		await sleep(30);
		expect('login row: nothing stored: "Not logged in…", Log in, no check', f7.fetched.length === 0 && r7.desc === loginStatusText(false, false, 'claude.ai') && r7.buttons.some((b) => b.text === t('settings.web.login.logIn') && b.cta), `${r7.desc} ${JSON.stringify(r7.buttons)}`);

		// Audit 2026-12-04 (#135): the Gemini settings, drawn whole, show the box naming the chat
		// Google leaves out of the list (right under the login row, before the folders) and the
		// "Save a chat by its link" row. Before this, removing either from the panel passed every suite.
		const gem = account('gem-1', { folder: 'G', listBlocks: [{ pinned: false, afterId: 'c_0000aaaa', afterTitle: 'Above it', afterActive: '2026-11-30T10:00:00.000Z', message: 'm', seen: '2026-12-04T09:00:00.000Z' }] });
		electron('gemini', false);
		const from = Setting.made.length;
		let drawError: unknown = null;
		try { geminiWebPanel({ ...ctx, openSections: new Set<string>() }, fakeEl() as never, gem as never); } catch (e) { drawError = e; }
		const names = Setting.made.slice(from).map((s) => s.name);
		const box = names.indexOf(t('settings.web.gemini.block.name'));
		expect('Gemini settings (#135, audit): the box and "Save a chat by its link" are drawn', !drawError && box >= 0 && names.includes(t('settings.web.gemini.link.name')), drawError instanceof Error ? drawError.message : names.join(' | '));
		expect('Gemini settings (#135, audit): the box sits right under the login row, before the folders', box >= 1 && box < names.indexOf(t('settings.web.foldersHeading')), names.join(' | '));
	} finally {
		if (keepElectron === undefined) delete g.electron;
		else g.electron = keepElectron;
	}
	if (failures) {
		console.log(`\n${failures} failure(s).`);
		process.exit(1);
	}
	console.log('\nAll login row checks passed.');
}

void main();
