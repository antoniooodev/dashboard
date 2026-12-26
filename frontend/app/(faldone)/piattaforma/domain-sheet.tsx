import { useState } from "react";
import { request } from "../../model";
import { Confirm } from "../amministrazione/parts";
import { useResource, useScreen } from "../workspace";
import { News, useChange, useField } from "./parts";
import { SubjectSheet } from "./subject-sheet";

interface Domain {
  hostname: string | null;
  challenge: string | null;
  verified_at: string | null;
  revision: number;
}

export function DomainSheet({ workspace }: { workspace: string }) {
  const { revision } = useScreen();
  const path = `platform/workspaces/${workspace}/domain`;
  const resource = useResource<Domain>(path, revision);
  return (
    <SubjectSheet
      title="Dominio"
      object="globe"
      workspace={workspace}
      resource={resource}
    >
      {(domain) => <DomainForm path={path} domain={domain} />}
    </SubjectSheet>
  );
}

function DomainForm({ path, domain }: { path: string; domain: Domain }) {
  const change = useChange({
    400: "Scrivi un indirizzo completo, per esempio lavoro.esempio.it.",
    409: "Questo dominio è già in uso, oppure la configurazione è cambiata nel frattempo.",
  });
  const verification = useChange({
    409: "Non trovo ancora il record. Dopo averlo aggiunto può servire qualche ora.",
  });
  const field = useField(domain.hostname ?? "");
  const [removing, setRemoving] = useState(false);
  const typed = field.value.trim().toLowerCase();
  const save = (hostname: string | null, message: string) =>
    change
      .save(
        () =>
          request<Domain>(path, {
            method: "PUT",
            body: JSON.stringify({ hostname, revision: domain.revision }),
          }),
        message,
      )
      .then((saved) => {
        if (!saved) return;
        verification.clear();
        field.reset();
        setRemoving(false);
      });
  return (
    <>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save(typed, "Dominio salvato. Ora dimostra che è tuo.");
        }}
      >
        <div className="with-button">
          <label className="field">
            Dominio
            <input
              className="input"
              required
              maxLength={253}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="lavoro.esempio.it"
              value={field.value}
              onChange={({ target }) => field.change(target.value)}
            />
          </label>
          <button
            className="button"
            disabled={change.busy || !typed || typed === domain.hostname}
          >
            Salva il dominio
          </button>
        </div>
        {field.news && (
          <News value={domain.hostname ?? "Nessuno"} adopt={field.reset} />
        )}
        {change.feedback}
      </form>
      {domain.hostname && (
        <section>
          <h3>{domain.verified_at ? "Verificato" : "Da verificare"}</h3>
          {domain.verified_at ? (
            <p>Hai dimostrato che {domain.hostname} è tuo.</p>
          ) : (
            <>
              <p>Aggiungi questo record TXT dove gestisci il dominio.</p>
              <dl className="facts dns-record">
                <dt>Nome</dt>
                <dd>
                  <code>_forma.{domain.hostname}</code>
                </dd>
                <dt>Valore</dt>
                <dd>
                  <code>forma-domain={domain.challenge}</code>
                </dd>
              </dl>
            </>
          )}
          {verification.feedback}
          {removing ? (
            <Confirm
              label={`Togli ${domain.hostname}?`}
              effect="Non si potrà più entrare da questo indirizzo. Per rimetterlo servirà una nuova verifica."
              action="Togli il dominio"
              busy={change.busy}
              confirm={() => void save(null, "Dominio tolto.")}
              cancel={() => setRemoving(false)}
            />
          ) : (
            <div className="actions">
              {!domain.verified_at && (
                <button
                  type="button"
                  className="button primary"
                  disabled={verification.busy}
                  onClick={() =>
                    void verification.save(
                      () =>
                        request(path + "/verify", {
                          method: "POST",
                          body: JSON.stringify({ revision: domain.revision }),
                        }),
                      "Dominio verificato.",
                    )
                  }
                >
                  Verifica il record
                </button>
              )}
              <button
                type="button"
                className="button"
                onClick={() => setRemoving(true)}
              >
                Togli il dominio
              </button>
            </div>
          )}
        </section>
      )}
    </>
  );
}
