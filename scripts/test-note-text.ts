// Chat text shown as written (src/note-text.ts): every rule, with the cases that must not change.
// Run: npm run test:note-text

import { jsonBlock, noteText, shiftHeadings } from '../src/note-text';

let failures = 0;
function expect(label: string, ok: boolean, detail = '') {
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
	if (!ok) failures++;
}
function same(label: string, input: string, want: string, run = noteText) {
	const got = run(input);
	expect(`text as written: ${label}`, got === want, got === want ? '' : `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
}

// --- HTML-like tags --------------------------------------------------------------------------
same('<tag> shown, not read as HTML', 'Use <div class="x"> here', 'Use \\<div class="x"> here');
same('closing tag and comment', '</span> and <!-- note -->', '\\</span> and \\<!-- note -->');
same('<? and <Word>', 'a <?php and <Component/>', 'a \\<?php and \\<Component/>');
same('a < b and <- arrow untouched', 'if a < b then <- go', 'if a < b then <- go');
same('autolink kept', 'see <https://example.com/a?b=1>', 'see <https://example.com/a?b=1>');
same('<br> in a table kept', '| a<br>b | c |', '| a<br>b | c |');
same('already escaped tag kept', 'a \\<div>', 'a \\<div>');

// --- wiki links, tags, comments --------------------------------------------------------------
same('[[x]] shown as written', 'Write [[Note]] here', 'Write \\[\\[Note]] here');
same('#word not a tag', 'colour #F7AC3B and #main', 'colour \\#F7AC3B and \\#main');
same('#word at line start', '#hashtag first', '\\#hashtag first');
same('#word after (', '(#id) ok', '(\\#id) ok');
same('# in the middle of a word or address kept', 'C# and a#b and page#top', 'C# and a#b and page#top');
same('%% … %% shown', 'a %% hidden %% b', 'a \\%\\% hidden \\%\\% b');
same('== … == not a highlight', 'if a == b and c == d', 'if a \\=\\= b and c \\=\\= d');
same('=== BEGIN … === not a highlight', '=== BEGIN COMMENT 3a3a ===', '\\=\\== BEGIN COMMENT 3a3a \\=\\==');
same('== in inline code and math kept', '`a == b` and $x == y$', '`a == b` and $x == y$');
same('setext === still a heading', 'Title\n===', '### Title');

// --- dollar signs and math -------------------------------------------------------------------
same('lone $ amounts', 'It costs $5 and $10.', 'It costs \\$5 and \\$10.');
same('$ across lines of one paragraph', 'From $5\nto $10', 'From \\$5\nto \\$10');
same('$x^2+1$ stays math', 'so $x^2+1$ holds', 'so $x^2+1$ holds');
same('one-letter math stays', 'let $x$ be', 'let $x$ be');
same('\\frac stays math', '$\\frac{a}{b}$', '$\\frac{a}{b}$');
same('plain words between $ are not math', '$5 and $6', '\\$5 and \\$6');
same('shell variables are not math', 'run $HOME_DIR/$USER now', 'run \\$HOME_DIR/\\$USER now');
same('${VAR} is not math', 'use ${A}${B}', 'use \\${A}\\${B}');
same('single-line $$ block kept', '$$a^2 + b^2$$', '$$a^2 + b^2$$');
same('$$ block lines kept', 'Before\n$$\n$5 + x_1\n$$\nAfter $3', 'Before\n$$\n$5 + x_1\n$$\nAfter \\$3');
same('already escaped \\$ kept', 'price \\$5', 'price \\$5');
same('\\( \\) becomes $ $', 'area \\( \\pi r^2 \\) here', 'area $\\pi r^2$ here');
same('\\[ \\] inline becomes $$ $$', 'so \\[ E = mc^2 \\] ok', 'so $$E = mc^2$$ ok');
same('\\[ \\] block becomes $$ block', '\\[\n\\int_0^1 x\\,dx\n\\]', '$$\n\\int_0^1 x\\,dx\n$$');

// --- code is never touched -------------------------------------------------------------------
same('inline code kept', 'use `<div>` and `$x` and `#id` and `[[a]]`', 'use `<div>` and `$x` and `#id` and `[[a]]`');
same('double-backtick code kept', 'see ``a ` <b>`` and <i>', 'see ``a ` <b>`` and \\<i>');
same('unclosed backtick is text', 'a ` <b>', 'a ` \\<b>');
same('fenced code kept', '```html\n<div>#x $5 [[a]]\n# not a heading\n```\n<p>', '```html\n<div>#x $5 [[a]]\n# not a heading\n```\n\\<p>');
same('tilde fence kept', '~~~\n$a $b\n~~~', '~~~\n$a $b\n~~~');
same('longer closing fence needed', '````\n```\n<a>\n````\n<b>', '````\n```\n<a>\n````\n\\<b>');
same('indented fence in a list kept', '- item\n\n    ```\n    <x>\n    ```', '- item\n\n    ```\n    <x>\n    ```');
same('fence in a quote kept', '> ```\n> <x> $1\n> ```', '> ```\n> <x> $1\n> ```');
same('indented code kept', 'Text\n\n    <div> $5\n    # x\n\nAfter <b>', 'Text\n\n    <div> $5\n    # x\n\nAfter \\<b>');
same('indented list text is not code', '- one\n\n    more <b>', '- one\n\n    more \\<b>');
same('paragraph continuation is not code', 'line one\n    line <b>', 'line one\n    line \\<b>');

// --- links ---------------------------------------------------------------------------------
same('link target kept', '[a #b](https://x.com/$y#z)', '[a \\#b](https://x.com/$y#z)');
same('link with <target> kept', '[a](<https://x.com/a b>)', '[a](<https://x.com/a b>)');
same('bare address kept', 'go to https://x.com/a$b#c now', 'go to https://x.com/a$b#c now');

// --- headings ------------------------------------------------------------------------------
same('# becomes ###', '# Title', '### Title');
same('## becomes ####', '## Part', '#### Part');
same('##### and ###### stop at ######', '##### A\n###### B', '###### A\n###### B');
same('heading text escaped', '# A <b> #tag', '### A \\<b> \\#tag');
same('closing #s kept', '## A ##', '#### A ##');
same('empty heading', '#', '###');
same('#word is not a heading', '#Title', '\\#Title');
same('setext = becomes ###', 'Title\n=====', '### Title');
same('setext - becomes ####', 'Part\n---', '#### Part');
same('setext of two lines joins them', 'one\ntwo\n---', '#### one two');
same('--- after a blank is a rule', 'Text\n\n---', 'Text\n\n---');
same('--- after a list is a rule', '- a\n---', '- a\n---');
same('--- after a table is a rule', '| a |\n---', '| a |\n---');
same('heading inside a quote untouched', '> # A', '> # A');
same('CRLF read as LF', '# A\r\nb', '### A\nb');

// --- options -------------------------------------------------------------------------------
{
	const got = noteText('a <Image src="x"/> b <c>', { keep: [/<Image\b[^>]*\/?>/g] });
	expect('text as written: keep leaves a pattern alone', got === 'a <Image src="x"/> b \\<c>', got);
	const marker = '\uE000IMG:image:1\uE000';
	expect('text as written: markers kept', noteText(`x ${marker} $1`, { keep: [/\uE000IMG:([^\uE000]+)\uE000/g] }) === `x ${marker} \\$1`);
}

// --- shiftHeadings (ChatGPT layouts) ------------------------------------------------------
same('shiftHeadings: only headings move', '# A <b> $5\n\ntext <i>', '### A <b> $5\n\ntext <i>', shiftHeadings);
same('shiftHeadings: HTML block untouched', '<div class="x">\n# not\n</div>\n\n# Yes', '<div class="x">\n# not\n</div>\n\n### Yes', shiftHeadings);
same('shiftHeadings: code untouched', '```\n# x\n```', '```\n# x\n```', shiftHeadings);
same('shiftHeadings: HTML line above --- is no heading', '<div>a</div>\n---', '<div>a</div>\n---', shiftHeadings);

// --- jsonBlock (Hermes) -------------------------------------------------------------------
expect('json block: object fenced', jsonBlock('{"a": "<b>"}') === '```json\n{"a": "<b>"}\n```');
expect('json block: array fenced', jsonBlock(' [1, 2] ') === '```json\n[1, 2]\n```');
expect('json block: longer fence than backticks inside', jsonBlock('{"a": "````"}') === '`````json\n{"a": "````"}\n`````');
expect('json block: text is not JSON', jsonBlock('{not json}') === null && jsonBlock('hello') === null && jsonBlock('"str"') === null);

if (failures) {
	console.log(`\n${failures} failure(s)`);
	process.exit(1);
}
console.log('\nAll note-text checks passed.');
