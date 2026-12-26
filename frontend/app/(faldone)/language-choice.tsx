import { chooseLanguage } from "../language";
import { languages, type Language } from "../languages";
import { language, t } from "../text";
import { Icon } from "./icons";

/** Every language under its own name, so that anyone finds theirs. */
export const LanguageOptions = () =>
  Object.entries(languages).map(([code, name]) => (
    <option key={code} value={code} lang={code}>
      {name}
    </option>
  ));

/** The language of a page that has no profile behind it. */
export const LanguageChoice = ({ secret }: { secret?: string | null }) => (
  <label className="language-choice">
    <Icon name="globe" size={18} />
    <span className="visually-hidden">{t("Language")}</span>
    <select
      className="filter"
      value={language()}
      onChange={({ target }) =>
        chooseLanguage(target.value as Language, secret)
      }
    >
      <LanguageOptions />
    </select>
  </label>
);
