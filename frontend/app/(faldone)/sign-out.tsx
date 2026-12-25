import { useState } from "react";
import { signOut } from "../sign-in";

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
        Esci
      </button>
      {problem && (
        <p className={className} role="alert">
          Disconnessione non riuscita. Riprova.
        </p>
      )}
    </>
  );
}
