import { initials } from "./rail";

export interface PersonSummary {
  id: string;
  name: string;
  /** What the person does, in their own words. */
  title?: string;
  /** Revision of the photo, when there is one. */
  photo?: number;
}

export const photoAddress = (workspace: string, id: string, photo: number) =>
  `/api/v1/workspaces/${workspace}/people/${id}/photo?v=${photo}`;

/** Photo or initials. The name always stands beside it, so it is decorative. */
export function Face({
  person,
  workspace,
}: {
  person: Pick<PersonSummary, "name" | "photo"> & { id?: string };
  workspace: string;
}) {
  return (
    <span className="face" aria-hidden="true">
      {initials(person.name)}
      {person.id && person.photo !== undefined && (
        <img
          src={photoAddress(workspace, person.id, person.photo)}
          alt=""
          // The initials stay when the photo is no longer available.
          onError={({ currentTarget }) => {
            currentTarget.hidden = true;
          }}
        />
      )}
    </span>
  );
}

export const personSheet = (id: string) => "person:" + id;

/** A person in a list. The whole row opens the card. */
export function PersonRow({
  person,
  workspace,
  open,
  children,
}: {
  person: PersonSummary;
  workspace: string;
  open: (sheet: string) => void;
  /** Facts below the name. The job title is the default. */
  children?: React.ReactNode;
}) {
  return (
    <button
      type="button"
      className="person"
      data-opens={personSheet(person.id)}
      onClick={() => open(personSheet(person.id))}
    >
      <Face person={person} workspace={workspace} />
      <span>
        <strong>{person.name}</strong>
        {children ?? (person.title && <span>{person.title}</span>)}
      </span>
    </button>
  );
}
