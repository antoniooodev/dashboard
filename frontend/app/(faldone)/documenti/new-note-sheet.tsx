import { useId, useRef, useState } from "react";
import { request } from "../../model";
import { moveDestinations } from "../../note-tree";
import { Solid } from "../art";
import {
  ChoiceField,
  FileMark,
  Parts,
  ProjectField,
  TitleField,
} from "../form-parts";
import {
  noteTitle,
  noteTitleLimit,
  readTags,
  tagsProblem,
  type Note,
} from "../note/model";
import type { Shape } from "../shapes";
import { Problem, Sheet } from "../sheet";
import { useTemplates } from "../templates";
import { useAction, useReceipt, useResource, useWorkspace } from "../workspace";

type NoteTemplate = Pick<Note, "title" | "content" | "blocks" | "tags">;
type Scope = "private" | "project" | "workspace";
const starts = [
  ["empty", "Pagina vuota", "book"],
  ["template", "Da un modello", "puzzle"],
  ["markdown", "Da Markdown", "envelope"],
] as const satisfies readonly (readonly [string, string, Shape])[];
type Start = (typeof starts)[number][0];

/** Chooses how a note starts and who reads it, then opens it for writing. */
export function NewNoteSheet({
  project: proposed,
  created,
}: {
  /** The project on screen, proposed for its readers. */
  project: string;
  created: (sheet: string) => void;
}) {
  const { id: workspace, overview, projects, refresh } = useWorkspace();
  const notes = `workspaces/${workspace}/notes`;
  const form = useId();
  const [title, setTitle] = useState("");
  const [start, setStart] = useState<Start>("empty");
  const [template, setTemplate] = useState<string>("");
  const [file, setFile] = useState<{ name: string; markdown: string }>();
  const [scope, setScope] = useState<Scope>(
    projects.has(proposed) ? "project" : "private",
  );
  const [projectId, setProjectId] = useState(
    projects.has(proposed) ? proposed : (overview.projects[0]?.id ?? ""),
  );
  const [opened, setOpened] = useState<ReadonlySet<"parent" | "tags">>(
    new Set(),
  );
  const [parent, setParent] = useState("");
  const [tags, setTags] = useState("");
  const [invalid, setInvalid] = useState("");
  // The note exists, but the people chosen for it do not see it yet.
  const [unshared, setUnshared] = useState("");
  const templates = useTemplates<NoteTemplate>("note").own;
  const pages = useResource<Note[]>(opened.has("parent") ? notes : null, 0);
  const picker = useRef<HTMLInputElement>(null);
  const { run, busy, problem } = useAction(refresh);
  const receipt = useReceipt();
  const chosen = templates.data?.find(({ id }) => id === template)?.fields;
  const project = scope === "project" ? projects.get(projectId) : undefined;
  const waiting =
    (start === "template" && !chosen) || (start === "markdown" && !file);

  async function pick(next: File) {
    setInvalid("");
    if (next.size > 65536)
      return setInvalid("Il file Markdown supera 64 kB. Dividilo in più note.");
    setFile({ name: next.name, markdown: await next.text() });
    if (!title.trim())
      setTitle(noteTitle(next.name.replace(/\.(md|markdown)$/i, "").trim()));
  }

  async function submit() {
    setInvalid("");
    const labels = readTags(tags);
    if (!labels) return setInvalid(tagsProblem);
    const name = title.trim() || "Senza titolo";
    const fields = {
      parent_id: parent || null,
      title: name,
      ...(start === "template" && chosen?.blocks
        ? { blocks: chosen.blocks }
        : {
            content: (start === "template" && chosen?.content) || "",
            blocks: null,
          }),
      tags: labels.length
        ? labels
        : (start === "template" && chosen?.tags) || [],
    };
    const body = JSON.stringify(
      start === "markdown" ? { title: name, markdown: file!.markdown } : fields,
    );
    const saved = await run(
      () =>
        request<Note>(notes + (start === "markdown" ? "/import" : ""), {
          method: "POST",
          headers: receipt(body),
          body,
        }),
      { 400: "Il file non contiene un testo Markdown che si può importare." },
    );
    if (!saved) return;
    const note = saved.value.id;
    if (scope !== "private")
      try {
        const sharing = `${notes}/${note}/sharing`;
        const { access } = await request<{ access: { revision: number } }>(
          sharing,
        );
        await request(sharing, {
          method: "PUT",
          body: JSON.stringify({
            scope,
            project_id: project?.id ?? null,
            team_id: null,
            readers: [],
            editors: [],
            revision: access.revision,
          }),
        });
        refresh();
      } catch {
        return setUnshared(note);
      }
    created("note:" + note);
  }

  if (unshared)
    return (
      <Sheet title="La nota è pronta" kind="Nuova nota" object="documents">
        <div>
          <p>
            Non sono riuscito a condividerla, quindi per ora la vedi solo tu.
            Aprila e scegli chi la legge da “Chi la vede”.
          </p>
          <div className="actions">
            <button
              type="button"
              className="button primary"
              onClick={() => created("note:" + unshared)}
            >
              Apri la nota
            </button>
          </div>
        </div>
      </Sheet>
    );
  return (
    <Sheet
      title="Nuova nota"
      kind="Nuova nota"
      project={project}
      object="documents"
      field={
        <TitleField
          form={form}
          placeholder="Come si chiama?"
          value={title}
          maxLength={noteTitleLimit}
          required={false}
          change={setTitle}
        />
      }
      foot={
        <button
          form={form}
          className="button primary"
          disabled={busy || waiting}
        >
          Inizia a scrivere
        </button>
      }
    >
      <form
        id={form}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="tiles" role="group" aria-label="Da dove parti">
          {starts.map(([value, label, shape]) => (
            <button
              key={value}
              type="button"
              aria-pressed={start === value}
              onClick={() => setStart(value)}
            >
              <Solid shape={shape} />
              {label}
            </button>
          ))}
        </div>
        {start === "template" &&
          (!templates.data ? (
            <p role="status">
              {templates.error === undefined
                ? "Carico i modelli…"
                : "I modelli non sono disponibili ora."}
            </p>
          ) : templates.data.length ? (
            <div className="choices" role="group" aria-label="Modelli di nota">
              {templates.data.map(({ id, name, fields }) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={template === id}
                  onClick={() => {
                    setTemplate(id);
                    if (!title.trim() && fields) setTitle(fields.title);
                  }}
                >
                  {name}
                </button>
              ))}
            </div>
          ) : (
            <p className="quiet">
              Non hai ancora modelli. Apri una nota e salvala come modello da
              “Altro”.
            </p>
          ))}
        {start === "markdown" && (
          <div className="drop">
            {file ? (
              <>
                <FileMark name={file.name} />
                <strong>{file.name}</strong>
              </>
            ) : (
              <span className="quiet">Un file .md, fino a 64 kB</span>
            )}
            <button
              type="button"
              className="button"
              onClick={() => picker.current?.click()}
            >
              {file ? "Scegli un altro file" : "Scegli il file"}
            </button>
            <input
              ref={picker}
              type="file"
              hidden
              aria-label="File Markdown da importare"
              accept=".md,.markdown,text/markdown"
              onChange={(event) => {
                const next = event.target.files?.[0];
                event.target.value = "";
                if (next) void pick(next);
              }}
            />
          </div>
        )}
        <ChoiceField
          label="La legge"
          value={scope}
          choices={[
            ["private", "Solo tu"],
            ...(overview.projects.length
              ? ([["project", "Un progetto"]] as const)
              : []),
            ["workspace", "Tutto il workspace"],
          ]}
          change={setScope}
        />
        {scope === "project" && (
          <ProjectField
            value={projectId}
            choices={overview.projects}
            change={setProjectId}
          />
        )}
        {start !== "markdown" && (
          <Parts
            open={opened}
            toggle={(part) => {
              const next = new Set(opened);
              if (next.delete(part))
                (part === "tags" ? setTags : setParent)("");
              else next.add(part);
              setOpened(next);
            }}
            parts={[
              {
                id: "parent",
                label: "Dentro un’altra nota",
                content: (
                  <label className="field">
                    Sta dentro
                    <select
                      className="input"
                      value={parent}
                      onChange={({ target }) => setParent(target.value)}
                    >
                      <option value="">Nessuna nota</option>
                      {moveDestinations(pages.data ?? [], "").map((page) => (
                        <option key={page.id} value={page.id}>
                          {page.title}
                        </option>
                      ))}
                    </select>
                  </label>
                ),
              },
              {
                id: "tags",
                label: "Etichette",
                content: (
                  <label className="field">
                    Etichette, separate da virgole
                    <input
                      className="input"
                      value={tags}
                      maxLength={550}
                      onChange={({ target }) => setTags(target.value)}
                    />
                  </label>
                ),
              },
            ]}
          />
        )}
        <Problem>{invalid || problem}</Problem>
      </form>
    </Sheet>
  );
}
