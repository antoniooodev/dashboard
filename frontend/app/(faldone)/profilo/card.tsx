import { useRef, useState } from "react";
import { request } from "../../model";
import { squarePhoto } from "../../photo-receipt";
import { msg, t } from "../../text";
import { AreaObject } from "../art";
import { SectionStatus } from "../amministrazione/parts";
import { Outdated, useDraft } from "../draft";
import { Face } from "../person";
import { AreaSection } from "../places";
import { Problem } from "../sheet";
import { useAction, useResource, useWorkspace } from "../workspace";

export interface OwnCard {
  title: string;
  about: string;
  photo: number | null;
  version: number;
}
const conflict = msg(
  "The profile has changed elsewhere meanwhile. Nothing was saved.",
);

/** What colleagues read when they open this person. */
export function CardSection() {
  const { revision } = useWorkspace();
  const { data, error, retry } = useResource<OwnCard>("me/card", revision);
  return (
    <AreaSection
      object="profile"
      title={t("Your profile")}
      summary={t(
        "The people in your workspaces see it. External guests don’t.",
      )}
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
    setDone(t("Saved."));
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
        400: msg("This image can’t be used. Try another one."),
        409: conflict,
        503: msg(
          "The antivirus check isn’t active, so the photo can’t be changed for now.",
        ),
      },
    );
    if (!saved) return;
    // The photo moves the revision, but the text being typed stays.
    if (base.revision === card.version) {
      adopt(stored(saved.value));
      if (dirty) setDraft({ ...draft, revision: saved.value.version });
    }
    setDone(png ? t("Photo updated.") : t("Photo removed."));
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
      <section className="badge night" aria-label={t("Photo")}>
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
              {card.photo === null ? t("Add a photo") : t("Change photo")}
            </button>
            <button
              type="button"
              className="button"
              data-opens="figure:"
              onClick={() => open("figure:")}
            >
              {t("Choose a figure")}
            </button>
            {card.photo !== null && (
              <button
                type="button"
                className="button"
                disabled={picture.busy}
                onClick={() => void changePhoto(null)}
              >
                {t("Remove the photo")}
              </button>
            )}
          </div>
          <input
            ref={file}
            type="file"
            accept="image/*"
            className="visually-hidden"
            tabIndex={-1}
            aria-label={t("Profile photo")}
            onChange={({ target }) => {
              const photo = target.files?.[0];
              target.value = "";
              void choose(photo);
            }}
          />
          <p className="quiet">
            {t(
              "It’s cropped to the center and hidden data, such as the place, is removed.",
            )}
          </p>
          <Problem>
            {unreadable
              ? t("Couldn’t read this image. Try another one.")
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
          {t("What you do")}
          <input
            className="input"
            maxLength={80}
            autoComplete="organization-title"
            placeholder={t("For example: designer")}
            value={draft.title}
            onChange={({ target }) => {
              setDone("");
              setDraft({ ...draft, title: target.value });
            }}
          />
        </label>
        <label className="field">
          {t("Something about you")}
          <textarea
            className="input"
            rows={3}
            maxLength={280}
            placeholder={t(
              "For example: when to find you, what to ask you about",
            )}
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
            {t("Save the profile")}
          </button>
        </div>
      </form>
    </div>
  );
}
