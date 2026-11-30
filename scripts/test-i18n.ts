// Interface language: texts come from src/i18n/locales, follow Obsidian's language, fall back to
// English, and no interface text is hard-coded any more.
// Run: npm run test:i18n

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { testLanguage } from 'obsidian';
import { currentLocale, localeFor, setLocale, t, type TextKey } from '../src/i18n';
import { LOCALES } from '../src/i18n/locales';
import en from '../src/i18n/locales/en.json';

let failures = 0;
function expect(label: string, ok: boolean, detail = '') {
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
	if (!ok) failures++;
}

const english: Record<string, string> = en;
const SRC = join(__dirname, '..', 'src');
const LOCALE_DIR = join(SRC, 'i18n', 'locales');

function sourceFiles(dir: string): string[] {
	const out: string[] = [];
	for (const name of readdirSync(dir)) {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
		else if (name.endsWith('.ts')) out.push(path);
	}
	return out;
}
const sources = sourceFiles(SRC).map((path) => ({ path: relative(SRC, path).replace(/\\/g, '/'), text: readFileSync(path, 'utf8') }));
const placeholders = (text: string) => [...text.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).sort().join(',');

// --- F-i18n-1 The language follows Obsidian, with English as fallback ---
testLanguage.code = 'en';
setLocale(null);
expect('language: English in an English Obsidian', currentLocale() === 'en');
testLanguage.code = 'xx-YY';
setLocale(null);
expect('language: a language without a file shows English', currentLocale() === 'en' && t('common.cancel') === 'Cancel');

// A made-up translation, to prove the lookup without shipping one.
LOCALES.tt = { 'common.cancel': 'Abbrechen-tt', 'test.count_one': '{{count}} Ding', 'test.count_other': '{{count}} Dinge' };
english['test.count_one'] = '{{count}} thing';
english['test.count_other'] = '{{count}} things';
english['test.only.english'] = 'Only in English, {{name}}';
english['test.empty'] = 'Empty in the translation';
LOCALES.tt['test.empty'] = '';
testLanguage.code = 'tt';
setLocale(null);
expect('language: follows Obsidian\'s language', t('common.cancel') === 'Abbrechen-tt', t('common.cancel'));
testLanguage.code = 'tt-XX';
setLocale(null);
expect('language: a regional code uses its base language (pt-BR -> pt)', localeFor('tt-XX') === 'tt' && t('common.cancel') === 'Abbrechen-tt');
expect('fallback: a text missing in the translation shows English', t('test.only.english' as TextKey, { name: 'Ann' }) === 'Only in English, Ann');
expect('fallback: an empty translation shows English', t('test.empty' as TextKey) === 'Empty in the translation');
expect('plural: translation one', t('test.count' as TextKey, { count: 1 }) === '1 Ding');
expect('plural: translation other', t('test.count' as TextKey, { count: 4 }) === '4 Dinge');
setLocale('en');
expect('plural: English one', t('test.count' as TextKey, { count: 1 }) === '1 thing');
expect('plural: English other (0 and many)', t('test.count' as TextKey, { count: 0 }) === '0 things' && t('test.count' as TextKey, { count: 7 }) === '7 things');
expect('placeholder: a missing value stays visible, not "undefined"', t('test.only.english' as TextKey) === 'Only in English, {{name}}');
expect('unknown key: shows the key, not an empty text', t('no.such.key' as TextKey) === 'no.such.key');
delete LOCALES.tt;
for (const k of ['test.count_one', 'test.count_other', 'test.only.english', 'test.empty']) delete english[k];
setLocale(null);
testLanguage.code = 'en';

// --- F-i18n-2 Locale files are complete and consistent ---
const files = readdirSync(LOCALE_DIR).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, ''));
expect('locales: every locale file is listed in locales/index.ts', files.every((code) => code in LOCALES), files.filter((c) => !(c in LOCALES)).join(', '));
expect('locales: English has texts', Object.keys(english).length > 100, `${Object.keys(english).length} texts`);
for (const code of files) {
	const raw = readFileSync(join(LOCALE_DIR, `${code}.json`), 'utf8');
	let parsed: Record<string, unknown> = {};
	try {
		parsed = JSON.parse(raw) as Record<string, unknown>;
	} catch (e) {
		expect(`locales: ${code}.json is valid JSON`, false, String(e));
		continue;
	}
	const flat = Object.values(parsed).every((v) => typeof v === 'string');
	expect(`locales: ${code}.json is flat key -> text`, flat);
	if (code === 'en') continue;
	const pluralBase = (k: string) => /_(zero|one|two|few|many|other)$/.test(k) ? k.replace(/_(zero|one|two|few|many|other)$/, '') : null;
	const extra = Object.keys(parsed).filter((k) => !(k in english) && !(pluralBase(k) !== null && `${pluralBase(k)}_other` in english));
	expect(`locales: ${code}.json has no keys English lacks`, extra.length === 0, extra.slice(0, 5).join(', '));
	// Every plural form the language needs (Polish: one, few, many, other), so counts read right.
	// Only the forms whole numbers up to 1000 use: French "many" (millions) can fall back to "other".
	const rulesOf = new Intl.PluralRules(code);
	const categories = [...new Set(Array.from({ length: 1001 }, (_, n) => rulesOf.select(n)))];
	const bases = Object.keys(english).filter((k) => k.endsWith('_other')).map((k) => k.slice(0, -6));
	const gaps = bases.flatMap((b) => (`${b}_other` in parsed || Object.keys(parsed).some((k) => k.startsWith(`${b}_`))) ? categories.filter((c) => !(`${b}_${c}` in parsed)).map((c) => `${b}_${c}`) : []);
	expect(`locales: ${code}.json has every plural form of its language (${categories.join('/')})`, gaps.length === 0, gaps.slice(0, 4).join(', '));
	// A text joined onto another keeps its join: ", …" or a leading/trailing space.
	const joins = Object.entries(parsed).filter(([k, v]) => {
		const base = english[k] ?? english[`${pluralBase(k)}_other`];
		if (base === undefined || v === '') return false;
		return /^\s/.test(base) !== /^\s/.test(String(v)) || /\s$/.test(base) !== /\s$/.test(String(v)) || base.startsWith(', ') !== String(v).startsWith(', ');
	});
	expect(`locales: ${code}.json keeps leading ", " and spaces of joined texts`, joins.length === 0, joins.slice(0, 4).map(([k]) => k).join(', '));
	// No placeholder English does not have (it would show as "{{x}}").
	const invented = Object.entries(parsed).filter(([k, v]) => {
		const base = english[k] ?? english[`${pluralBase(k)}_other`];
		if (base === undefined) return false;
		const have = placeholders(base).split(',').concat('count');
		return placeholders(String(v)).split(',').filter(Boolean).some((p) => !have.includes(p));
	});
	expect(`locales: ${code}.json adds no {{placeholder}} English lacks`, invented.length === 0, invented.slice(0, 4).map(([k]) => k).join(', '));
	const translated = Object.keys(english).filter((k) => (parsed[k] ?? parsed[`${pluralBase(k)}_other`] ?? '') !== '').length;
	console.log(`      ${code}: ${translated} of ${Object.keys(english).length} texts translated`);
	const wrong = Object.entries(parsed).filter(([k, v]) => {
		const base = english[k] ?? english[k.replace(/_(zero|one|two|few|many)$/, '_other')];
		if (base === undefined || v === '') return false;
		const want = placeholders(base).split(',').filter((p) => p !== 'count');
		const got = placeholders(String(v)).split(',');
		return !want.every((p) => got.includes(p));
	});
	expect(`locales: ${code}.json keeps every {{placeholder}}`, wrong.length === 0, wrong.slice(0, 3).map(([k]) => k).join(', '));
}

// Each shipped language is reachable through Obsidian's language code.
const shipped = Object.keys(LOCALES).filter((c) => c !== 'en');
const unreachable = shipped.filter((code) => {
	testLanguage.code = code;
	setLocale(null);
	return currentLocale() !== code || t('common.cancel') === 'Cancel';
});
testLanguage.code = 'en';
setLocale(null);
expect(`languages: every shipped language shows its own text (${shipped.length})`, unreachable.length === 0, unreachable.join(', '));

// Every English key is used somewhere, and every key used exists.
const allSource = sources.map((s) => s.text).join('\n');
const code = sources.map((s) => s.text.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')).join('\n');
const used = new Set<string>();
for (const m of code.matchAll(/(?<![.\w])(?:t\(\s*|textFragment\(\s*|appendText\(\s*[\w.]+,\s*)'([^']+)'/g)) used.add(m[1]!);
const plainKey = (k: string) => k.replace(/_(zero|one|two|few|many|other)$/, '');
const unused = Object.keys(english).filter((k) => !allSource.includes(`'${k}'`) && !allSource.includes(`'${plainKey(k)}'`));
expect('keys: every English text is used in the code', unused.length === 0, unused.slice(0, 8).join(', '));
const missing = [...used].filter((k) => !(k in english) && !(`${k}_other` in english));
expect('keys: every key in the code has an English text', missing.length === 0, missing.slice(0, 8).join(', '));
const pluralGaps = Object.keys(english).filter((k) => k.endsWith('_one') && !(`${k.slice(0, -4)}_other` in english));
expect('keys: every plural has an _other form', pluralGaps.length === 0, pluralGaps.join(', '));
// Weblate's "Unpluralised" check: a count is a plural key, not "link(s)".
const fakePlural = Object.entries(english).filter(([, v]) => /\w\(s\)/.test(v));
expect('keys: no "(s)" plural in English (use _one/_other)', fakePlural.length === 0, fakePlural.map(([k]) => k).join(', '));
setLocale('en');
expect('plural: merge preview counts rewritten links', t('merge.group.linksRewritten', { count: 1, source: 'A.md' }) === '1 link rewritten in: A.md' && t('merge.group.linksRewritten', { count: 3, source: 'A.md' }) === '3 links rewritten in: A.md');
setLocale(null);
const blank = Object.entries(english).filter(([, v]) => v.trim() === '');
expect('keys: no English text is empty', blank.length === 0, blank.map(([k]) => k).join(', '));

// --- F-i18n-3 No interface text is hard-coded any more ---
// A text literal with letters handed straight to an interface call is a text that cannot be translated.
const UI_CALL = /\b(setName|setDesc|setButtonText|setPlaceholder|setTooltip|setTitle|setText|setHeading|addOption|new Notice)\(\s*(?:[^,()]*,\s*)?(['"`])((?:(?!\2).)*[A-Za-z]{2}(?:(?!\2).)*)\2/g;
const UI_PROP = /\b(text|name|title|placeholder|'aria-label'|ariaLabel):\s*(['"`])((?:(?!\2).)*[A-Za-z]{2}(?:(?!\2).)*)\2/g;
/** The literal text of the template literal starting at `src[0]`, without its ${…} parts. */
function outsidePlaceholders(src: string): string {
	let out = '';
	let depth = 0;
	for (let i = 1; i < src.length; i++) {
		const c = src[i];
		if (depth === 0 && c === '`') break;
		if (depth === 0 && c === '$' && src[i + 1] === '{') {
			depth = 1;
			i++;
		} else if (depth > 0) {
			if (c === '{') depth++;
			else if (c === '}') depth--;
		} else out += c;
	}
	return out;
}
const IGNORED_FILES =new Set(['i18n/index.ts']);
const offenders: string[] = [];
for (const { path, text } of sources) {
	if (IGNORED_FILES.has(path) || !/(^ui\/|^main\.ts$|^progress\.ts$|^last-run\.ts$|^remote\/controller\.ts$|^mobile\/connection-test\.ts$|^diagnose\.ts$|^reindex\.ts$)/.test(path)) continue;
	const lines = text.split('\n');
	lines.forEach((line, i) => {
		if (/^\s*(\/\/|\*|\/\*)/.test(line) || line.includes('i18n-ignore')) return;
		for (const re of [UI_CALL, UI_PROP]) {
			re.lastIndex = 0;
			for (const m of line.matchAll(re)) {
				// A template literal: only the text outside ${…} counts (the rest of the line, as nested quotes cut the match).
				const value = m[2] === '`' ? outsidePlaceholders(line.slice(line.indexOf(m[0]) + m[0].indexOf('`'))) : m[3] ?? '';
				if (!/[A-Za-z]{2}/.test(value)) continue; // only placeholders and symbols
				if (re === UI_PROP && m[1] === 'name' && !/addCommand|name:\s*['"`][A-Z][a-z]+ /.test(line)) continue;
				if (/^[\w-]+$/.test(value) && value === value.toLowerCase()) continue; // ids and CSS classes
				offenders.push(`${path}:${i + 1}  ${value.slice(0, 50)}`);
			}
		}
	});
}
expect('no hard-coded interface text in main, progress, settings and modals', offenders.length === 0, `${offenders.length} left: ${offenders.slice(0, 10).join(' | ')}`);

console.log(failures ? `\n${failures} i18n check(s) FAILED` : '\nAll i18n checks passed.');
if (failures) process.exit(1);
