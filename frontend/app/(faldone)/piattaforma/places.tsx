import { useId, useState } from "react";
import {
  request,
  workspaceModuleLabels,
  type WorkspaceModule,
} from "../../model";
import { lowered, type Message, msg, t } from "../../text";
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
    about: msg(
      "Here you govern the ones entrusted to you. The content belongs to the people who work there.",
    ),
    create: msg("New workspace"),
    more: msg("Show more workspaces"),
    none: msg("No workspace is entrusted to you."),
    name: msg("Workspace name"),
  },
  holding: {
    about: msg(
      "A holding brings several workspaces together, without opening their content.",
    ),
    create: msg("New holding"),
    more: msg("Show more holdings"),
    none: msg("No holding is entrusted to you."),
    name: msg("Holding name"),
  },
};

export function Places({ kind }: { kind: Kind }) {
  const { open } = useScreen();
  const text = texts[kind];
  const { data, items, pager, error, retry } = usePages<PlacePage, Place>(
    listPaths[kind],
    (page) => page.items,
    "after",
    t(text.more),
  );
  const detailed = items.some(({ modules }) => modules);
  return (
    <AreaSection
      object={kind === "workspace" ? "platform" : "building"}
      title={t(kindLabels[kind])}
      summary={t(text.about)}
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
            {t(text.create)}
          </button>
        )
      }
    >
      {!data || error === 428 ? (
        <SectionStatus error={error} retry={retry} />
      ) : !items.length ? (
        <p role="status">{t(text.none)}</p>
      ) : (
        <>
          <table className="places-table">
            <thead>
              <tr>
                <th scope="col">{t("Name")}</th>
                <th scope="col">{t("Status")}</th>
                {detailed && (
                  <>
                    <th scope="col">{t("People")}</th>
                    <th scope="col">{t("Modules")}</th>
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
                            ? (place.holding.name ??
                              t("In a confidential holding"))
                            : t("Independent")}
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
                        {place.member_limit
                          ? t("{members} of {limit}", {
                              members: place.members!,
                              limit: place.member_limit,
                            })
                          : place.members}
                      </td>
                      <td>
                        {t("{count} of {total}", {
                          count: place.modules?.length ?? 0,
                          total: moduleOrder.length,
                        })}
                      </td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          {detailed && (
            <p className="quiet">
              {t(
                "Modules are turned on in the administration of each workspace.",
              )}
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
    422: msg(
      "It can’t be created now. Check the starting values of new workspaces.",
    ),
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
      title={t(texts[kind].create)}
      kind={t(texts[kind].create)}
      object={kind === "workspace" ? "platform" : "building"}
      field={
        <TitleField
          form={form}
          label={t(texts[kind].name)}
          placeholder={t("What is it called?")}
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
          {t("Create the draft")}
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
            ? t(
                "It starts as a draft, without people. No one can enter until you activate it.",
              )
            : t(
                "It starts as a draft. Once you activate it, it can host workspaces.",
              )}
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
        t("Roles"),
        t("Admin, Super Admin and custom roles"),
      ],
    owner && ["look", "brush", t("Look"), t("Initials, logo and color")],
    owner && [
      "domain",
      "globe",
      t("Domain"),
      t("An address of its own to enter"),
    ],
    owner && [
      "operations",
      t("Export, restore or retire"),
      t("Another person has to sign"),
    ],
    owner &&
      state === "active" && [
        "keys",
        "key",
        t("Service credentials"),
        t("They read only state and modules"),
      ],
    rights.can_clone && [
      "copy",
      t("Duplicate the configuration"),
      t("A new workspace with the same settings"),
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
                title: t("Planned hours"),
                detail: t("Sum of the linked workspaces"),
              },
            ]
          : []
      : [];
  return (
    <Sheet
      title={place?.name ?? t(kindLabels[kind])}
      kind={t(kindLabels[kind])}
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
              <h3>{t("More")}</h3>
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
const effects: Record<Kind, Record<Exclude<State, "draft">, Message>> = {
  workspace: {
    active: msg("Its members can enter and work."),
    suspended: msg(
      "No one can enter until you reactivate it. The data stays in place.",
    ),
    archived: msg(
      "No one can enter any more. The data stays and you can reactivate it.",
    ),
  },
  holding: {
    active: msg("It can host other workspaces."),
    suspended: msg(
      "It can’t host other workspaces until you reactivate it. The linked ones stay linked.",
    ),
    archived: msg(
      "It can’t host other workspaces. The linked ones stay linked and you can reactivate it.",
    ),
  },
};
const verbs = { suspended: msg("Suspend"), archived: msg("Archive") };
const conflict = {
  409: msg(
    "It has changed meanwhile. The data was loaded again: check it and try again.",
  ),
  422: msg("This can’t be done from this state. Reload and try again."),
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
      ? t(verbs[state])
      : place.state === "draft"
        ? t("Activate")
        : t("Reactivate");
  async function apply(state: State) {
    const saved = await change.save(
      () => save(kind, place, { state }),
      t("It’s now {state}.", { state: lowered(t(stateLabels[kind][state])) }),
    );
    if (saved) setAsking(null);
  }
  return (
    <section>
      <dl className="facts">
        <dt>{t("Status")}</dt>
        <dd>
          <StateBadge kind={kind} state={place.state} />
        </dd>
        {place.modules && (
          <>
            <dt>{t("Modules")}</dt>
            <dd>
              {moduleOrder
                .filter((module) => place.modules?.includes(module))
                .map((module) => t(workspaceModuleLabels[module]))
                .join(", ") || t("None")}
            </dd>
          </>
        )}
      </dl>
      {change.feedback}
      {next && next !== "draft" ? (
        <Confirm
          label={t("{action} {name}?", {
            action: label(next),
            name: place.name,
          })}
          effect={t(effects[kind][next])}
          action={t("{action} {name}", {
            action: label(next),
            name: place.name,
          })}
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
          .save(() => save(kind, place, { name: typed }), t("Name changed."))
          .then((saved) => saved && field.reset());
      }}
    >
      <div className="with-button">
        <label className="field">
          {t("Name")}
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
          {t("Rename")}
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
    t(texts.holding.more),
  );
  const change = useChange({
    422: msg("The chosen holding must be active."),
  });
  const { data } = link;
  const current = data?.holding?.id ?? "";
  const field = useField(current);
  if (!data || link.error === 428)
    return link.error === 428 ? null : (
      <section>
        <h3>{t("Holding")}</h3>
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
        <h3>{t("Holding")}</h3>
        <p>
          {data.linked
            ? t(
                "It belongs to a holding you don’t manage. To change it, you need a delegation on that holding.",
              )
            : t(
                "It doesn’t belong to a holding, and you don’t manage an active one to link it to.",
              )}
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
            t("Link changed."),
          )
          .then((saved) => saved && field.reset());
      }}
    >
      <div className="with-button">
        <label className="field">
          {t("Holding")}
          <select
            className="input"
            value={value}
            onChange={({ target }) => field.change(target.value)}
          >
            <option value="">{t("None, it’s independent")}</option>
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
          {t("Connect")}
        </button>
      </div>
      {options.pager}
      {field.news && (
        <News
          value={data.holding?.name ?? t("None::holding")}
          adopt={field.reset}
        />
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
    422: msg("The limit is lower than the number of people already there."),
  });
  const current = data?.member_limit?.toString() ?? "";
  const field = useField(current);
  if (!data || error === 428)
    return error === 428 ? null : (
      <section>
        <h3>{t("Number of people")}</h3>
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
            t("Limit changed."),
          )
          .then((saved) => saved && field.reset());
      }}
    >
      <div className="with-button">
        <label className="field">
          {t("Maximum number of people")}
          <input
            className="input"
            type="number"
            min={1}
            max={2147483647}
            placeholder={t("No limit")}
            value={value}
            onChange={({ target }) => field.change(target.value)}
          />
        </label>
        <button className="button" disabled={change.busy || value === current}>
          {t("Save the limit")}
        </button>
      </div>
      <p className="quiet">
        {data.used === 1
          ? t("1 seat is used now, suspended people included.")
          : t("{count} seats are used now, suspended people included.", {
              count: data.used,
            })}
      </p>
      {field.news && (
        <News value={current || t("No limit")} adopt={field.reset} />
      )}
      {change.feedback}
    </form>
  );
}
