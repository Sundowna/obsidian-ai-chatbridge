// The text of a chat's raw .json file. Google's rows are nested so deeply that indentation can
// make a huge chat many times longer, past the longest text JavaScript can hold (#180).

function textOf(chat: object, indent?: string): string | null {
	try {
		return JSON.stringify(chat, null, indent);
	} catch (e) {
		if (e instanceof RangeError) return null; // "Invalid string length"
		throw e;
	}
}

/** Indented as always; a chat too long for that without indentation; null = too long even so. */
export function rawJson(chat: object): string | null {
	return textOf(chat, '\t') ?? textOf(chat);
}
