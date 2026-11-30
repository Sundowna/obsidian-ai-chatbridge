// "Test mobile connection": can this device reach claude.ai and chatgpt.com with the pasted
// logins? One GET each per account, nothing saved, nothing written to the vault.
// Only the pasted logins (secret storage) are used, also on a computer, because a phone has
// nothing else. No secret, and no answer text, is shown or logged.

import { apiVersion, Modal, Notice, Platform, Setting, type App } from 'obsidian';
import type AIChatBridge from '../main';
import { probeOrganizations } from '../api';
import { probeAuthSession } from '../chatgpt/api';
import { fallbackCookie } from '../chatgpt/token';
import { pastedSession } from '../cookies';
import { deviceUserAgent, hasLoginWindows, loginUserAgent } from '../login';
import { noAnswer, passed, readClaude, readGpt, resultText, type ProbeResult } from './probe';
import { t } from '../i18n';

const CLAUDE_URL = 'https://claude.ai/api/organizations';
const GPT_URL = 'https://chatgpt.com/api/auth/session';

async function testClaude(plugin: AIChatBridge): Promise<ProbeResult[]> {
	const out: ProbeResult[] = [];
	for (const account of plugin.settings.claude) {
		const key = pastedSession(plugin.app, account.web.secretId)?.trim() ?? '';
		if (!key) out.push(noAnswer('claude.ai', CLAUDE_URL, account.label, t('mobileTest.nothingPasted', { tab: 'Claude' }), false));
		else if (/[\s;]/.test(key)) out.push(noAnswer('claude.ai', CLAUDE_URL, account.label, t('mobileTest.badSessionKey'), false));
		else {
			try {
				out.push(readClaude(account.label, await probeOrganizations(key)));
			} catch (e) {
				out.push(noAnswer('claude.ai', CLAUDE_URL, account.label, e instanceof Error ? e.message : t('mobileTest.requestFailed'), true));
			}
		}
	}
	return out;
}

async function testGpt(plugin: AIChatBridge, ua: string): Promise<ProbeResult[]> {
	const out: ProbeResult[] = [];
	for (const account of plugin.settings.chatgpt) {
		const pasted = pastedSession(plugin.app, account.web.secretId);
		const cookie = pasted ? fallbackCookie(pasted) : null;
		if (!pasted) out.push(noAnswer('chatgpt.com', GPT_URL, account.label, t('mobileTest.nothingPasted', { tab: 'ChatGPT' }), false));
		else if (!cookie) out.push(noAnswer('chatgpt.com', GPT_URL, account.label, t('mobileTest.badSessionCookie'), false));
		else {
			try {
				out.push(readGpt(account.label, await probeAuthSession(cookie, ua)));
			} catch (e) {
				out.push(noAnswer('chatgpt.com', GPT_URL, account.label, e instanceof Error ? e.message : t('mobileTest.requestFailed'), true));
			}
		}
	}
	return out;
}

function deviceLine(): string {
	const kind = Platform.isAndroidApp ? t('mobileTest.device.android') : Platform.isIosApp ? t('mobileTest.device.ios') : Platform.isMobile ? t('mobileTest.device.computerAsMobile') : t('mobileTest.device.computer');
	return t('mobileTest.device.line', { kind, api: apiVersion });
}

/** Runs the test and returns the whole report as text. */
export async function connectionReport(plugin: AIChatBridge): Promise<{ text: string; results: ProbeResult[] }> {
	// The name ChatGPT requests carry: the login window's on a computer, the app's own elsewhere.
	const first = plugin.settings.chatgpt[0];
	const ua = hasLoginWindows() && first ? loginUserAgent({ provider: 'chatgpt', id: first.id }) : deviceUserAgent();
	const results = [...(await testClaude(plugin)), ...(await testGpt(plugin, ua))];
	const text = [
		t('mobileTest.report.head', { version: plugin.manifest.version, time: new Date().toISOString() }),
		deviceLine(),
		t('mobileTest.report.userAgent', { ua }),
		'',
		...results.map(resultText),
		'',
		results.some((r) => r.login !== 'not tested') ? t('mobileTest.report.result', { passed: results.filter(passed).length, tested: results.filter((r) => r.login !== 'not tested').length }) : t('mobileTest.report.nothingTested'),
	].join('\n');
	return { text, results };
}

class ReportModal extends Modal {
	constructor(app: App, private readonly text: string) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText(t('mobileTest.title'));
		this.contentEl.createEl('pre', { text: this.text, cls: 'ccs-report' });
		new Setting(this.contentEl)
			.addButton((b) =>
				b.setButtonText(t('mobileTest.copy')).setCta().onClick(async () => {
					try {
						await navigator.clipboard.writeText(this.text);
						new Notice(t('mobileTest.copied'));
					} catch {
						new Notice(t('mobileTest.copyFailed'));
					}
				}),
			)
			.addButton((b) => b.setButtonText(t('mobileTest.close')).onClick(() => this.close()));
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

let testing = false;

export async function testMobileConnection(plugin: AIChatBridge): Promise<void> {
	if (testing) return;
	testing = true;
	const notice = new Notice(t('mobileTest.testing'), 0);
	try {
		const { text } = await connectionReport(plugin);
		// For chrome://inspect on a phone. The report holds no secret and no answer text.
		console.debug(text);
		new ReportModal(plugin.app, text).open();
	} catch (e) {
		new Notice(t('mobileTest.failed', { error: e instanceof Error ? e.message : t('mobileTest.unknownError') }), 10_000);
	} finally {
		notice.hide();
		testing = false;
	}
}
