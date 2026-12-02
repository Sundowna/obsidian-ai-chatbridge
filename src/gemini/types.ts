// What the plugin keeps from Gemini and AI Studio. Google's own rows have no field names,
// so each saved chat holds these readable fields plus the rows exactly as Google sent them.

import type { ListItem } from '../types';
import type { WebSource } from '../tool-content';

/** A chat on Gemini's chat list. */
export interface GeminiListItem extends ListItem {
	pinned: boolean;
}

/** A picture Gemini showed in an answer, found on the web. Not downloaded. */
export interface GeminiImage {
	/** The answer refers to it as <Image … src="<tag>"/>. */
	tag: string;
	url?: string;
	/** The page the picture comes from, and that site's name. */
	page?: string;
	site?: string;
}

/**
 * A picture Gemini made itself (image generation). The answer text only holds a placeholder
 * address; the picture is on Google's servers and opens only while signed in to Google.
 * Not downloaded.
 */
export interface GeminiGenerated {
	/** Exactly as it stands in the answer: http://googleusercontent.com/image_generation_content/… */
	placeholder: string;
	url?: string;
}

/** A file from Gemini's canvas, held by the chat itself; the answer shows its card at `placeholder`. */
export interface GeminiFile {
	id: string;
	name: string;
	text: string;
	placeholder?: string;
}

export interface GeminiTurn {
	id: string;
	createdAt: string;
	prompt: string;
	answer: string;
	reasoning?: string;
	model?: string;
	images?: GeminiImage[];
	generated?: GeminiGenerated[];
	/** Files Gemini wrote in its canvas. */
	files?: GeminiFile[];
	/** The web pages the answer is based on. */
	sources?: WebSource[];
	/** Other drafts Gemini wrote for this prompt; only the one shown is in `answer`. */
	otherDrafts?: number;
}

/** A Gemini chat's .json file. */
export interface GeminiChat {
	id: string;
	title: string;
	pinned?: boolean;
	createdAt: string;
	updatedAt: string;
	turns: GeminiTurn[];
	/** Google's turn rows, oldest first, unchanged. */
	raw: unknown[];
}

export interface StudioMessage {
	role: 'user' | 'model';
	text: string;
	/** Gemini's thinking, which AI Studio saves as a separate model message. */
	thought?: boolean;
	/** The web pages the answer is based on (Search grounding). */
	sources?: WebSource[];
	createdAt?: string;
	tokens?: number;
	/** Code the model ran (AI Studio's code execution): [10] = [language, code]. */
	code?: { language: string; text: string };
	/** What that code printed: [11] = [outcome, output]. */
	codeResult?: string;
	/** A picture in the prompt itself ([12] = [type, base64]), e.g. one the code drew. Its bytes stay in the raw row; `picture` names its place there. */
	picture?: { type: string; chunk: number };
}

/** An AI Studio prompt's .json file. */
export interface StudioPrompt {
	id: string;
	title: string;
	updatedAt: string;
	model?: string;
	systemInstruction?: string;
	messages: StudioMessage[];
	/** Google's prompt row, unchanged. */
	raw: unknown;
}
