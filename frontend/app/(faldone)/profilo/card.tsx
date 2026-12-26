import { useRef, useState } from "react";
import { request } from "../../model";
import { squarePhoto } from "../../photo-receipt";
import { AreaObject } from "../art";
import { SectionStatus } from "../amministrazione/parts";
import { Outdated, useDraft } from "../draft";
import { Face } from "../person";
import { AreaSection } from "../places";
import { Problem } from "../sheet";
import { useAction, useResource, useWorkspace } from "../workspace";

interface OwnCard {
  title: string;
  about: string;
  photo: number | null;
  version: number;
}
const conflict =
  "Nel frattempo il profilo è cambiato da un’altra parte. Non ho salvato.";

/** What colleagues read when they open this person. */
export function CardSection() {
  const { revision } = useWorkspace();
  const { data, error, retry } = useResource<OwnCard>("me/card", revision);
  return (
    <AreaSection
      object="profile"
      title="Il tuo profilo"
      summary="Lo vedono le persone dei tuoi workspace. Gli ospiti esterni no."
    >
      {data ? (
        <CardForm card={data} />
      ) : (
        <SectionStatus error={error} retry={retry} />
      )}
    </AreaSection>
  );
}

function CardForm({ card }: { card: OwnCard }) {
  const { id: workspace, profile, refresh, open } = useWorkspace();
  const { run, busy, problem } = useAction(refresh);
  const picture = useAction(refresh);
  const [done, setDone] = useState("");
  const [unreadable, setUnreadable] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const { draft, setDraft, base, dirty, outdated, adopt } = useDraft({
    revision: card.version,
    title: card.title,
    about: card.about,
  });
  const stored = (saved: OwnCard) => ({
    revision: saved.version,
    title: saved.title,
    about: saved.about,
  });
  async function save() {
    setDone("");
    const saved = await run(
      () =>
        request<OwnCard>("me/card", {
          method: "PUT",
          body: JSON.stringify({
            title: draft.title,
            about: draft.about,
            version: base.revision,
          }),
        }),
      { 409: conflict },
    );
    if (!saved) return;
    adopt(stored(saved.value));
    setDone("Salvato.");
  }
  async function changePhoto(png: string | null) {
    setDone("");
    const saved = await picture.run(
      () =>
        request<OwnCard>("me/photo", {
          method: "PUT",
          body: JSON.stringify({ png, version: card.version }),
        }),
      {
        400: "Questa immagine non si può usare. Provane un’altra.",
        409: conflict,
        503: "Il controllo antivirus non è attivo, quindi per ora la foto non si può cambiare.",
      },
    );
    if (!saved) return;
    // The photo moves the revision, but the text being typed stays.
    if (base.revision === card.version) {
      adopt(stored(saved.value));
      if (dirty) setDraft({ ...draft, revision: saved.value.version });
    }
    setDone(png ? "Foto aggiornata." : "Foto tolta.");
  }
  async function choose(photo: File | undefined) {
    if (!photo) return;
    setUnreadable(false);
    const png = await squarePhoto(photo);
    if (png) await changePhoto(png);
    else setUnreadable(true);
  }
  const place = profile.workspaces.find(({ id }) => id === workspace)?.name;
  return (
    <div className="own-card">
      <section className="badge night" aria-label="Foto">
        {card.photo === null ? (
          <AreaObject name="profile" />
        ) : (
          <Face
            person={{
              id: profile.account_id,
              name: profile.name,
              photo: card.photo,
            }}
            workspace={workspace}
          />
        )}
        <strong>{profile.name}</strong>
        <span className="quiet">
          {[draft.title.trim(), place].filter(Boolean).join(", ")}
        </span>
        <div>
          <div className="actions">
            <button
              type="button"
              className="button"
              disabled={picture.busy}
              onClick={() => file.current?.click()}
            >
              {card.photo === null ? "Aggiungi una foto" : "Cambia foto"}
            </button>
            <button
              type="button"
              className="button"
              data-opens="figure:"
              onClick={() => open("figure:")}
            >
              Scegli una figura
            </button>
            {card.photo !== null && (
              <button
                type="button"
                className="button"
                disabled={picture.busy}
                onClick={() => void changePhoto(null)}
              >
                Togli la foto
              </button>
            )}
          </div>
          <input
            ref={file}
            type="file"
            accept="image/*"
            className="visually-hidden"
            tabIndex={-1}
            aria-label="Foto del profilo"
            onChange={({ target }) => {
              const photo = target.files?.[0];
              target.value = "";
              void choose(photo);
            }}
          />
          <p className="quiet">
            La ritaglio al centro e tolgo i dati nascosti, come il luogo.
          </p>
          <Problem>
            {unreadable
              ? "Non riesco a leggere questa immagine. Provane un’altra."
              : picture.problem}
          </Problem>
        </div>
      </section>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <label className="field">
          Di che cosa ti occupi
          <input
            className="input"
            maxLength={80}
            autoComplete="organization-title"
            placeholder="Per esempio: designer"
            value={draft.title}
            onChange={({ target }) => {
              setDone("");
              setDraft({ ...draft, title: target.value });
            }}
          />
        </label>
        <label className="field">
          Qualcosa su di te
          <textarea
            className="input"
            rows={3}
            maxLength={280}
            placeholder="Per esempio: quando trovarti, per che cosa cercarti"
            value={draft.about}
            onChange={({ target }) => {
              setDone("");
              setDraft({ ...draft, about: target.value });
            }}
          />
        </label>
        <Problem>{problem}</Problem>
        {outdated && <Outdated adopt={() => adopt()} />}
        <div role="status">{done && <p>{done}</p>}</div>
        <div className="actions">
          <button
            className="button primary"
            disabled={busy || !dirty || outdated}
          >
            Salva il profilo
          </button>
        </div>
      </form>
    </div>
  );
}
