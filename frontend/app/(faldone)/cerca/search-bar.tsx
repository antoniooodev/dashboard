import { t } from "../../text";
import { Icon } from "../icons";

/** The field of the search, the same over a screen and on its own page. */
export function SearchBar({
  field,
  text,
  change,
  busy,
  close,
}: {
  field: React.RefObject<HTMLInputElement | null>;
  text: string;
  change: (text: string) => void;
  /** The answer to the typed text is on its way. */
  busy: boolean;
  close: () => void;
}) {
  return (
    <div className="search-bar" data-busy={busy || undefined}>
      <Icon name="search" size={22} />
      <input
        ref={field}
        type="text"
        role="searchbox"
        aria-label={t("Search or create")}
        placeholder={t("Search or create")}
        enterKeyHint="search"
        autoComplete="off"
        spellCheck={false}
        maxLength={160}
        value={text}
        onChange={({ target }) => change(target.value)}
      />
      <button
        type="button"
        className="square bare"
        aria-label={t("Close")}
        onClick={close}
      >
        <Icon name="close" />
      </button>
    </div>
  );
}
