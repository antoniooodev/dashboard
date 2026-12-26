import { useState } from "react";
import { t } from "../text";

/** Typed text is never replaced without asking when the server has news. */
export function useDraft<T extends { revision: number }>(latest: T) {
  const [base, setBase] = useState(latest);
  const [draft, setDraft] = useState(latest);
  const dirty =
    JSON.stringify({ ...draft, revision: 0 }) !==
    JSON.stringify({ ...base, revision: 0 });
  const outdated = latest.revision > base.revision;
  function adopt(next: T = latest) {
    setBase(next);
    setDraft(next);
  }
  if (outdated && !dirty) adopt();
  return { draft, setDraft, base, dirty, outdated, adopt };
}

export const Outdated = ({ adopt }: { adopt: () => void }) => (
  <p>
    <button type="button" className="link" onClick={adopt}>
      {t("Load the updated version and drop my changes")}
    </button>
  </p>
);
