import { useId, useState } from "react";
import { request } from "../../model";
import { msg, t } from "../../text";
import { ProjectField, Parts, TitleField, type Part } from "../form-parts";
import { Icon } from "../icons";
import { findShapes, shapeLabel, type Shape } from "../shapes";
import { ShapeField } from "../shape-picker";
import { Problem, Sheet, SheetStatus, useSheetFrame } from "../sheet";
import { sentence } from "../week";
import { useAction, useReceipt, useWorkspace } from "../workspace";
import {
  noOffer,
  offerBody,
  OfferFields,
  type OfferText,
} from "./article-sheet";
import {
  type ArticleDetail,
  articleShape,
  articleSheet,
  readNumber,
  typed,
  unitLabel,
  useStock,
  useWarehousePath,
  type WarehouseOverview,
} from "./model";
import { LineField, PlaceField, QuantityLine, usePlaces } from "./parts";

interface Text {
  name: string;
  /** Null until the reader picks one: the name suggests it meanwhile. */
  shape: Shape | null;
  category: string;
  unit: string;
  place: string;
  quantity: string;
  minimum: string;
  project: string;
  code: string;
  barcode: string;
  brand: string;
  aliases: string;
  note: string;
  offer: OfferText;
}
const usualUnits = ["pezzi", "scatole", "metri", "kg"];
type Detail =
  "offer" | "project" | "codes" | "brand" | "aliases" | "note" | "minimum";

/** The solid of the first word of the name that has one. */
function suggestShape(name: string): Shape {
  // Plural and singular share all but the last letter.
  const root = (word: string) => word.toLowerCase().slice(0, -1);
  for (const word of name.split(/\s+/)) {
    if (word.length < 4) continue;
    const found = findShapes(root(word));
    const same = found.find(({ label }) => root(t(label)) === root(word));
    if (found.length) return (same ?? found[0]).id;
  }
  return "box";
}
const looked = (text: Text) => text.shape ?? suggestShape(text.name);
const articleBody = (text: Text) => ({
  name: text.name.trim(),
  shape: looked(text),
  category: text.category.trim(),
  unit: text.unit.trim(),
  place_id: text.place || null,
  project_id: text.project || null,
  code: text.code.trim(),
  barcode: text.barcode.trim(),
  brand: text.brand.trim(),
  aliases: text.aliases.trim(),
  note: text.note.trim(),
  minimum: readNumber(text.minimum),
});
const conflicts = {
  400: msg(
    "Check the details: the code uses letters, numbers, dots and hyphens, the barcode has 8 to 14 digits.",
  ),
  409: msg("Another item already has this code."),
};

function Fields({
  text,
  change,
  details,
  fresh,
}: {
  text: Text;
  change: (next: Partial<Text>) => void;
  details: Detail[];
  /** A new article also says how many there are. */
  fresh: boolean;
}) {
  const { projects } = useWorkspace();
  const { data } = useStock<WarehouseOverview>("");
  const places = usePlaces().data?.places ?? [];
  const [open, setOpen] = useState<ReadonlySet<Detail>>(new Set(details));
  const [shaping, setShaping] = useState(false);
  const units = [...new Set([...usualUnits, ...(data?.units ?? []), text.unit])]
    .filter(Boolean)
    .slice(0, 8);
  const input = (
    name: "code" | "barcode" | "brand" | "aliases",
    label: string,
    limit: number,
    hint?: string,
  ) => (
    <label className="field">
      {label}
      <input
        className="input"
        autoComplete="off"
        inputMode={name === "barcode" ? "numeric" : undefined}
        maxLength={limit}
        placeholder={hint}
        value={text[name]}
        onChange={({ target }) => change({ [name]: target.value })}
      />
    </label>
  );
  const parts: Part<Detail>[] = [
    {
      id: "minimum",
      label: t("Alert me below"),
      content: (
        <QuantityLine
          label={t("Alert me below")}
          value={text.minimum}
          change={(minimum) => change({ minimum })}
        />
      ),
    },
    ...(fresh
      ? [
          {
            id: "offer" as const,
            label: t("Supplier"),
            content: (
              <OfferFields
                value={text.offer}
                change={(offer) => change({ offer })}
              />
            ),
          },
        ]
      : []),
    {
      id: "project",
      label: t("Project"),
      content: (
        <ProjectField
          value={text.project}
          others={[["", t("None")]]}
          choices={[...projects.values()]}
          change={(project) => change({ project })}
        />
      ),
    },
    {
      id: "codes",
      label: t("Codes"),
      content: (
        <>
          {input(
            "code",
            t("Internal code"),
            40,
            fresh ? t("Leave it empty to get one automatically") : undefined,
          )}
          {input(
            "barcode",
            t("Barcode"),
            14,
            fresh ? t("Leave it empty to create one automatically") : undefined,
          )}
        </>
      ),
    },
    { id: "brand", label: t("Brand"), content: input("brand", t("Brand"), 80) },
    {
      id: "aliases",
      label: t("Other names"),
      content: input(
        "aliases",
        t("Other names"),
        300,
        t("What others call it: scotch, sticky tape"),
      ),
    },
    {
      id: "note",
      label: t("Note"),
      content: (
        <label className="field">
          {t("Note")}
          <textarea
            className="input"
            rows={3}
            maxLength={1000}
            value={text.note}
            onChange={({ target }) => change({ note: target.value })}
          />
        </label>
      ),
    },
  ];
  /** Closing a detail also empties it. */
  function toggle(id: Detail) {
    const next = new Set(open);
    if (next.delete(id))
      change(
        id === "codes"
          ? { code: "", barcode: "" }
          : id === "offer"
            ? { offer: noOffer }
            : { [id]: "" },
      );
    else next.add(id);
    setOpen(next);
  }
  return (
    <>
      <div className="line-field">
        <span aria-hidden="true">{t("Shape")}</span>
        <button
          type="button"
          className="button"
          aria-expanded={shaping}
          aria-label={t("Shape: {shape}. Change", {
            shape: shapeLabel(looked(text)),
          })}
          onClick={() => setShaping(!shaping)}
        >
          {shapeLabel(looked(text))}
          <Icon name="edit" size={16} />
        </button>
      </div>
      {shaping && (
        <section className="look" aria-label={t("Choose the shape")}>
          <ShapeField
            color={projects.get(text.project)?.color}
            value={looked(text)}
            change={(shape) => change({ shape })}
          />
        </section>
      )}
      <LineField label={t("Category")}>
        {(id) => (
          <>
            <input
              id={id}
              className="input slim"
              list={id + "-list"}
              autoComplete="off"
              maxLength={80}
              value={text.category}
              onChange={({ target }) => change({ category: target.value })}
            />
            <datalist id={id + "-list"}>
              {data?.categories.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </>
        )}
      </LineField>
      <div className="line-field">
        <span aria-hidden="true">{t("Counted in")}</span>
        <div className="choices" role="group" aria-label={t("Counted in")}>
          {units.map((unit) => (
            <button
              key={unit}
              type="button"
              aria-pressed={text.unit === unit}
              onClick={() => change({ unit })}
            >
              {sentence(unitLabel(unit))}
            </button>
          ))}
        </div>
      </div>
      <PlaceField
        value={text.place}
        none={t("None yet")}
        places={places.map(({ id, code, items }) => ({
          id,
          code,
          note: items.length ? "" : t("free"),
        }))}
        change={(place) => change({ place })}
      />
      {fresh && (
        <QuantityLine
          label={t("You have")}
          value={text.quantity}
          change={(quantity) => change({ quantity })}
        />
      )}
      <Parts parts={parts} open={open} toggle={toggle} />
    </>
  );
}

export function NewArticleSheet({
  name,
  created,
}: {
  name: string;
  created: (sheet: string) => void;
}) {
  const { projects, refresh } = useWorkspace();
  const path = useWarehousePath() + "/articles";
  const form = useId();
  const empty: Text = {
    name,
    shape: null,
    category: "",
    unit: usualUnits[0]!,
    place: "",
    quantity: "0",
    minimum: "",
    project: "",
    code: "",
    barcode: "",
    brand: "",
    aliases: "",
    note: "",
    offer: noOffer,
  };
  const [text, setText] = useState(empty);
  // Each article starts with its details closed.
  const [count, setCount] = useState(0);
  const [done, setDone] = useState("");
  const [invalid, setInvalid] = useState("");
  const { run, busy, problem } = useAction(refresh);
  const receipt = useReceipt();
  async function save(another: boolean) {
    const quantity = readNumber(text.quantity || "0");
    const offer = text.offer.supplier.trim() ? offerBody(text.offer) : null;
    const wrong =
      quantity === null
        ? t("The quantity must be a number.")
        : quantity > 0 && !text.place
          ? t("Choose the location where it is, or leave the quantity at zero.")
          : text.minimum.trim() && readNumber(text.minimum) === null
            ? t("The minimum stock must be a number.")
            : text.offer.supplier.trim() && !offer
              ? t("Cost, days and batch need a number.")
              : "";
    setInvalid(wrong);
    setDone("");
    if (wrong) return;
    const body = JSON.stringify({ ...articleBody(text), quantity, offer });
    const saved = await run(
      () =>
        request<{ id: string }>(path, {
          method: "POST",
          headers: receipt(body),
          body,
        }),
      conflicts,
    );
    if (!saved) return;
    if (!another) return created(articleSheet(saved.value.id));
    receipt("");
    setDone(t("{name} is in the warehouse.", { name: text.name.trim() }));
    // The next one is often alike, so it keeps its category, unit and place.
    const { category, unit, place, project } = text;
    setText({ ...empty, name: "", category, unit, place, project });
    setCount(count + 1);
    document.querySelector<HTMLElement>("[data-first-field]")?.focus();
  }
  const project = projects.get(text.project);
  return (
    <Sheet
      place="center"
      title={t("New item")}
      kind={t("New item")}
      project={project && { color: project.color, shape: looked(text) }}
      object={looked(text)}
      field={
        <TitleField
          form={form}
          label={t("Name")}
          placeholder={t("What is it?")}
          value={text.name}
          change={(next) => setText({ ...text, name: next })}
        />
      }
      foot={
        <>
          <button
            form={form}
            value="another"
            className="button"
            disabled={busy}
          >
            {t("Create and add another")}
          </button>
          <button form={form} className="button primary" disabled={busy}>
            {t("Create item")}
          </button>
        </>
      }
    >
      <form
        id={form}
        onSubmit={(event) => {
          event.preventDefault();
          const { submitter } = event.nativeEvent as SubmitEvent;
          void save(
            submitter instanceof HTMLButtonElement &&
              submitter.value === "another",
          );
        }}
      >
        <p role="status">{done}</p>
        <Fields
          key={count}
          fresh
          text={text}
          details={[]}
          change={(next) => setText((previous) => ({ ...previous, ...next }))}
        />
        <Problem>{invalid || problem}</Problem>
      </form>
    </Sheet>
  );
}

/** Everything the server needs to save an article again, with its version. */
export const savedArticle = (article: ArticleDetail) => ({
  name: article.name,
  shape: articleShape(article),
  category: article.category,
  unit: article.unit,
  place_id: article.place_id,
  project_id: article.project_id,
  code: article.code,
  barcode: article.barcode ?? "",
  brand: article.brand,
  aliases: article.aliases,
  note: article.note,
  minimum: article.minimum,
  version: article.version,
});

export function EditArticleSheet({ id }: { id: string }) {
  const { data, error, retry } = useStock<ArticleDetail>("/articles/" + id);
  if (!data)
    return (
      <Sheet
        place="center"
        title={t("Edit item")}
        kind={t("Edit")}
        object="warehouse"
      >
        <SheetStatus error={error} retry={retry} />
      </Sheet>
    );
  return <EditForm key={data.version} article={data} />;
}
function EditForm({ article }: { article: ArticleDetail }) {
  const { projects, refresh } = useWorkspace();
  const { close } = useSheetFrame();
  const path = `${useWarehousePath()}/articles/${article.id}`;
  const form = useId();
  const [text, setText] = useState<Text>({
    name: article.name,
    shape: articleShape(article),
    category: article.category,
    unit: article.unit,
    place: article.place_id ?? "",
    quantity: "",
    minimum: typed(article.minimum),
    project: article.project_id ?? "",
    code: article.code,
    barcode: article.barcode ?? "",
    brand: article.brand,
    aliases: article.aliases,
    note: article.note,
    offer: noOffer,
  });
  const { run, busy, problem } = useAction(refresh);
  async function save() {
    const body = { ...articleBody(text), version: article.version };
    // An empty code would lose the old one instead of asking for another.
    if (!body.code) body.code = article.code;
    const saved = await run(
      () => request(path, { method: "PUT", body: JSON.stringify(body) }),
      {
        ...conflicts,
        409: msg(
          "The code is already in use, or someone has just changed the item. Check it and try again.",
        ),
      },
    );
    if (saved) close();
  }
  const project = projects.get(text.project);
  const details = (
    [
      ["minimum", text.minimum],
      ["project", text.project],
      ["codes", text.code],
      ["brand", text.brand],
      ["aliases", text.aliases],
      ["note", text.note],
    ] as const
  ).flatMap(([name, value]) => (value ? [name] : []));
  return (
    <Sheet
      place="center"
      title={t("Edit {name}", { name: article.name })}
      kind={t("Edit, {code}", { code: article.code })}
      project={project && { color: project.color, shape: looked(text) }}
      object={looked(text)}
      field={
        <TitleField
          form={form}
          label={t("Name")}
          value={text.name}
          change={(name) => setText({ ...text, name })}
        />
      }
      foot={
        <button form={form} className="button primary" disabled={busy}>
          {t("Save")}
        </button>
      }
    >
      <form
        id={form}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <Fields
          fresh={false}
          text={text}
          details={details}
          change={(next) => setText((previous) => ({ ...previous, ...next }))}
        />
        <Problem>{problem}</Problem>
      </form>
    </Sheet>
  );
}

/** The minimum: worked out from the last ninety days, or chosen once. */
export function RuleSheet({ id }: { id: string }) {
  const { data, error, retry } = useStock<ArticleDetail>("/articles/" + id);
  const form = useId();
  return (
    <Sheet
      title={t("When to reorder")}
      kind={data?.name ?? t("Item")}
      object="hourglass"
      foot={
        data?.stock && (
          <button form={form} className="button primary">
            {t("Save")}
          </button>
        )
      }
    >
      {data?.stock ? (
        <RuleForm
          key={data.version}
          form={form}
          article={data}
          stock={data.stock}
        />
      ) : (
        <SheetStatus error={error} retry={retry} />
      )}
    </Sheet>
  );
}
function RuleForm({
  form,
  article,
  stock,
}: {
  form: string;
  article: ArticleDetail;
  stock: NonNullable<ArticleDetail["stock"]>;
}) {
  const { refresh } = useWorkspace();
  const { close } = useSheetFrame();
  const path = `${useWarehousePath()}/articles/${article.id}`;
  const [fixed, setFixed] = useState(article.minimum !== null);
  const [minimum, setMinimum] = useState(typed(stock.minimum));
  const { run, problem } = useAction(refresh);
  const { per_day, lead, reserve } = stock;
  const meanwhile = Math.ceil(per_day * lead);
  const value = readNumber(minimum);
  const save = async () => {
    if (fixed && value === null) return;
    const saved = await run(() =>
      request(path, {
        method: "PUT",
        body: JSON.stringify({
          ...savedArticle(article),
          minimum: fixed ? value : null,
        }),
      }),
    );
    if (saved) close();
  };
  return (
    <form
      id={form}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div
        className="choices track"
        role="group"
        aria-label={t("Minimum stock")}
      >
        {(
          [
            [false, t("Calculated")],
            [true, t("Fixed")],
          ] as const
        ).map(([choice, label]) => (
          <button
            key={label}
            type="button"
            aria-pressed={fixed === choice}
            onClick={() => setFixed(choice)}
          >
            {label}
          </button>
        ))}
      </div>
      {fixed ? (
        <QuantityLine
          label={t("Alert me below")}
          value={minimum}
          change={setMinimum}
        />
      ) : (
        <>
          <dl className="figures small">
            {[
              [t("used per day"), per_day],
              [t("delivery days"), lead],
              [t("in reserve"), reserve],
            ].map(([label, figure]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{typed(Math.round(Number(figure) * 10) / 10)}</dd>
              </div>
            ))}
          </dl>
          <p>
            {t(
              "In {typed} days about {used} go out, plus {reserve} in reserve.",
              {
                typed: typed(lead),
                used: typed(meanwhile),
                reserve: typed(reserve),
              },
            )}{" "}
            <strong>
              {t("You get an alert when you go below {typed}.", {
                typed: typed(meanwhile + reserve),
              })}
            </strong>
          </p>
          <p className="quiet">
            {t(
              "Usage is the average of the last 90 days, without loans. Delivery days come from the preferred supplier.",
            )}
          </p>
        </>
      )}
      <Problem>
        {fixed && value === null ? t("Type a number, zero included.") : problem}
      </Problem>
    </form>
  );
}
