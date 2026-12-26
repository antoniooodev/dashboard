import { useRef, useState } from "react";
import { request } from "../../model";
import { msg, t } from "../../text";
import { Outdated, useDraft } from "../draft";
import { Problem } from "../sheet";
import { useResource, useScreen } from "../workspace";
import { useChange } from "./parts";
import { SubjectSheet } from "./subject-sheet";

interface Look {
  /** Saved back unchanged: on screen a color always means a project. */
  palette: string | null;
  monogram: string | null;
  revision: number;
}

export function LookSheet({ workspace }: { workspace: string }) {
  const { revision } = useScreen();
  const path = `platform/workspaces/${workspace}/branding`;
  const look = useResource<Look>(path, revision);
  const logo = useResource<Logo>(path + "/logo", revision);
  return (
    <SubjectSheet
      title={t("Look")}
      object="brush"
      workspace={workspace}
      resource={look}
    >
      {(data) => (
        <>
          <LookForm path={path} look={data} />
          {logo.data && <LogoForm path={path + "/logo"} logo={logo.data} />}
        </>
      )}
    </SubjectSheet>
  );
}

function LookForm({ path, look }: { path: string; look: Look }) {
  const change = useChange();
  const { draft, setDraft, base, dirty, outdated, adopt } = useDraft(look);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void change
          .save(
            () =>
              request<Look>(path, {
                method: "PUT",
                body: JSON.stringify({
                  palette: draft.palette,
                  monogram: draft.monogram,
                  revision: base.revision,
                }),
              }),
            t("Look saved."),
          )
          .then((saved) => saved && adopt(saved.value));
      }}
    >
      <label className="field">
        {t("Initials")}
        <input
          className="input"
          maxLength={3}
          pattern="[A-Z0-9]{1,3}"
          autoComplete="off"
          aria-describedby="monogram-help"
          value={draft.monogram ?? ""}
          onChange={({ target }) =>
            setDraft({
              ...draft,
              monogram: target.value.toUpperCase() || null,
            })
          }
        />
      </label>
      <p className="quiet" id="monogram-help">
        {t(
          "Up to three letters or digits. Without them, the initials of the name are used.",
        )}
      </p>
      {change.feedback}
      {outdated && <Outdated adopt={() => adopt()} />}
      <div className="actions">
        <button className="button primary" disabled={change.busy || !dirty}>
          {t("Save")}
        </button>
      </div>
    </form>
  );
}

interface Logo {
  revision: number;
  has_logo: boolean;
}
const readPng = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1]);
    reader.onerror = () => reject(new Error("Cannot read the logo."));
    reader.readAsDataURL(file);
  });

function LogoForm({ path, logo }: { path: string; logo: Logo }) {
  const change = useChange({
    400: msg("Choose a valid PNG image, 512 × 512 pixels at most."),
    503: msg(
      "The antivirus check isn’t available, so the logo wasn’t uploaded. Try again later.",
    ),
  });
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const large = file !== null && (file.size < 1 || file.size > 65536);
  async function save(next: File | null) {
    const saved = await change.save(
      async () =>
        request<Logo>(path, {
          method: "PUT",
          body: JSON.stringify({
            revision: logo.revision,
            png: next && (await readPng(next)),
          }),
        }),
      next ? t("Logo uploaded.") : t("Logo removed."),
    );
    if (!saved) return;
    if (input.current) input.current.value = "";
    setFile(null);
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (file && !large) void save(file);
      }}
    >
      <label className="field">
        {logo.has_logo ? t("Change the logo") : t("Logo")}
        <input
          ref={input}
          className="input"
          type="file"
          accept=".png,image/png"
          onChange={({ target }) => {
            change.clear();
            setFile(target.files?.[0] ?? null);
          }}
        />
      </label>
      <p className="quiet">
        {t(
          "PNG up to 512 × 512 pixels and 64 KB. The people in the workspace see it.",
        )}
      </p>
      <Problem>
        {large ? t("The file is larger than 64 KB. Choose a smaller one.") : ""}
      </Problem>
      {change.feedback}
      <div className="actions">
        <button className="button" disabled={change.busy || !file || large}>
          {t("Upload the logo")}
        </button>
        {logo.has_logo && (
          <button
            type="button"
            className="button"
            disabled={change.busy}
            onClick={() => void save(null)}
          >
            {t("Remove the logo")}
          </button>
        )}
      </div>
    </form>
  );
}
