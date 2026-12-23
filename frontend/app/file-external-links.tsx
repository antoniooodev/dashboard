import { useEffect, useState } from "react";
import { ApiError, request } from "./model";
import { PopoverButton } from "./menu";
import { FreshLogin } from "./project-team";

type Link = { id: string; expires_at: string };
const expiry = new Intl.DateTimeFormat("it-IT", {
  dateStyle: "short",
  timeStyle: "short",
});

export function FileExternalLinks({
  path,
  name,
  disabled,
  expire,
}: {
  path: string;
  name: string;
  disabled: boolean;
  expire: () => void;
}) {
  return (
    <PopoverButton
      label={"Link esterni di " + name}
      disabled={disabled}
      placement="bottom-end"
      content={() => <Links path={path + "/external-links"} expire={expire} />}
    >
      Link esterni<span className="visually-hidden"> di {name}</span>
    </PopoverButton>
  );
}

function Links({ path, expire }: { path: string; expire: () => void }) {
  const [links, setLinks] = useState<Link[] | null>(null);
  const [created, setCreated] = useState<(Link & { url: string }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState<{ id: string; revoke: boolean } | null>(
    null,
  );
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    request<{ items: Link[] }>(path, { signal: controller.signal }).then(
      ({ items }) => {
        if (!controller.signal.aborted) setLinks(items);
      },
      (reason) => {
        if (controller.signal.aborted) return;
        if (reason instanceof ApiError && reason.status === 401) expire();
        else setError("Link esterni non disponibili.");
      },
    );
    return () => controller.abort();
  }, [path, expire, refresh]);

  async function change(id: string, revoke: boolean) {
    setBusy(true);
    setError("");
    setNotice("");
    setFresh(null);
    try {
      if (revoke) {
        await request(path + "/" + id, { method: "DELETE" });
        setCreated((previous) => (previous?.id === id ? null : previous));
        setNotice("Link revocato.");
      } else {
        const result = await request<Link & { url?: string }>(path + "/" + id, {
          method: "PUT",
          body: JSON.stringify({ minutes: 60 }),
        });
        if (result.url)
          setCreated({
            ...result,
            url: new URL(result.url, location.origin).href,
          });
        else
          setNotice(
            "Il link è già stato creato. Puoi revocarlo e crearne un altro.",
          );
      }
      setRefresh((value) => value + 1);
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 401) expire();
      else if (reason instanceof ApiError && reason.status === 428)
        setFresh({ id, revoke });
      else setError("Impossibile aggiornare il link esterno.");
    } finally {
      setBusy(false);
    }
  }

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setNotice("Link copiato.");
    } catch {
      setNotice("Seleziona il link per copiarlo.");
    }
  }

  return (
    <section aria-label="Condivisione esterna">
      <button
        type="button"
        className="primary"
        disabled={busy || links === null}
        onClick={() => void change(crypto.randomUUID(), false)}
      >
        Crea link valido per un’ora
      </button>
      {created && (
        <div>
          <label>
            Link temporaneo
            <input
              value={created.url}
              readOnly
              onFocus={(event) => event.target.select()}
            />
          </label>
          <button
            type="button"
            className="secondary"
            onClick={() => void copy(created.url)}
          >
            Copia link
          </button>
        </div>
      )}
      {links?.length === 0 && <p>Nessun link attivo.</p>}
      {links && links.length > 0 && (
        <ul className="list">
          {links.map((link) => (
            <li className="settings-row" key={link.id}>
              <span>
                Scade il{" "}
                <time dateTime={link.expires_at}>
                  {expiry.format(new Date(link.expires_at))}
                </time>
              </span>
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => void change(link.id, true)}
              >
                Revoca link
              </button>
            </li>
          ))}
        </ul>
      )}
      {fresh && (
        <>
          <FreshLogin
            membership
            newTab
            description="Conferma l’accesso per completare la modifica del link."
            confirmed={() => void change(fresh.id, fresh.revoke)}
          />
          <button
            type="button"
            className="secondary"
            onClick={() => void change(fresh.id, fresh.revoke)}
          >
            Riprova dopo la conferma
          </button>
        </>
      )}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
