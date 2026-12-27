import { useEffect, useId, useRef, useState } from "react";
import { request } from "../../model";
import { moveDestinations } from "../../note-tree";
import { language, msg, t } from "../../text";
import { FolderSolid } from "../art";
import { ChoiceField, Parts, ProjectField, TitleField } from "../form-parts";
import {
  noteTitle,
  noteTitleLimit,
  readTags,
  tagsProblem,
  type Note,
} from "../note/model";
import { Icon } from "../icons";
import { Problem, Sheet } from "../sheet";
import { useTemplates } from "../templates";
import { useAction, useReceipt, useResource, useWorkspace } from "../workspace";
import { placeNote, useDesk, withoutTitle } from "./desk";
import { MarkdownPage } from "./markdown-page";

type NoteTemplate = Pick<Note, "title" | "content" | "blocks" | "tags">;
type Scope = "private" | "project" | "workspace";
/** Documents that Forma brings along, as Markdown in each language. */
interface Starter {
  id: string;
  name: string;
  markdown: string;
}
const starters = {
  en: () => import("./starters/en.json"),
  it: () => import("./starters/it.json"),
  es: () => import("./starters/es.json"),
  fr: () => import("./starters/fr.json"),
  de: () => import("./starters/de.json"),
};
const blank = "blank";
const markdown = "markdown";

interface TextBlock {
  type?: string;
  text?: string;
  attrs?: { level?: number; checked?: boolean };
  content?: TextBlock[];
}
/** The words of a saved template, in the marks that its small page reads. */
function templateText({ blocks, content }: Partial<NoteTemplate>) {
  const words = (block: TextBlock): string =>
    block.text ?? (block.content ?? []).map(words).join(" ");
  if (!blocks) return content ?? "";
  return ((blocks as TextBlock).content ?? [])
    .map((block) =>
      block.type === "heading"
        ? "#".repeat(block.attrs?.level ?? 1) + " " + words(block)
        : block.type === "checklist"
          ? `- [${block.attrs?.checked ? "x" : " "}] ${words(block)}`
          : block.type?.endsWith("_list")
            ? (block.content ?? []).map((item) => "- " + words(item)).join("\n")
            : words(block),
    )
    .join("\n\n");
}

/** Chooses what a document starts from and who reads it, then opens it. */
export function NewNoteSheet({
  title: typed = "",
  project: proposed,
  folder: inFolder,
  created,
}: {
  title?: string;
  /** The folder of the desk that will hold it. */
  folder?: string;
  /** The project on screen, proposed for its readers. */
  project: string;
  created: (sheet: string) => void;
}) {
  const { id: workspace, overview, projects, refresh } = useWorkspace();
  const notes = `workspaces/${workspace}/notes`;
  const form = useId();
  const folder = useDesk(workspace, 0).data?.folders.find(
    ({ id }) => id === inFolder,
  );
  const [title, setTitle] = useState(typed);
  /** "blank", "markdown", or the identifier of a starter or a template. */
  const [start, setStart] = useState(blank);
  const [ready, setReady] = useState<Starter[]>([]);
  const [text, setText] = useState("");
  const [over, setOver] = useState(false);
  // In a shared folder a document is for the same people, unless one decides
  // otherwise.
  const [scope, setScope] = useState<Scope>(
    projects.has(proposed)
      ? "project"
      : folder?.scope === "workspace"
        ? "workspace"
        : "private",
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
  const chosen = templates.data?.find(({ id }) => id === start)?.fields;
  const starter = ready.find(({ id }) => id === start);
  const source = start === markdown ? text : starter?.markdown;
  useEffect(() => {
    let active = true;
    void starters[language()]().then((module) => {
      if (active) setReady(module.default);
    });
    return () => {
      active = false;
    };
  }, []);
  const project = scope === "project" ? projects.get(projectId) : undefined;
  const waiting = start === markdown && !text.trim();

  async function pick(next: File) {
    setInvalid("");
    if (next.size > 65536)
      return setInvalid(
        t(
          "The Markdown file is larger than 64 kB. Split it into several notes.",
        ),
      );
    if (!/\.(md|markdown|txt)$/i.test(next.name))
      return setInvalid(t("Choose a Markdown or text file."));
    setStart(markdown);
    setText(await next.text());
    if (!title.trim())
      setTitle(noteTitle(next.name.replace(/\.(md|markdown)$/i, "").trim()));
  }

  async function submit() {
    setInvalid("");
    const labels = readTags(tags);
    if (!labels) return setInvalid(t(tagsProblem));
    const heading = /^#\s+(.+)$/m.exec(start === markdown ? text : "")?.[1];
    const name =
      title.trim() || noteTitle(heading ?? starter?.name ?? t("Untitled"));
    const fields = {
      parent_id: parent || null,
      title: name,
      ...(chosen?.blocks
        ? { blocks: chosen.blocks }
        : { content: chosen?.content ?? "", blocks: null }),
      tags: labels.length ? labels : (chosen?.tags ?? []),
    };
    const body = JSON.stringify(
      source === undefined
        ? fields
        : {
            title: name,
            markdown: withoutTitle(source, name),
            parent_id: parent || null,
          },
    );
    const saved = await run(
      () =>
        request<Note>(notes + (source === undefined ? "" : "/import"), {
          method: "POST",
          headers: receipt(body),
          body,
        }),
      { 400: msg("There is no Markdown text that can be imported.") },
    );
    if (!saved) return;
    const note = saved.value.id;
    // Without its place the document lies on the desk, where it can be moved.
    if (folder)
      await placeNote(workspace, note, folder.id).then(
        refresh,
        () => undefined,
      );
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
      <Sheet
        place="center"
        title={t("The note is ready")}
        kind={t("New document")}
        object="documents"
      >
        <div>
          <p>
            {t(
              "Sharing it didn’t work, so for now only you can see it. Open it and choose who reads it in “Who sees it”.",
            )}
          </p>
          <div className="actions">
            <button
              type="button"
              className="button primary"
              onClick={() => created("note:" + unshared)}
            >
              {t("Open the note")}
            </button>
          </div>
        </div>
      </Sheet>
    );
  return (
    <Sheet
      place="center"
      title={t("New document")}
      kind={t("New document")}
      project={project}
      object="documents"
      field={
        <TitleField
          form={form}
          placeholder={t("What is it called?")}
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
          {t("Start writing")}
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
        <div
          className="starters"
          role="group"
          aria-label={t("Where you start from")}
        >
          {startChoices(ready, templates.data).map(({ id, name, page }) => (
            <button
              key={id}
              type="button"
              aria-pressed={start === id}
              onClick={() => setStart(id)}
              onDoubleClick={(event) =>
                event.currentTarget.form?.requestSubmit()
              }
            >
              <span className="starter">
                {page && <MarkdownPage small markdown={page} />}
                {id === markdown && <Icon name="download" size={30} />}
              </span>
              {name}
            </button>
          ))}
        </div>
        {start === markdown && (
          <div
            className="markdown-import"
            data-over={over || undefined}
            onDragOver={(event) => {
              if (!event.dataTransfer.types.includes("Files")) return;
              event.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(event) => {
              event.preventDefault();
              setOver(false);
              const next = event.dataTransfer.files[0];
              if (next) void pick(next);
            }}
          >
            <div>
              <label className="field">
                {t("Paste Markdown, or drop a file here")}
                <textarea
                  className="input"
                  rows={12}
                  spellCheck={false}
                  placeholder={"# " + t("Title") + "\n\n- [ ] …"}
                  value={text}
                  onChange={({ target }) => setText(target.value)}
                />
              </label>
              <button
                type="button"
                className="button"
                onClick={() => picker.current?.click()}
              >
                <Icon name="upload" size={18} />
                {t("Choose the file")}
              </button>
              <input
                ref={picker}
                type="file"
                hidden
                aria-label={t("Markdown file to import")}
                accept=".md,.markdown,.txt,text/markdown"
                onChange={(event) => {
                  const next = event.target.files?.[0];
                  event.target.value = "";
                  if (next) void pick(next);
                }}
              />
            </div>
            <MarkdownPage markdown={text} title={title.trim() || undefined} />
          </div>
        )}
        {folder && (
          <p className="starter-place">
            <FolderSolid
              full
              color={projects.get(folder.project_id ?? "")?.color}
            />
            {t("It will be in “{folder}”.", { folder: folder.name })}
          </p>
        )}
        <ChoiceField
          label={t("Who reads it")}
          value={scope}
          choices={[
            ["private", t("Only you")],
            ...(overview.projects.length
              ? ([["project", t("A project")]] as const)
              : []),
            ["workspace", t("The whole workspace")],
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
        <Parts
          open={opened}
          toggle={(part) => {
            const next = new Set(opened);
            if (next.delete(part)) (part === "tags" ? setTags : setParent)("");
            else next.add(part);
            setOpened(next);
          }}
          parts={[
            {
              id: "parent",
              label: t("Inside another note"),
              content: (
                <label className="field">
                  {t("It sits inside")}
                  <select
                    className="input"
                    value={parent}
                    onChange={({ target }) => setParent(target.value)}
                  >
                    <option value="">{t("No note")}</option>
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
              label: t("Tags"),
              content: (
                <label className="field">
                  {t("Tags, separated by commas")}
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
        <Problem>{invalid || problem}</Problem>
      </form>
    </Sheet>
  );
}

/** What a document can start from, in the order of the gallery. */
const startChoices = (
  ready: Starter[],
  own: { id: string; name: string; fields?: NoteTemplate }[] = [],
) => [
  { id: blank, name: t("Blank page"), page: "" },
  { id: markdown, name: t("From Markdown"), page: "" },
  ...own.map(({ id, name, fields }) => ({
    id,
    name,
    page: templateText(fields ?? {}),
  })),
  ...ready.map(({ id, name, markdown: page }) => ({ id, name, page })),
];
