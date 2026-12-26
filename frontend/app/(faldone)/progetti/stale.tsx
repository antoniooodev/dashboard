import { t } from "../../text";
export function Stale({ retry }: { retry: () => void }) {
  return (
    <p className="problem" role="alert">
      {t("The data may not be up to date.")}{" "}
      <button type="button" className="link" onClick={retry}>
        {t("Try again")}
      </button>
    </p>
  );
}
