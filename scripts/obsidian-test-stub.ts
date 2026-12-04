export class TFile {
	constructor(public path: string, public stat: { size: number }) {}
}

export class TFolder {
	children: (TFile | TFolder)[] = [];
	constructor(public path: string) {}
}

export class PluginSettingTab {}
export class Plugin {}
export class FileSystemAdapter {}
export class AbstractInputSuggest {}
export class Notice {
	hide() {}
}
export class SecretComponent {}
/** A stand-in element with the few Obsidian helpers the settings rows use. */
export function fakeEl(): Record<string, unknown> {
	const classes = new Set<string>();
	let text = '';
	const el: Record<string, unknown> = {
		isConnected: true,
		dataset: {},
		disabled: false,
		children: [] as unknown[],
		addClass: (c: string) => void classes.add(c),
		removeClass: (c: string) => void classes.delete(c),
		hasClass: (c: string) => classes.has(c),
		toggleClass: (c: string, on: boolean) => void (on ? classes.add(c) : classes.delete(c)),
		setText: (t: string) => void (text = t),
		getText: () => text,
		setAttr: () => undefined,
		removeAttribute: () => undefined,
		addEventListener: () => undefined,
		createDiv: (o?: { text?: string }) => child(o),
		createSpan: (o?: { text?: string }) => child(o),
		createEl: (_tag?: string, o?: { text?: string }) => child(o),
	};
	/** A child element, kept in `children` with its text so a test can read what a row shows. */
	function child(o?: { text?: string }): Record<string, unknown> {
		const c = fakeEl();
		if (o?.text) (c.setText as (t: string) => void)(o.text);
		(el.children as unknown[]).push(c);
		return c;
	}
	return el;
}

/** A stand-in settings row: keeps its name, description and buttons so a test can read them. */
export class Setting {
	name = '';
	desc = '';
	buttons: { text: string; cta: boolean; click?: () => unknown }[] = [];
	settingEl = fakeEl();
	infoEl = fakeEl();
	nameEl = fakeEl();
	descEl = fakeEl();
	/** Every row made so far, newest last, so a test can read the one a panel just drew. */
	static made: Setting[] = [];
	constructor(_el?: unknown) { Setting.made.push(this); }
	setName(n: string) { this.name = n; return this; }
	setDesc(d: string) { this.desc = d; return this; }
	setHeading() { return this; }
	addButton(cb: (b: unknown) => void) {
		const entry: { text: string; cta: boolean; click?: () => unknown } = { text: '', cta: false };
		const buttonEl = fakeEl();
		const b = {
			buttonEl,
			setButtonText(t: string) { entry.text = t; (buttonEl as { getText: () => string }).getText = () => t; return b; },
			setCta() { entry.cta = true; (buttonEl.addClass as (c: string) => void)('mod-cta'); return b; },
			setTooltip() { return b; },
			onClick(f: () => unknown) { entry.click = f; return b; },
		};
		cb(b);
		this.buttons.push(entry);
		return this;
	}
}
export class Modal {}
export class SuggestModal {}
export class TextComponent {}
export class DropdownComponent {}
export const setIcon = () => undefined;
export const normalizePath = (path: string) => path.replace(/\\/g, '/');
/** A test may answer requests itself; without it every request fails. */
export const testHooks: { requestUrl: null | ((r: { url: string; method?: string }) => Promise<unknown>) } = { requestUrl: null };
export async function requestUrl(r: { url: string; method?: string }): Promise<unknown> {
	if (testHooks.requestUrl) return testHooks.requestUrl(r);
	throw new Error('Network requests are forbidden in this test.');
}
export const getLinkpath = (linktext: string) => linktext.split('#')[0] ?? linktext;
export const Platform = { isMobile: false, isDesktop: true, isAndroidApp: false, isIosApp: false, isTablet: false };
export const apiVersion = 'test';
/** Obsidian's interface language; a test may change it. */
export const testLanguage = { code: 'en' };
export const getLanguage = () => testLanguage.code;
