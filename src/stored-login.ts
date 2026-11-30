// The light login check behind the settings' login row (#43): one small GET with the login
// window's login, the first time an account's settings open in an Obsidian session. ChatGPT
// (0.58.1) and claude.ai (0.58.2) have such a request; Gemini, AI Studio and Lumo would need
// their whole page opened, so their row learns only from a sync or a project list.

import { probeAuthSession } from './chatgpt/api';
import { cookieHeader, hasLoginFetch, isLoggedIn, loginFetch, loginUserAgent, noteLoginAccepted, type LoginRef, type Provider } from './login';
import { readClaude, readGpt, type Answer, type ProbeResult } from './mobile/probe';

interface Check {
	url: string;
	read: (a: Answer) => ProbeResult;
}

const CHECKS: Partial<Record<Provider, Check>> = {
	chatgpt: { url: 'https://chatgpt.com/api/auth/session', read: (a) => readGpt('', a) },
	claude: { url: 'https://claude.ai/api/organizations', read: (a) => readClaude('', a) },
};

/** True for the providers whose login row checks the stored login when the settings open. */
export function hasLightCheck(provider: Provider): boolean {
	return CHECKS[provider] !== undefined;
}

/**
 * Asks the site once whether it still takes the login stored in the login window. Through the
 * window's own storage where it can, so a renewed login cookie is kept. Returns true (accepted),
 * false (refused) or null (no check for this site, no login stored, or no clear answer: nothing
 * noted). Login-window accounts only; the caller skips Browser link accounts.
 */
export async function checkStoredLogin(login: LoginRef): Promise<boolean | null> {
	const check = CHECKS[login.provider];
	if (!check || !(await isLoggedIn(login))) return null;
	let answer: Answer;
	try {
		if (hasLoginFetch(login)) {
			const res = await loginFetch(login, check.url, { method: 'GET', headers: { Accept: 'application/json', 'User-Agent': loginUserAgent(login) }, credentials: 'include' }, 20_000);
			answer = { status: res.status, headers: { 'content-type': res.headers.get('content-type') ?? '' }, text: await res.text() };
		} else if (login.provider === 'chatgpt') {
			answer = await probeAuthSession(await cookieHeader(login), loginUserAgent(login));
		} else {
			return null;
		}
	} catch {
		return null; // offline or no answer: leave the row as it is
	}
	const r = check.read(answer);
	if (r.challenge || (r.login !== 'accepted' && r.login !== 'refused')) return null;
	const accepted = r.login === 'accepted';
	noteLoginAccepted(login, accepted);
	return accepted;
}
