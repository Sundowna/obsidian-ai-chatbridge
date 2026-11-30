// Every locale file the plugin ships. A new language: add its JSON file here (code as Obsidian
// names it, e.g. de, pt-BR, zh-TW). `npm run test:i18n` fails when a file is not listed.
// All languages except English were machine-translated (2026-11-30); corrections come through Weblate.

import en from './en.json';
import cs from './cs.json';
import da from './da.json';
import de from './de.json';
import es from './es.json';
import fi from './fi.json';
import fr from './fr.json';
import hu from './hu.json';
import ja from './ja.json';
import no from './no.json';
import pl from './pl.json';
import pt from './pt.json';
import ptBR from './pt-BR.json';
import ro from './ro.json';
import ru from './ru.json';
import sk from './sk.json';
import sv from './sv.json';
import uk from './uk.json';
import zh from './zh.json';
import zhTW from './zh-TW.json';

export const LOCALES: Record<string, Record<string, string>> = {
	en,
	cs,
	da,
	de,
	es,
	fi,
	fr,
	hu,
	ja,
	no,
	pl,
	pt,
	'pt-BR': ptBR,
	ro,
	ru,
	sk,
	sv,
	uk,
	zh,
	'zh-TW': zhTW,
};
