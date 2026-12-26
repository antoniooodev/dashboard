import { useId, useState } from "react";
import {
  request,
  workspaceModuleLabels,
  type WorkspaceModule,
} from "../../model";
import { Confirm, SectionStatus } from "../amministrazione/parts";
import { EmblemObject, type Emblem } from "../art";
import { TitleField } from "../form-parts";
import { Icon } from "../icons";
import { usePages } from "../pages";
import { AreaSection } from "../places";
import { initials } from "../rail";
import { Sheet, SheetStatus } from "../sheet";
import { useReceipt, useResource, useScreen } from "../workspace";
import {
  kindLabels,
  listPaths,
  News,
  StateBadge,
  stateLabels,
  useChange,
  useField,
  usePlace,
  type Kind,
  type Place,
  type PlacePage,
  type State,
} from "./parts";

const moduleOrder: WorkspaceModule[] = [
  "projects",
  "tasks",
  "calendar",
  "notes",
  "storage",
  "finance",
  "warehouse",
  "meetings",
  "chat",
];
const texts = {
  workspace: {
    about:
      "Qui governi quelli affidati a te. I contenuti restano a chi ci lavora.",
    create: "Nuovo workspace",
    more: "Mostra altri workspace",
    none: "Nessun workspace è affidato a te.",
    name: "Nome del workspace",
  },
  holding: {
    about: "Una holding riunisce più workspace, senza aprirne i contenuti.",
    create: "Nuova holding",
    more: "Mostra altre holding",
    none: "Nessuna holding è affidata a te.",
    name: "Nome della holding",
  },
};

export function Places({ kind }: { kind: Kind }) {
  const { open } = useScreen();
  const text = texts[kind];
  const { data, items, pager, error, retry } = usePages<PlacePage, Place>(
    listPaths[kind],
    (page) => page.items,
    "after",
    text.more,
  );
  const detailed = items.some(({ modules }) => modules);
  return (
    <AreaSection
      object={kind === "workspace" ? "platform" : "building"}
      title={kindLabels[kind]}
      summary={text.about}
      actions={
        data?.can_create &&
        error !== 428 && (
          <button
            type="button"
            className="button primary"
            data-opens={kind + ":new"}
            onClick={() => open(kind + ":new")}
          >
            <Icon name="plus" size={16} />
            {text.create}
          </button>
        )
      }
    >
      {!data || error === 428 ? (
        <SectionStatus error={error} retry={retry} />
      ) : !items.length ? (
        <p role="status">{text.none}</p>
      ) : (
        <>
          <table className="places-table">
            <thead>
              <tr>
                <th scope="col">Nome</th>
                <th scope="col">Stato</th>
                {detailed && (
                  <>
                    <th scope="col">Persone</th>
                    <th scope="col">Moduli</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {items.map((place) => (
                <tr key={place.id}>
                  <th scope="row">
                    <button
                      type="button"
                      data-opens={`${kind}:${place.id}`}
                      onClick={() => open(`${kind}:${place.id}`)}
                    >
                      <span className="monogram" aria-hidden="true">
                        {initials(place.name)}
                      </span>
                      <strong>{place.name}</strong>
                      {kind === "workspace" && (
                        <span className="quiet">
                          {place.holding
                            ? (place.holding.name ?? "In una holding riservata")
                            : "Indipendente"}
                        </span>
                      )}
                    </button>
                  </th>
                  <td>
                    <StateBadge kind={kind} state={place.state} />
                  </td>
                  {detailed && (
                    <>
                      <td>
                        {place.members}
                        {place.member_limit ? ` di ${place.member_limit}` : ""}
                      </td>
                      <td>
                        {place.modules?.length} su {moduleOrder.length}
                      </td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          {detailed && (
            <p className="quiet">
              I moduli si attivano nell’amministrazione di ciascun workspace.
            </p>
          )}
          {pager}
        </>
      )}
    </AreaSection>
  );
}

/** One request creates one draft, even if the first answer is lost. */
export function CreatePlace({
  kind,
  created,
}: {
  kind: Kind;
  created: (sheet: string) => void;
}) {
  const { save, busy, feedback } = useChange({
    422: "Non si può creare adesso. Controlla i valori iniziali dei nuovi workspace.",
  });
  const receipt = useReceipt();
  const form = useId();
  const [name, setName] = useState("");
  async function create() {
    const body = JSON.stringify({ name: name.trim() });
    const saved = await save(
      () =>
        request<Place>(listPaths[kind], {
          method: "POST",
          headers: receipt(body),
          body,
        }),
      "",
    );
    if (saved) created(`${kind}:${saved.value.id}`);
  }
  return (
    <Sheet
      title={texts[kind].create}
      kind={texts[kind].create}
      object={kind === "workspace" ? "platform" : "building"}
      field={
        <TitleField
          form={form}
          label={texts[kind].name}
          placeholder="Come si chiama?"
          maxLength={120}
          value={name}
          change={setName}
        />
      }
      foot={
        <button
          form={form}
          className="button primary"
          disabled={busy || !name.trim()}
        >
          Crea la bozza
        </button>
      }
    >
      <form
        id={form}
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        <p>
          {kind === "workspace"
            ? "Nasce in bozza, senza persone. Nessuno può entrare finché non lo attivi."
            : "Nasce in bozza. Quando la attivi può accogliere i workspace."}
        </p>
        {feedback}
      </form>
    </Sheet>
  );
}

/** Follow-up sheets of a workspace, in reading order. */
function subjects({ id, state }: Place, rights: PlacePage) {
  const owner = rights.can_manage_member_limits;
  return [
    owner &&
      state === "active" && [
        "roles",
        "crown",
        "Ruoli",
        "Admin, Super Admin e ruoli su misura",
      ],
    owner && ["look", "brush", "Aspetto", "Sigla, logo e colore"],
    owner && ["domain", "globe", "Dominio", "Un indirizzo proprio per entrare"],
    owner && [
      "operations",
      "Esporta, ripristina o dismetti",
      "Serve la firma di un’altra persona",
    ],
    owner &&
      state === "active" && [
        "keys",
        "key",
        "Credenziali di servizio",
        "Leggono solo stato e moduli",
      ],
    rights.can_clone && [
      "copy",
      "Duplica la configurazione",
      "Un nuovo workspace con le stesse impostazioni",
    ],
  ]
    .filter((entry) => Array.isArray(entry))
    .map(([kind, object, title, detail]) => ({
      sheet: `${kind}:${id}`,
      object: object as Emblem,
      title,
      detail,
    }));
}

export function PlaceSheet({ kind, id }: { kind: Kind; id: string }) {
  const { open } = useScreen();
  const { place, rights, error, retry } = usePlace(kind, id);
  const links =
    place && rights
      ? kind === "workspace"
        ? subjects(place, rights)
        : rights.can_report && place.state === "active"
          ? [
              {
                sheet: "report:" + id,
                object: "chart" as Emblem,
                title: "Ore pianificate",
                detail: "Somma dei workspace collegati",
              },
            ]
          : []
      : [];
  return (
    <Sheet
      title={place?.name ?? kindLabels[kind]}
      kind={kindLabels[kind]}
      object="platform"
    >
      {!place || !rights ? (
        error === 428 ? (
          <SectionStatus error={error} retry={retry} />
        ) : (
          <SheetStatus error={error} retry={retry} />
        )
      ) : (
        <>
          <Lifecycle kind={kind} place={place} />
          <Name kind={kind} place={place} />
          {kind === "workspace" && <HoldingLink workspace={id} />}
          {rights.can_manage_member_limits && <MemberLimit workspace={id} />}
          {links.length > 0 && (
            <section>
              <h3>Altro</h3>
              <ul className="settings-list">
                {links.map(({ sheet, object, title, detail }) => (
                  <li key={sheet}>
                    <EmblemObject name={object} />
                    <button
                      type="button"
                      className="settings-open"
                      data-opens={sheet}
                      onClick={() => open(sheet)}
                    >
                      <strong>{title}</strong>
                      <span>{detail}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </Sheet>
  );
}

const nextStates: Record<State, State[]> = {
  draft: ["active"],
  active: ["suspended", "archived"],
  suspended: ["active", "archived"],
  archived: ["active"],
};
const effects: Record<Kind, Record<Exclude<State, "draft">, string>> = {
  workspace: {
    active: "Chi ne fa parte potrà entrare e lavorare.",
    suspended:
      "Nessuno potrà entrare finché non lo riattivi. I dati restano al loro posto.",
    archived: "Nessuno potrà più entrare. I dati restano e potrai riattivarlo.",
  },
  holding: {
    active: "Potrà accogliere altri workspace.",
    suspended:
      "Non potrà accogliere altri workspace finché non la riattivi. Quelli collegati restano collegati.",
    archived:
      "Non potrà accogliere altri workspace. Quelli collegati restano collegati e potrai riattivarla.",
  },
};
const verbs = { suspended: "Sospendi", archived: "Archivia" };
const conflict = {
  409: "Nel frattempo è cambiato. Ho ricaricato i dati: controlla e riprova.",
  422: "Da questo stato non si può fare. Ricarica e riprova.",
};
const save = (kind: Kind, place: Place, change: Partial<Place>) =>
  request<Place>(`${listPaths[kind]}/${place.id}`, {
    method: "PUT",
    body: JSON.stringify({
      name: place.name,
      state: place.state,
      revision: place.revision,
      ...change,
    }),
  });

function Lifecycle({ kind, place }: { kind: Kind; place: Place }) {
  const change = useChange(conflict);
  const [asking, setAsking] = useState<State | null>(null);
  const next = asking && nextStates[place.state].includes(asking) && asking;
  const label = (state: State) =>
    state === "suspended" || state === "archived"
      ? verbs[state]
      : place.state === "draft"
        ? "Attiva"
        : "Riattiva";
  async function apply(state: State) {
    const saved = await change.save(
      () => save(kind, place, { state }),
      `Ora è ${stateLabels[kind][state].toLowerCase()}.`,
    );
    if (saved) setAsking(null);
  }
  return (
    <section>
      <dl className="facts">
        <dt>Stato</dt>
        <dd>
          <StateBadge kind={kind} state={place.state} />
        </dd>
        {place.modules && (
          <>
            <dt>Moduli</dt>
            <dd>
              {moduleOrder
                .filter((module) => place.modules?.includes(module))
                .map((module) => workspaceModuleLabels[module])
                .join(", ") || "Nessuno"}
            </dd>
          </>
        )}
      </dl>
      {change.feedback}
      {next && next !== "draft" ? (
        <Confirm
          label={`${label(next)} ${place.name}?`}
          effect={effects[kind][next]}
          action={`${label(next)} ${place.name}`}
          busy={change.busy}
          confirm={() => void apply(next)}
          cancel={() => {
            change.clear();
            setAsking(null);
          }}
        />
      ) : (
        <div className="actions">
          {nextStates[place.state].map((state) => (
            <button
              key={state}
              type="button"
              className="button"
              onClick={() => {
                change.clear();
                setAsking(state);
              }}
            >
              {label(state)}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function Name({ kind, place }: { kind: Kind; place: Place }) {
  const change = useChange(conflict);
  const field = useField(place.name);
  const typed = field.value.trim();
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void change
          .save(() => save(kind, place, { name: typed }), "Nome cambiato.")
          .then((saved) => saved && field.reset());
      }}
    >
      <div className="with-button">
        <label className="field">
          Nome
          <input
            className="input"
            required
            maxLength={120}
            value={field.value}
            onChange={({ target }) => field.change(target.value)}
          />
        </label>
        <button
          className="button"
          disabled={change.busy || !typed || typed === place.name}
        >
          Rinomina
        </button>
      </div>
      {field.news && <News value={place.name} adopt={field.reset} />}
      {change.feedback}
    </form>
  );
}

interface HoldingLinkState {
  holding: { id: string; name: string; state: State } | null;
  linked: boolean;
  can_change: boolean;
  revision: number;
}
function HoldingLink({ workspace }: { workspace: string }) {
  const { revision, profile } = useScreen();
  const path = `platform/workspaces/${workspace}/holding`;
  const link = useResource<HoldingLinkState>(path, revision);
  const options = usePages<PlacePage, Place>(
    link.data?.can_change && profile.can_manage_platform_holdings
      ? listPaths.holding
      : null,
    (page) => page.items,
    "after",
    texts.holding.more,
  );
  const change = useChange({
    422: "La holding scelta deve essere attiva.",
  });
  const { data } = link;
  const current = data?.holding?.id ?? "";
  const field = useField(current);
  if (!data || link.error === 428)
    return link.error === 428 ? null : (
      <section>
        <h3>Holding</h3>
        <SheetStatus error={link.error} retry={link.retry} />
      </section>
    );
  const { value } = field;
  const available = options.items.filter(
    ({ id, state }) => state === "active" && id !== current,
  );
  if (!data.can_change || (!data.holding && !available.length))
    return (
      <section>
        <h3>Holding</h3>
        <p>
          {data.linked
            ? "Fa parte di una holding che non gestisci. Per cambiarla serve una delega su quella holding."
            : "Non fa parte di una holding e non ne gestisci una attiva a cui collegarlo."}
        </p>
      </section>
    );
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void change
          .save(
            () =>
              request(path, {
                method: "PUT",
                body: JSON.stringify({
                  holding_id: value || null,
                  revision: data.revision,
                }),
              }),
            "Collegamento cambiato.",
          )
          .then((saved) => saved && field.reset());
      }}
    >
      <div className="with-button">
        <label className="field">
          Holding
          <select
            className="input"
            value={value}
            onChange={({ target }) => field.change(target.value)}
          >
            <option value="">Nessuna, è indipendente</option>
            {data.holding && (
              <option value={data.holding.id}>{data.holding.name}</option>
            )}
            {available.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <button className="button" disabled={change.busy || value === current}>
          Collega
        </button>
      </div>
      {options.pager}
      {field.news && (
        <News value={data.holding?.name ?? "Nessuna"} adopt={field.reset} />
      )}
      {change.feedback}
    </form>
  );
}

interface Capacity {
  member_limit: number | null;
  used: number;
  revision: number;
}
function MemberLimit({ workspace }: { workspace: string }) {
  const { revision } = useScreen();
  const path = `platform/workspaces/${workspace}/member-limit`;
  const { data, error, retry } = useResource<Capacity>(path, revision);
  const change = useChange({
    422: "Il limite è più basso delle persone che ci sono già.",
  });
  const current = data?.member_limit?.toString() ?? "";
  const field = useField(current);
  if (!data || error === 428)
    return error === 428 ? null : (
      <section>
        <h3>Numero di persone</h3>
        <SheetStatus error={error} retry={retry} />
      </section>
    );
  const { value } = field;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void change
          .save(
            () =>
              request(path, {
                method: "PUT",
                body: JSON.stringify({
                  member_limit: value ? Number(value) : null,
                  revision: data.revision,
                }),
              }),
            "Limite cambiato.",
          )
          .then((saved) => saved && field.reset());
      }}
    >
      <div className="with-button">
        <label className="field">
          Numero massimo di persone
          <input
            className="input"
            type="number"
            min={1}
            max={2147483647}
            placeholder="Nessun limite"
            value={value}
            onChange={({ target }) => field.change(target.value)}
          />
        </label>
        <button className="button" disabled={change.busy || value === current}>
          Salva il limite
        </button>
      </div>
      <p className="quiet">
        {data.used === 1
          ? "Ora è occupato 1 posto"
          : `Ora sono occupati ${data.used} posti`}
        , compresi quelli di chi è sospeso.
      </p>
      {field.news && (
        <News value={current || "Nessun limite"} adopt={field.reset} />
      )}
      {change.feedback}
    </form>
  );
}
