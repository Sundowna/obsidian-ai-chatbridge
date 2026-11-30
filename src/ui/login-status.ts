// The first words of an account's login row: what the login window holds, and whether the site took it.
import { t } from '../i18n';

/** "Logged in.", "Not logged in…", or that the site refused the stored login at the last try (#43). */
export function loginStatusText(stored: boolean, refused: boolean, site: string): string {
	const logIn = t('settings.web.login.logIn');
	if (!stored) return t('settings.web.login.notLoggedIn', { button: logIn, site });
	if (refused) return t('settings.web.login.refused', { site, logOut: t('settings.web.login.logOut'), logIn });
	return t('settings.web.login.loggedIn');
}
