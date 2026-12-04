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
		empty: () => void (el.children as unknown[]).splice(0),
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
	/** A dropdown that keeps its options and answers like Obsidian's: a test picks with `choose`. */
	dropdown: { options: Record<string, string>; value: string; choose: (v: string) => void } | null = null;
	addDropdown(cb: (d: unknown) => void) {
		let changed: (v: string) => unknown = () => undefined;
		const dd = { options: {} as Record<string, string>, value: '', choose: (v: string) => { dd.value = v; changed(v); } };
		const d = {
			addOption(v: string, label: string) { dd.options[v] = label; return d; },
			setValue(v: string) { dd.value = v; return d; },
			onChange(f: (v: string) => unknown) { changed = f; return d; },
		};
		cb(d);
		this.dropdown = dd;
		return this;
	}
	// Rows a panel draws that no test reads (added by audit 2026-12-04 so a whole panel can be drawn).
	addToggle(cb: (c: unknown) => void) { cb(chain()); return this; }
	addText(cb: (c: unknown) => void) { cb(chain()); return this; }
	addTextArea(cb: (c: unknown) => void) { cb(chain()); return this; }
	addExtraButton(cb: (c: unknown) => void) { cb(chain()); return this; }
	addSlider(cb: (c: unknown) => void) { cb(chain()); return this; }
	addComponent(_cb: unknown) { return this; }
	setClass() { return this; }
	setDisabled() { return this; }
}
/** Anything called on it, or read from it, gives itself back: a component no test looks at. */
function chain(): unknown {
	const p: unknown = new Proxy(function () { /* callable */ }, {
		get: (_t, k) => (k === 'then' || typeof k === 'symbol' ? undefined : p),
		apply: () => p,
	});
	return p;
}
export class Modal {
	app: unknown;
	titleEl = fakeEl();
	contentEl = fakeEl();
	opened = false;
	constructor(app?: unknown) { this.app = app; }
	open() { this.opened = true; (this as unknown as { onOpen?: () => void }).onOpen?.(); }
	close() { this.opened = false; (this as unknown as { onClose?: () => void }).onClose?.(); }
}
export class SuggestModal {}
/** A text box a test can type into: `type` sets the value, as a person would. */
export class TextComponent {
	inputEl = fakeEl();
	private value = '';
	static made: TextComponent[] = [];
	constructor(_el?: unknown) { TextComponent.made.push(this); (this.inputEl as Record<string, unknown>).focus = () => undefined; }
	setPlaceholder() { return this; }
	setValue(v: string) { this.value = v; return this; }
	getValue() { return this.value; }
}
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
