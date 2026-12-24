import { useRef, useState } from "react";
import { request } from "../../model";
import { Outdated, useDraft } from "../draft";
import { Problem } from "../sheet";
import { useResource, useScreen } from "../workspace";
import { useChange } from "./parts";
import { SubjectSheet } from "./subject-sheet";

interface Look {
  palette: "iris" | "blue" | "teal" | null;
  monogram: string | null;
  revision: number;
}

export function LookSheet({ workspace }: { workspace: string }) {
  const { revision } = useScreen();
  const path = `platform/workspaces/${workspace}/branding`;
  const look = useResource<Look>(path, revision);
  const logo = useResource<Logo>(path + "/logo", revision);
  return (
    <SubjectSheet title="Aspetto" workspace={workspace} resource={look}>
      {(data) => (
        <>
          <LookForm path={path} look={data} />
          {logo.data && <LogoForm path={path + "/logo"} logo={logo.data} />}
        </>
      )}
    </SubjectSheet>
  );
}

function LookForm({ path, look }: { path: string; look: Look }) {
  const change = useChange();
  const { draft, setDraft, base, dirty, outdated, adopt } = useDraft(look);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void change
          .save(
            () =>
              request<Look>(path, {
                method: "PUT",
                body: JSON.stringify({
                  palette: draft.palette,
                  monogram: draft.monogram,
                  revision: base.revision,
                }),
              }),
            "Aspetto salvato.",
          )
          .then((saved) => saved && adopt(saved.value));
      }}
    >
      <label className="field">
        Sigla
        <input
          className="input"
          maxLength={3}
          pattern="[A-Z0-9]{1,3}"
          autoComplete="off"
          aria-describedby="monogram-help"
          value={draft.monogram ?? ""}
          onChange={({ target }) =>
            setDraft({
              ...draft,
              monogram: target.value.toUpperCase() || null,
            })
          }
        />
      </label>
      <p className="quiet" id="monogram-help">
        Fino a tre lettere o cifre. Senza sigla si usano le iniziali del nome.
      </p>
      <label className="field">
        Colore
        <select
          className="input"
          aria-describedby="palette-help"
          value={draft.palette ?? ""}
          onChange={({ target }) =>
            setDraft({
              ...draft,
              palette: (target.value || null) as Look["palette"],
            })
          }
        >
          <option value="">Predefinito</option>
          <option value="iris">Iris</option>
          <option value="blue">Blu</option>
          <option value="teal">Verde petrolio</option>
        </select>
      </label>
      <p className="quiet" id="palette-help">
        Vale solo nell’interfaccia precedente: qui il colore indica i progetti.
      </p>
      {change.feedback}
      {outdated && <Outdated adopt={() => adopt()} />}
      <div className="actions">
        <button className="button primary" disabled={change.busy || !dirty}>
          Salva
        </button>
      </div>
    </form>
  );
}

interface Logo {
  revision: number;
  has_logo: boolean;
}
const readPng = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1]);
    reader.onerror = () => reject(new Error("Cannot read the logo."));
    reader.readAsDataURL(file);
  });

function LogoForm({ path, logo }: { path: string; logo: Logo }) {
  const change = useChange({
    400: "Scegli un’immagine PNG valida, di 512 × 512 pixel al massimo.",
    503: "Il controllo antivirus non è disponibile, quindi il logo non è stato caricato. Riprova più tardi.",
  });
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const large = file !== null && (file.size < 1 || file.size > 65536);
  async function save(next: File | null) {
    const saved = await change.save(
      async () =>
        request<Logo>(path, {
          method: "PUT",
          body: JSON.stringify({
            revision: logo.revision,
            png: next && (await readPng(next)),
          }),
        }),
      next ? "Logo caricato." : "Logo tolto.",
    );
    if (!saved) return;
    if (input.current) input.current.value = "";
    setFile(null);
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (file && !large) void save(file);
      }}
    >
      <label className="field">
        {logo.has_logo ? "Cambia il logo" : "Logo"}
        <input
          ref={input}
          className="input"
          type="file"
          accept=".png,image/png"
          onChange={({ target }) => {
            change.clear();
            setFile(target.files?.[0] ?? null);
          }}
        />
      </label>
      <p className="quiet">
        PNG fino a 512 × 512 pixel e 64 KB. Lo vede chi fa parte del workspace.
      </p>
      <Problem>
        {large ? "Il file supera 64 KB. Scegline uno più piccolo." : ""}
      </Problem>
      {change.feedback}
      <div className="actions">
        <button className="button" disabled={change.busy || !file || large}>
          Carica il logo
        </button>
        {logo.has_logo && (
          <button
            type="button"
            className="button quiet-button"
            disabled={change.busy}
            onClick={() => void save(null)}
          >
            Togli il logo
          </button>
        )}
      </div>
    </form>
  );
}
