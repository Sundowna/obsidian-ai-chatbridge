// Reading one whole Claude chat: the request and its shape check, usable by any host (the sync,
// the standalone extension). No Obsidian here; the core bundle builds it for the browser.

import type { ClaudeApi } from './api';
import { checkChat } from './schema';
import type { Chat } from './types';

/**
 * Optional hooks for a caller that wants more than a plain read. Without them a reader makes no
 * pauses and reports nothing.
 */
export interface ChatReadHooks {
	/**
	 * Runs the shape check of the chat's first answer. Resolve to null to skip the chat; the reader
	 * then returns null. The sync uses this to skip one odd-shaped chat instead of stopping.
	 */
	checkFirst?: <T>(check: () => T) => Promise<T | null>;
	/** Called before older part n (1, 2, …) of a long chat is asked for. */
	beforeOlder?: (n: number) => Promise<void>;
}

export interface ClaudeRead {
	chat: Chat;
	/** The exact bytes claude.ai sent, to be saved unchanged. */
	bytes: ArrayBuffer;
}

/** One Claude chat, asked for and checked. Throws as `api.get` and `checkChat` do. */
export function readClaudeChat(api: ClaudeApi, uuid: string): Promise<ClaudeRead>;
export function readClaudeChat(api: ClaudeApi, uuid: string, hooks: ChatReadHooks): Promise<ClaudeRead | null>;
export async function readClaudeChat(api: ClaudeApi, uuid: string, hooks: ChatReadHooks = {}): Promise<ClaudeRead | null> {
	const raw = await api.get(api.chatPath(uuid));
	const check = () => checkChat(raw.json, uuid);
	const chat = hooks.checkFirst ? await hooks.checkFirst(check) : check();
	return chat ? { chat, bytes: raw.bytes } : null;
}
