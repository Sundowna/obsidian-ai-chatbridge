// Obsidian 1.13+ settings search (Obsidian's plugin review of 0.63.1; user decision 2026-12-08:
// keep the page as it is). Run: npm run test:settings-search

import { fakeEl } from 'obsidian';
import { setLocale, settingTexts, t } from '../src/i18n';
import en from '../src/i18n/locales/en.json';
import { AIChatBridgeSettingTab } from '../src/ui/settings-tab';

let failures = 0;
function expect(label: string, ok: boolean, detail = '') {
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
	if (!ok) failures++;
}

const english: Record<string, string> = en;

// --- the search terms --------------------------------------------------------------------------
setLocale('en');
const terms = settingTexts();
const names = Object.keys(english).filter((k) => /^(settings|handoff)\..+\.(name|heading)$/.test(k) && !english[k]!.includes('{{'));
expect('search: every setting name and heading is a search term', names.length > 90 && names.every((k) => terms.includes(english[k]!)), `${names.length} names`);
expect('search: each term once, no {{placeholder}} texts', new Set(terms).size === terms.length && !terms.some((x) => x.includes('{{')));
expect('search: a known setting is in it', terms.includes(english['settings.general.files.endings.name']!), english['settings.general.files.endings.name']);
setLocale('de');
const german = settingTexts();
const de = t('settings.general.files.endings.name');
expect('search: in another language, its own names and the English ones', german.includes(de) && german.includes(english['settings.general.files.endings.name']!) && de !== english['settings.general.files.endings.name'], de);
setLocale('en');

// --- the one row that holds the page ------------------------------------------------------------
{
	const tab = new AIChatBridgeSettingTab({} as never, {} as never) as unknown as {
		getSettingDefinitions(): { name: string; desc: string; aliases: string[]; render: (s: { settingEl: HTMLElement }) => () => void }[];
		display(): void;
		host: unknown;
		containerEl: unknown;
	};
	tab.containerEl = fakeEl();
	const drawnInto: unknown[] = [];
	tab.display = () => void drawnInto.push(tab.host);
	const defs = tab.getSettingDefinitions();
	expect('row: one definition, named AI ChatBridge, with the search terms and a description', defs.length === 1 && defs[0]!.name === 'AI ChatBridge' && defs[0]!.aliases.length === terms.length && defs[0]!.desc === t('settings.search.desc'));
	const row = fakeEl() as unknown as HTMLElement & { children: unknown[]; hasClass(c: string): boolean };
	row.children.push('Obsidian\'s own name and description');
	const cleanup = defs[0]!.render({ settingEl: row });
	expect('row: Obsidian 1.13+ gets the whole page drawn into the row, emptied first', drawnInto.length === 1 && drawnInto[0] === row && row.children.length === 0 && row.hasClass('ccs-settings-host'));
	cleanup();
	expect('row: once Obsidian takes the row down, the page draws into the tab again (older Obsidian)', tab.host === null);
}

console.log(failures ? `\n${failures} FAILED` : '\nAll settings search tests passed.');
process.exit(failures ? 1 : 0);
