import { useState } from "react";
import { request } from "../../model";
import { msg, t } from "../../text";
import { Confirm } from "../amministrazione/parts";
import { useResource, useScreen } from "../workspace";
import { News, useChange, useField } from "./parts";
import { SubjectSheet } from "./subject-sheet";

interface Domain {
  hostname: string | null;
  challenge: string | null;
  verified_at: string | null;
  revision: number;
}

export function DomainSheet({ workspace }: { workspace: string }) {
  const { revision } = useScreen();
  const path = `platform/workspaces/${workspace}/domain`;
  const resource = useResource<Domain>(path, revision);
  return (
    <SubjectSheet
      title={t("Domain")}
      object="globe"
      workspace={workspace}
      resource={resource}
    >
      {(domain) => <DomainForm path={path} domain={domain} />}
    </SubjectSheet>
  );
}

function DomainForm({ path, domain }: { path: string; domain: Domain }) {
  const change = useChange({
    400: msg("Type a full address, for example work.example.com."),
    409: msg(
      "This domain is already in use, or the configuration has changed meanwhile.",
    ),
  });
  const verification = useChange({
    409: msg(
      "The record can’t be found yet. After you add it, it may take a few hours.",
    ),
  });
  const field = useField(domain.hostname ?? "");
  const [removing, setRemoving] = useState(false);
  const typed = field.value.trim().toLowerCase();
  const save = (hostname: string | null, message: string) =>
    change
      .save(
        () =>
          request<Domain>(path, {
            method: "PUT",
            body: JSON.stringify({ hostname, revision: domain.revision }),
          }),
        message,
      )
      .then((saved) => {
        if (!saved) return;
        verification.clear();
        field.reset();
        setRemoving(false);
      });
  return (
    <>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save(typed, t("Domain saved. Now prove that it’s yours."));
        }}
      >
        <div className="with-button">
          <label className="field">
            {t("Domain")}
            <input
              className="input"
              required
              maxLength={253}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder={t("work.example.com")}
              value={field.value}
              onChange={({ target }) => field.change(target.value)}
            />
          </label>
          <button
            className="button"
            disabled={change.busy || !typed || typed === domain.hostname}
          >
            {t("Save the domain")}
          </button>
        </div>
        {field.news && (
          <News value={domain.hostname ?? t("None")} adopt={field.reset} />
        )}
        {change.feedback}
      </form>
      {domain.hostname && (
        <section>
          <h3>{domain.verified_at ? t("Verified") : t("To verify")}</h3>
          {domain.verified_at ? (
            <p>
              {t("You’ve proved that {hostname} is yours.", {
                hostname: domain.hostname,
              })}
            </p>
          ) : (
            <>
              <p>{t("Add this TXT record where you manage the domain.")}</p>
              <dl className="facts dns-record">
                <dt>{t("Name")}</dt>
                <dd>
                  <code>_forma.{domain.hostname}</code>
                </dd>
                <dt>{t("Value")}</dt>
                <dd>
                  <code>forma-domain={domain.challenge}</code>
                </dd>
              </dl>
            </>
          )}
          {verification.feedback}
          {removing ? (
            <Confirm
              label={t("Remove {hostname}?", { hostname: domain.hostname })}
              effect={t(
                "No one can enter from this address any more. To put it back, you’ll need to verify it again.",
              )}
              action={t("Remove the domain")}
              busy={change.busy}
              confirm={() => void save(null, t("Domain removed."))}
              cancel={() => setRemoving(false)}
            />
          ) : (
            <div className="actions">
              {!domain.verified_at && (
                <button
                  type="button"
                  className="button primary"
                  disabled={verification.busy}
                  onClick={() =>
                    void verification.save(
                      () =>
                        request(path + "/verify", {
                          method: "POST",
                          body: JSON.stringify({ revision: domain.revision }),
                        }),
                      t("Domain verified."),
                    )
                  }
                >
                  {t("Verify the record")}
                </button>
              )}
              <button
                type="button"
                className="button"
                onClick={() => setRemoving(true)}
              >
                {t("Remove the domain")}
              </button>
            </div>
          )}
        </section>
      )}
    </>
  );
}
