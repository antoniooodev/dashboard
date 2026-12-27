import { useEffect, useRef } from "react";
import { t } from "../../text";
import { FolderSolid } from "../art";
import { Icon } from "../icons";
import { useWorkspace } from "../workspace";
import { extensionOf, itemCount, type DeskItem } from "./desk";

/** Small pictures load as they are. A larger file shows its format. */
const pictureLimit = 3e6;

/** What an item looks like: a folder, a sheet of words, a picture or a format. */
export function ItemPicture({ item }: { item: DeskItem }) {
  const { id, projects } = useWorkspace();
  if (item.kind === "folder") {
    const { project_id, scope } = item.folder;
    const project = projects.get(project_id ?? "");
    return (
      <span className="desk-folder" aria-hidden="true">
        <FolderSolid full={item.count > 0} color={project?.color} />
        {!project && scope === "workspace" && <Icon name="globe" size={18} />}
      </span>
    );
  }
  const project = projects.get(
    (item.kind === "note" ? item.note.project_id : null) ?? "",
  );
  if (item.kind === "note")
    return (
      <span
        className="desk-page"
        data-color={project?.color ?? "none"}
        aria-hidden="true"
      >
        <b>{item.name}</b>
        <span>{item.note.excerpt}</span>
        {item.note.favorite && <Icon name="star" size={14} />}
      </span>
    );
  const format = extensionOf(item.name).slice(1).toLowerCase();
  const { folder_id, size_bytes, file_revision } = item.file;
  if (/^(png|jpe?g)$/.test(format) && size_bytes < pictureLimit)
    return (
      <span className="desk-photo" aria-hidden="true">
        <img
          src={`/api/v1/workspaces/${id}/storage/folders/${folder_id}/files/${item.id}?v=${file_revision}`}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
        />
      </span>
    );
  return (
    <span className="desk-page" data-format={format} aria-hidden="true">
      <i>{format.toUpperCase()}</i>
    </span>
  );
}

const kindName = (item: DeskItem) =>
  item.kind === "folder"
    ? t("Folder")
    : item.kind === "note"
      ? t("Note")
      : extensionOf(item.name).slice(1).toUpperCase();

/** The words under an icon, and what the ear needs to tell it from others. */
export const ItemName = ({ item }: { item: DeskItem }) => (
  <>
    <span className="visually-hidden">{kindName(item)} </span>
    <strong>{item.name}</strong>
    {item.kind === "folder" && <small>{itemCount(item.count)}</small>}
  </>
);

/** Writes a name in place. Enter or leaving keeps it, and Escape does not. */
export function NameField({
  value,
  label,
  maxLength,
  done,
}: {
  value: string;
  label: string;
  maxLength: number;
  /** Null leaves the name as it was. */
  done: (name: string | null) => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  const settled = useRef(false);
  useEffect(() => {
    field.current!.focus();
    field.current!.select();
  }, []);
  function settle(name: string | null) {
    if (settled.current) return;
    settled.current = true;
    done(name);
  }
  return (
    <input
      ref={field}
      className="desk-name"
      aria-label={label}
      defaultValue={value}
      maxLength={maxLength}
      autoComplete="off"
      onPointerDown={(event) => event.stopPropagation()}
      onBlur={({ target }) => settle(target.value.trim() || null)}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter")
          settle(event.currentTarget.value.trim() || null);
        else if (event.key === "Escape") {
          event.preventDefault();
          settle(null);
        }
      }}
    />
  );
}
