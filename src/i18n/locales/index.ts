// Every locale file the plugin ships. A new language: add its JSON file here (code as Obsidian
// names it, e.g. de, pt-BR, zh-TW). `npm run test:i18n` fails when a file is not listed.

import en from './en.json';

export const LOCALES: Record<string, Record<string, string>> = {
	en,
};
