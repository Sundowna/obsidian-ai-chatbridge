// A stand-in for the small part of Electron the login windows use (session storage, hidden
// windows), shared by the login-row tests. Nothing here talks to a network.

import { READY_CODE } from '../src/transport/login-window';

/** A stand-in Electron: one login window storage holding `cookie`, and hidden windows that answer as told. */
export function fakeElectron(cookie: string, win: { ready: boolean; call?: { status: number; text: string }; sessions?: string; fetch?: { status: number; text: string } }) {
	const completed: ((d: { id: number; url: string; statusCode: number }) => void)[] = [];
	const sent: ((d: { id: number; requestHeaders: Record<string, string> }) => void)[] = [];
	const fetched: string[] = [];
	const ses = {
		fetch: async (url: string) => {
			fetched.push(url);
			return new Response(win.fetch?.text ?? '', { status: win.fetch?.status ?? 200, headers: { 'content-type': 'application/json' } });
		},
		cookies: { get: async () => (cookie ? [{ name: cookie, value: 'stored-login' }] : []), set: async () => undefined },
		clearStorageData: async () => undefined,
		setPermissionRequestHandler: () => undefined,
		setPermissionCheckHandler: () => undefined,
		setUserAgent: () => undefined,
		getUserAgent: () => 'Mozilla/5.0 Chrome/142.0.0.0',
		webRequest: {
			onBeforeSendHeaders: () => undefined,
			onSendHeaders: (_f: unknown, l?: (d: { id: number; requestHeaders: Record<string, string> }) => void) => {
				if (l) sent.push(l);
			},
			onCompleted: (_f: unknown, l?: (d: { id: number; url: string; statusCode: number }) => void) => {
				if (l) completed.push(l);
			},
		},
	};
	class FakeWin {
		private gone = false;
		webContents = {
			removeAllListeners: () => undefined,
			on: () => undefined,
			setUserAgent: () => undefined,
			setWindowOpenHandler: () => undefined,
			executeJavaScript: async (code: string) => {
				if (Object.values(READY_CODE).includes(code)) {
					if (!win.ready) this.gone = true; // never ready: give up at once instead of after 45 s
					return win.ready;
				}
				if (code.includes('localStorage')) return win.sessions ?? '[]';
				return JSON.stringify(win.call ?? { status: 200, text: '' });
			},
		};
		loadURL = async () => {
			// Lumo's hidden page counts as open once a signed request to its API came back.
			if (!win.ready) {
				this.gone = true;
				return;
			}
			for (const l of sent) l({ id: 1, requestHeaders: { 'x-pm-uid': 'uid-1', 'x-pm-appversion': 'web-lumo@1' } });
			for (const l of completed) l({ id: 1, url: 'https://lumo.proton.me/api/core/v4/users', statusCode: 200 });
		};
		isDestroyed = () => this.gone;
		close = () => {
			this.gone = true;
		};
		focus = () => undefined;
	}
	return { electron: { remote: { BrowserWindow: FakeWin, session: { fromPartition: () => ses } } }, fetched };
}
