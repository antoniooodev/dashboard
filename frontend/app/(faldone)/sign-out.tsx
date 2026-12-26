import { useState } from "react";
import { signOut } from "../sign-in";
import { t } from "../text";

export function SignOut({ className }: { className: string }) {
  const [problem, setProblem] = useState(false);
  return (
    <>
      <button
        type="button"
        className={className}
        onClick={() => {
          setProblem(false);
          signOut().catch(() => setProblem(true));
        }}
      >
        {t("Sign out")}
      </button>
      {problem && (
        <p className="problem" role="alert">
          {t("Couldn’t sign out. Try again.")}
        </p>
      )}
    </>
  );
}
