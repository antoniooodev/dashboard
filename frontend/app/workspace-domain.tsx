import { useEffect, useState } from "react";
import { ApiError, request } from "./model";
import { FreshLogin } from "./fresh-login";

type Domain = {
  hostname: string | null;
  challenge: string | null;
  verified_at: string | null;
  revision: number;
};

export function WorkspaceDomain({ workspace }: { workspace: string }) {
  const path = "platform/workspaces/" + workspace + "/domain";
  const [data, setData] = useState<Domain | null>(null);
  const [host, setHost] = useState("");
  const [problem, setProblem] = useState(0);
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState("");
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    request<Domain>(path, { signal: abort.signal }).then(
      (domain) => {
        if (!abort.signal.aborted) {
          setData(domain);
          setHost(domain.hostname ?? "");
          setBusy(false);
        }
      },
      (error) => {
        if (!abort.signal.aborted) {
          setProblem(error instanceof ApiError ? error.status : 500);
          setBusy(false);
        }
      },
    );
    return () => abort.abort();
  }, [path, generation]);

  async function save(mode: "register" | "verify" | "remove") {
    if (!data) return;
    setBusy(true);
    setProblem(0);
    setMessage("");
    try {
      const updated = await request<Domain>(
        path + (mode === "verify" ? "/verify" : ""),
        {
          method: mode === "verify" ? "POST" : "PUT",
          body: JSON.stringify({
            revision: data.revision,
            ...(mode !== "verify" && {
              hostname: mode === "remove" ? null : host.trim(),
            }),
          }),
        },
      );
      setData(updated);
      setHost(updated.hostname ?? "");
      setMessage(
        mode === "verify"
          ? "Proprietà del dominio verificata."
          : mode === "remove"
            ? "Dominio rimosso."
            : "Dominio salvato.",
      );
    } catch (error) {
      setProblem(error instanceof ApiError ? error.status : 500);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      className="settings-group"
      aria-labelledby="workspace-domain-heading"
    >
      <h3 id="workspace-domain-heading">Dominio personalizzato</h3>
      {data && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save("register");
          }}
        >
          <fieldset disabled={busy || problem === 428}>
            <legend>Indirizzo del workspace</legend>
            <label>
              Nome host
              <input
                required
                maxLength={253}
                value={host}
                onChange={(event) => setHost(event.target.value)}
                placeholder="forma.example.com"
              />
            </label>
            <button type="submit" className="secondary">
              Salva dominio
            </button>
            {data.hostname && (
              <button
                type="button"
                className="secondary"
                onClick={() => void save("remove")}
              >
                Rimuovi dominio
              </button>
            )}
          </fieldset>
        </form>
      )}
      {data?.hostname &&
        (data.verified_at ? (
          <p>{data.hostname} · Verificato</p>
        ) : (
          <>
            <p>
              Aggiungi il record DNS TXT <code>_forma.{data.hostname}</code> con
              valore <code>forma-domain={data.challenge}</code>.
            </p>
            <button
              type="button"
              className="secondary"
              disabled={busy || problem === 428}
              onClick={() => void save("verify")}
            >
              Verifica DNS
            </button>
          </>
        ))}
      {problem === 428 ? (
        <FreshLogin
          membership
          newTab
          confirmed={() => {
            setProblem(0);
            setGeneration((n) => n + 1);
          }}
        />
      ) : (
        problem !== 0 && (
          <p role="alert">
            {problem === 409
              ? "Verifica il record TXT, la disponibilità del dominio o ricarica la configurazione."
              : "Configurazione del dominio indisponibile."}
          </p>
        )
      )}
      <p role="status">{message}</p>
    </section>
  );
}
