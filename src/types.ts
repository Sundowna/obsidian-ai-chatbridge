// Shapes of the claude.ai JSON we rely on, as seen in DevTools (2026-11-05).
// Only the fields we actually use are listed; everything else is kept untouched
// in the raw .json file anyway.

import type { ArchivedPlacement, ArchiveMove } from './archive-folders';
import type { QuickCheck } from './quick-check';

export interface ProjectRef {
	name: string;
	uuid: string;
}

/** One entry of GET /api/organizations/<org>/chat_conversations_v2 */
export interface ListItem {
	uuid: string;
	name: string;
	created_at: string;
	updated_at: string;
	project?: ProjectRef | null;
	project_uuid?: string;
	/** "CLAUDE_AI" for every chat seen so far (2026-11-05). */
	platform?: string;
	/** claude.ai: starred. Only compared when the list really carries it. */
	is_starred?: boolean | null;
}

export interface ListPage {
	data: ListItem[];
	has_more: boolean;
}

export interface ContentBlock {
	type: string;
	text?: string;
	name?: string;
	[key: string]: unknown;
}

export interface FileRef {
	file_name?: string;
	file_uuid?: string;
	/** "image" or "blob" (seen 2026-11-05) */
	file_kind?: string;
	size_bytes?: number;
	success?: boolean;
	/** messages[].attachments[]: text claude.ai keeps in the chat itself (a "Pasted" card, a text file); issue #64 */
	id?: string;
	extracted_content?: string;
	[key: string]: unknown;
}

export interface ChatMessage {
	uuid: string;
	sender: string;
	text?: string;
	content?: ContentBlock[];
	created_at?: string;
	index?: number;
	parent_message_uuid?: string;
	/** How the message came in: "voice" in a voice chat, "speech_input" when dictated, "text" or absent when written. */
	input_mode?: string;
	attachments?: FileRef[];
	files?: FileRef[];
}

/** GET /api/organizations/<org>/chat_conversations/<uuid>?tree=True&rendering_mode=messages&render_all_tools=true */
export interface Chat {
	uuid: string;
	name: string;
	created_at: string;
	updated_at: string;
	project_uuid?: string;
	is_archived?: boolean;
	/** Starred on claude.ai (in the chat's own data, seen 2026-11-27). */
	is_starred?: boolean | null;
	current_leaf_message_uuid?: string;
	chat_messages: ChatMessage[];
}

/** The raw files of one earlier version of a chat, kept when the chat continued. */
export interface RawVersion {
	/** That version's own "updated" time, as the provider gave it. */
	at: string;
	/** The main raw file first, then its parts (ChatGPT's older pages). */
	files: string[];
}

/** What every index entry remembers about its one note (see versions.ts). */
export interface NoteState {
	/** Earlier versions, oldest first. */
	versions?: RawVersion[];
	/** Fingerprint of the note's text as the plugin last wrote it, to notice your edits. */
	noteHash?: string;
	/** The chat's title at the provider when last seen; a new one renames the note (title-follow.ts). */
	title?: string;
	/** The "Redraw all notes" request (settings.redrawAll) this note was last drawn for (restore.ts). */
	redrawn?: string;
	/**
	 * The file rules (their `rulesKey`) under which this chat's files were last judged, kept only
	 * while those rules left a file out. Once the rules change, the next sync judges the chat's
	 * files again without waiting for the chat to change (file-rules.ts `ruledAgain`).
	 */
	ruledUnder?: string;
	/**
	 * What trim-versions.ts last compared for this chat (its earlier versions and its main raw
	 * file's size and time). While both stay the same, the raw files are not read again.
	 */
	versionsChecked?: string;
}

/** What we remember per chat in data.json (no secrets). */
export interface IndexEntry extends NoteState {
	updated_at: string;
	json: string;
	md: string;
	synced: string;
	/** Pinned (Gemini) or starred (Lumo) at the provider, as the note last said. Missing = not compared yet. */
	flagged?: boolean;
	/** updated_at for which the chat-view files (ReadConversation) were last checked. */
	outputsChecked?: string;
	/** claude.ai: chat-view files your file rules left out (file-rules.ts); the chat view is read again once the rules allow one. */
	ruled?: string[];
	/** ChatGPT long chats: the older parts, each saved unchanged ("… (older 1).json" = just before the main file). */
	older?: string[];
	/** ChatGPT capture integrity and most recent derived transcript. */
	pageHashes?: string[];
	view?: string;
	viewHash?: string;
	/** What the last full check of this unchanged chat depended on (quick-check.ts). */
	quick?: QuickCheck;
	/** Local filing information, independent of the provider's body revision. */
	archive?: ArchivedPlacement;
	/** Latest known archive status. Null means the provider observations conflict. */
	archiveObservation?: boolean | null;
	archiveMove?: ArchiveMove;
	/** A move changed the links. Remember the new rendering without replacing the note. */
	archiveViewMoved?: boolean;
	/** Claude: the note was drawn by a plugin that shows pasted text (issue #64); older notes are redrawn once. */
	pastes?: 1;
	/** Claude: the raw file holds every tool step (issue #119); older chats are read once more and redrawn. */
	tools?: 1;
	/**
	 * Claude: what the note was drawn knowing. 1 = plain chats' widgets and web steps' sources (issue #119);
	 * 2 = also the artifacts written into the chat (a research report, 2026-12-12). Older notes are redrawn once.
	 */
	shown?: 1 | 2;
	/**
	 * ChatGPT (issue #173): a note another importer made (Nexus AI Chat Importer), taken over where
	 * it lies. Until the chat changes it has no raw file on purpose (`json` empty), so it is never
	 * fetched just to fill one in. It keeps its path for good: never renamed after the chat, never
	 * moved by archive filing or a chat-folder move.
	 */
	foreign?: 'nexus';
}
