import { SectionStatus } from "../amministrazione/parts";
import type { Emblem } from "../art";
import { Sheet, SheetStatus } from "../sheet";
import { usePlaceName, type Kind } from "./parts";

/** One subject of a workspace. The heading always says which workspace. */
export function SubjectSheet<T>({
  title,
  object,
  workspace,
  kind = "workspace",
  name,
  resource: { data, error, retry },
  children,
}: {
  title: string;
  object: Emblem;
  /** The workspace, or the holding when the kind says so. */
  workspace: string;
  kind?: Kind;
  /** Known already, for readers who cannot list the place. */
  name?: string;
  resource: { data?: T; error?: number; retry: () => void };
  children: (data: T) => React.ReactNode;
}) {
  const listed = usePlaceName(workspace, kind);
  return (
    <Sheet title={title} kind={name ?? listed} object={object}>
      {error === 428 ? (
        <SectionStatus error={error} retry={retry} />
      ) : data === undefined ? (
        <SheetStatus error={error} retry={retry} />
      ) : (
        children(data)
      )}
    </Sheet>
  );
}
