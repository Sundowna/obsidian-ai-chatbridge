// A chat Google will not put in Gemini's chat list (#135): "Couldn't load conversation. Try
// again. (1096)" for that one chat, so the list cannot be read past it. The sync finds the place,
// names the chat just above it (with its link) in the log and the account's settings, and chats
// can be saved by their own link instead (GeminiSettings.linkedChats).

import type { GeminiSettings, ListBlock } from '../settings';
import { geminiChatUrl, type ListCut } from './api';
import type { GeminiListItem, GeminiTurn } from './types';

/** A title inside a Markdown link: no brackets or line breaks that would end it. */
const linkText = (s: string): string => s.replace(/[[\]]/g, (c) => (c === '[' ? '(' : ')')).replace(/\s+/g, ' ').trim() || 'Untitled';

/** The log's words for one place where Google stopped the list; the chat above it is a link. */
export function cutLog(cut: ListCut, googleUser?: number): string {
	const what = cut.pinned ? 'pinned chats stopped' : 'chat list stopped';
	const fix = cut.pinned
		? 'Unpin that chat in Gemini, or save it with "Save a chat by its link" in the plugin\'s Gemini settings'
		: 'Pin that chat in Gemini so the list reads on, or save it with "Save a chat by its link" in the plugin\'s Gemini settings';
	const place = cut.after
		? `the one right below [${linkText(cut.after.name)}](${geminiChatUrl(cut.after.uuid, googleUser)}) (last active ${cut.after.updated_at.slice(0, 10)}) in ${cut.pinned ? 'your pinned chats' : "Gemini's chat list"}`
		: cut.pinned ? 'the first of your pinned chats' : "the newest chat in Gemini's chat list that is not pinned";
	const below = cut.after ? `, so ${cut.pinned ? 'the pinned chats' : 'chats'} below it were not read` : '';
	return `${what} at a chat Google will not send (${cut.message}): ${place}${below}. ${fix}; the whole list is read again next run`;
}

/** The stop message when Google would not send even the newest chat below the pinned ones. */
export function cutStop(why: string): string {
	return `Gemini refused the request (${why}). Google will not send the newest chat in Gemini's chat list that is not pinned, so no chats below the pinned ones could be read. Pin that chat in Gemini so the list reads on, or save it with "Save a chat by its link" in the plugin's Gemini settings.`;
}

/**
 * Remembers where Google stopped the list, for the account's settings; forgets it once the
 * whole list was read without a stop. True when the settings changed.
 */
export function noteBlocks(g: GeminiSettings, cuts: readonly ListCut[], quick: boolean, now = new Date()): boolean {
	if (cuts.length) {
		g.listBlocks = cuts.map((c): ListBlock => ({
			pinned: c.pinned,
			message: c.message,
			seen: now.toISOString(),
			...(c.after ? { afterId: c.after.uuid, afterTitle: c.after.name, afterActive: c.after.updated_at } : {}),
		}));
		return true;
	}
	if (quick || !g.listBlocks?.length) return false;
	delete g.listBlocks;
	return true;
}

/** A chat saved by its link, as a list row: named after its first message, dated by its turns. Null without turns. */
export function linkedItem(id: string, turns: readonly GeminiTurn[]): GeminiListItem | null {
	const first = turns[0];
	const latest = turns[turns.length - 1];
	if (!first || !latest) return null;
	const line = first.prompt.split('\n').map((l) => l.trim()).find(Boolean) ?? '';
	const name = line.length > 60 ? `${line.slice(0, 59).trimEnd()}…` : line || 'Untitled';
	return { uuid: id, name, created_at: first.createdAt, updated_at: latest.createdAt, pinned: false };
}
