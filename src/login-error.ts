// One message for every sync that stops because a site refused a request with 401 (not logged
// in) or 403 (forbidden), whatever the site (#43). A 403 is not always the login (claude.ai and
// chatgpt.com also send it when Cloudflare blocks a request), so it says "usually", and points to
// the error log, where the site's own answer is kept.

/** The stop message for a 401 or 403 from `site` ("claude.ai", "ChatGPT", "Gemini", "AI Studio", "Lumo"). */
export function loginStopText(site: string, status: number): string {
	return `${site} refused the request (error ${status}). This is usually the login: select "Log out", then "Log in" for this account in the plugin settings. If the error stays, the Error logs tab in the plugin settings shows what ${site} answered.`;
}
