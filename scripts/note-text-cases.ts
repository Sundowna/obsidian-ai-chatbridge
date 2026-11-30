// One chat text with every trap note-text.ts handles, and what a note must show for it.
// Each provider's test renders it through its own transcript code and runs these checks.

export const TRAP_TEXT = [
	'# Plan',
	'Use <div class="box"> and [[Not a note]] with colour #F7AC3B and %% hidden %%.',
	'=== BEGIN COMMENT ===',
	'It costs $5',
	'or $10 a month.',
	'Math $x^2+1$ stays.',
	'```js',
	'const a = "<b>" + $5; // #id [[x]]',
	'```',
].join('\n');

/** [label, ok] per thing a person would see in the note. */
export function trapChecks(md: string): [string, boolean][] {
	return [
		['heading two levels down', md.includes('\n### Plan') && !/\n#{1,2} Plan/.test(md)],
		['<tag> shown as written', md.includes('Use \\<div class="box">')],
		['[[x]] not a link', md.includes('\\[\\[Not a note]]')],
		['#word not a tag', md.includes('colour \\#F7AC3B')],
		['%% … %% not hidden', md.includes('\\%\\% hidden \\%\\%')],
		['== … == not a highlight', md.includes('\\=\\== BEGIN COMMENT \\=\\==')],
		['$ amounts do not pair into math', md.includes('costs \\$5') && md.includes('or \\$10 a month')],
		['real math kept', md.includes('Math $x^2+1$ stays.')],
		['code block untouched', md.includes('```js\nconst a = "<b>" + $5; // #id [[x]]\n```')],
	];
}
