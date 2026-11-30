// Reading one whole ChatGPT chat: the newest turns, then each older part back to the start,
// joined into one chat. Usable by any host (the sync, the standalone extension). No Obsidian
// here; the core bundle builds it for the browser.

import type { ChatReadHooks } from '../read-chat';
import { ShapeError } from '../schema';
import type { GptApi } from './api';
import { joinParts } from './parts';
import { checkGptChat, checkGptOlderPage, isMessageId } from './schema';
import type { GptChat } from './types';

export interface GptRead {
	chat: GptChat;
	/** The exact bytes of each answer, newest first (the chat, then older part 1, 2, …). */
	bytes: ArrayBuffer[];
}

/**
 * One ChatGPT chat with all its older parts. 'too-long' when it has more than `maxOlder` older
 * parts. A missing or repeated cursor, or an older part in an odd shape, throws a ShapeError.
 */
export function readGptChat(api: GptApi, id: string, maxOlder: number): Promise<GptRead | 'too-long'>;
export function readGptChat(api: GptApi, id: string, maxOlder: number, hooks: ChatReadHooks): Promise<GptRead | 'too-long' | null>;
export async function readGptChat(api: GptApi, id: string, maxOlder: number, hooks: ChatReadHooks = {}): Promise<GptRead | 'too-long' | null> {
	const r = await api.get(api.chatPath(id));
	const check = () => checkGptChat(r.json, id);
	const first = hooks.checkFirst ? await hooks.checkFirst(check) : check();
	if (!first) return null;
	const pages = [];
	const bytes = [r.bytes];
	const cursors = new Set<string>();
	let info = first.page_info;
	while (info?.has_previous_page) {
		if (pages.length >= maxOlder) return 'too-long';
		const before = info.start_cursor;
		if (!isMessageId(before) || cursors.has(before)) throw new ShapeError('ChatGPT older-page cursor is missing or repeated.');
		cursors.add(before);
		await hooks.beforeOlder?.(pages.length + 1);
		const response = await api.get(api.olderPath(id, before));
		const page = checkGptOlderPage(response.json);
		pages.push(page);
		bytes.push(response.bytes);
		info = page.page_info;
	}
	return { chat: joinParts(first, pages), bytes };
}
