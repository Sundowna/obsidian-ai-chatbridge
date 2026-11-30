// Which Transport an account's login uses. The real choice (the login window or the Browser
// link) is made in index.ts, which is Obsidian-bound; it tells this module on load. chatgpt/api.ts
// asks here, so the browser-safe core (src/core/index.ts) never reaches Obsidian. Where nothing
// was set (the browser extension), the caller passes its own Transport (GptApi.fromTransport).

import type { LoginRef } from '../login';
import type { Transport } from './types';

let make: ((login: LoginRef) => Transport) | null = null;

export function setTransportFactory(f: (login: LoginRef) => Transport): void {
	make = f;
}

export function transportFor(login: LoginRef): Transport {
	if (!make) throw new Error('No transport is set for this login. Give the reader its own (GptApi.fromTransport).');
	return make(login);
}
