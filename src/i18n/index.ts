// Interface language. Every text the plugin shows in Obsidian comes from a locale file in
// ./locales (en.json is the source; translations are added there, e.g. by Weblate) through t().
// The language follows Obsidian's own setting. A text missing in that language falls back to English.
//
// Placeholders: {{name}} in a text is replaced by vars.name.
// Plurals: t('x', { count }) uses the keys x_one / x_other (i18next JSON v4 style), picked by the
// language's plural rules. Languages with more forms (few, many, …) add those keys.
//
// Only the interface is translated. Notes, frontmatter, folder names and file contents the plugin
// writes into the vault stay the same in every language.

import { getLanguage } from 'obsidian';
import { LOCALES } from './locales';
import en from './locales/en.json';

type Plural = 'zero' | 'one' | 'two' | 'few' | 'many' | 'other';
type EnKey = keyof typeof en;
type PluralBase<K> = K extends `${infer B}_${Plural}` ? B : never;
/** A text key from en.json, or the base of a plural key (`x` for `x_one` / `x_other`). */
export type TextKey = Exclude<EnKey, `${string}_${Plural}`> | PluralBase<EnKey>;
export type TextVars = Record<string, string | number>;

const english: Record<string, string> = en;
let chosen: string | null = null;
let table: Record<string, string> | null = null;
let rules: Intl.PluralRules | null = null;

function obsidianLanguage(): string {
	try {
		return getLanguage() || 'en';
	} catch {
		return 'en';
	}
}

/** The locale file used for a language code: exact (pt-BR), then the base language (pt), then English. */
export function localeFor(code: string): string {
	if (code in LOCALES) return code;
	const base = code.split('-')[0] ?? '';
	if (base in LOCALES) return base;
	return 'en';
}

/** The locale in use now. */
export function currentLocale(): string {
	return localeFor(chosen ?? obsidianLanguage());
}

/** Picks a language, or `null` to follow Obsidian again. For tests and future settings. */
export function setLocale(code: string | null): void {
	chosen = code;
	table = null;
	rules = null;
}

function strings(): Record<string, string> {
	if (!table) {
		const code = currentLocale();
		table = LOCALES[code] ?? english;
		try {
			rules = new Intl.PluralRules(code);
		} catch {
			rules = new Intl.PluralRules('en');
		}
	}
	return table;
}

function lookup(key: string): string | undefined {
	const own = strings()[key];
	return own !== undefined && own !== '' ? own : english[key];
}

function fill(text: string, vars?: TextVars): string {
	if (!vars) return text;
	return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole));
}

/** The text for `key` in the interface language, with its {{placeholders}} filled. */
export function t(key: TextKey, vars?: TextVars): string {
	let text = lookup(key);
	if (text === undefined && vars && typeof vars.count === 'number') {
		strings();
		const form = rules?.select(vars.count) ?? 'other';
		text = lookup(`${key}_${form}`) ?? lookup(`${key}_other`);
	}
	return fill(text ?? key, vars);
}

/**
 * Adds the text for `key` to `parent`, putting elements in place of its placeholders: for a
 * sentence with a link or bold word inside, e.g. "Open {{link}} to sign in." with
 * `{ link: anchorElement }`. Plain values work as in t().
 */
export function appendText(parent: HTMLElement | DocumentFragment, key: TextKey, parts: Record<string, Node | string | number> = {}): void {
	const plain: TextVars = {};
	for (const [name, value] of Object.entries(parts)) if (typeof value !== 'object') plain[name] = value;
	const text = t(key, plain);
	for (const piece of text.split(/(\{\{\s*\w+\s*\}\})/)) {
		const name = /^\{\{\s*(\w+)\s*\}\}$/.exec(piece)?.[1];
		const node = name ? parts[name] : undefined;
		if (node !== undefined && typeof node === 'object') parent.appendChild(node);
		else if (piece) parent.appendChild(document.createTextNode(piece));
	}
}

/** Like appendText, but returns a new fragment (for Setting.setDesc, Notice and the like). */
export function textFragment(key: TextKey, parts: Record<string, Node | string | number> = {}): DocumentFragment {
	const fragment = createFragment();
	appendText(fragment, key, parts);
	return fragment;
}

/** Keys of the settings' row names and headings (Obsidian's settings search, settings-tab.ts). */
const SETTING_TEXT = /^(settings|handoff)\..+\.(name|heading)$/;

/**
 * Every setting name and heading of the settings page, in the interface language and in
 * English, each once: the search terms Obsidian 1.13+ finds the plugin's settings by.
 */
export function settingTexts(): string[] {
	const out = new Set<string>();
	for (const key of Object.keys(english)) {
		if (!SETTING_TEXT.test(key)) continue;
		for (const text of [lookup(key), english[key]]) if (text && !text.includes('{{')) out.add(text);
	}
	return [...out];
}
