import { useState } from "react";
import { request, type MembershipStatus } from "../../model";
import { FreshSignIn, Problem, Sheet, SheetStatus } from "../sheet";
import {
  useAction,
  useReceipt,
  useResource,
  useScreen,
  useWorkspace,
} from "../workspace";
import { roleLabels, useMember, type Member } from "./members";
import { Confirm, freshReason, stateLabels } from "./parts";
import type { TeamDirectory } from "./teams";

const changes = {
  active: {
    label: "Riattiva l’accesso",
    effect: "Potrà entrare di nuovo in questo workspace.",
    done: "Accesso riattivato.",
  },
  suspended: {
    label: "Sospendi l’accesso",
    effect:
      "Non potrà più entrare in questo workspace finché non riattivi l’accesso. Ciò che ha creato resta dov’è.",
    done: "Accesso sospeso.",
  },
  revoked: {
    label: "Revoca l’accesso",
    effect:
      "Non farà più parte del workspace, dei suoi progetti e dei suoi team. Una revoca non si può annullare.",
    done: "Accesso revocato.",
  },
};

/** Access of one person to this workspace. */
export function MemberSheet({ id }: { id: string }) {
  const { id: workspace, overview, revision } = useWorkspace();
  const { member, error, retry } = useMember(id);
  const teams = useResource<TeamDirectory>(
    overview.canManageWorkspaceTeams
      ? `workspaces/${workspace}/teams?includeDepartments=true`
      : null,
    revision,
  ).data?.teams.filter(({ members }) => members.includes(id));
  return (
    <Sheet title={member?.name ?? "Persona"} kind="Persona" object="profile">
      {member ? (
        <Access member={member} teams={teams} />
      ) : (
        <SheetStatus error={error} retry={retry} />
      )}
    </Sheet>
  );
}

function Access({
  member,
  teams,
}: {
  member: Member;
  teams: TeamDirectory["teams"] | undefined;
}) {
  const { id: workspace, refresh, open } = useWorkspace();
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  const [asking, setAsking] = useState<MembershipStatus | null>(null);
  const [done, setDone] = useState("");
  const { id, name, status, role, revision } = member;
  const offered: MembershipStatus[] = !member.canChangeStatus
    ? []
    : [
        status === "active" ? "suspended" : "active",
        // A handover also revokes the access.
        ...(member.canOffboard ? [] : (["revoked"] as const)),
      ];
  async function save(next: MembershipStatus) {
    setDone("");
    const saved = await run(
      () =>
        request(`workspaces/${workspace}/admin/members/${id}/status`, {
          method: "PUT",
          body: JSON.stringify({ status: next, revision }),
        }),
      {
        422: "Ha ancora responsabilità da passare a qualcuno. Per revocare l’accesso serve la delega al passaggio di consegne.",
      },
    );
    if (!saved) return;
    setAsking(null);
    setDone(changes[next].done);
  }
  return (
    <>
      <section>
        <dl className="facts">
          <dt>Accesso</dt>
          <dd>
            <span className="access" data-state={status}>
              {stateLabels[status]}
            </span>
          </dd>
          <dt>Ruolo</dt>
          <dd>{roleLabels[role]}</dd>
          {teams && (
            <>
              <dt>Team</dt>
              <dd>
                {teams.length
                  ? teams.map((team, index) => (
                      <span key={team.id}>
                        {index > 0 && ", "}
                        <button
                          type="button"
                          className="link"
                          data-opens={"team:" + team.id}
                          onClick={() => open("team:" + team.id)}
                        >
                          {team.name}
                        </button>
                      </span>
                    ))
                  : "Nessuno"}
              </dd>
            </>
          )}
        </dl>
        <div role="status">{done && <p>{done}</p>}</div>
        <Problem>{problem}</Problem>
        {fresh && <FreshSignIn reason={freshReason} confirmed={clear} />}
        {asking && offered.includes(asking) ? (
          <Confirm
            label={`${changes[asking].label} di ${name}`}
            effect={changes[asking].effect}
            action={changes[asking].label}
            busy={busy}
            confirm={() => void save(asking)}
            cancel={() => setAsking(null)}
          />
        ) : (
          (offered.length > 0 || member.canOffboard) && (
            <div className="actions">
              {offered.map((next) => (
                <button
                  key={next}
                  type="button"
                  className="button"
                  onClick={() => {
                    setDone("");
                    setAsking(next);
                  }}
                >
                  {changes[next].label}
                </button>
              ))}
              {member.canOffboard && (
                <button
                  type="button"
                  className="button"
                  data-opens={"handover:" + id}
                  onClick={() => open("handover:" + id)}
                >
                  Passa le consegne e revoca
                </button>
              )}
            </div>
          )
        )}
        {!offered.length &&
          !member.canOffboard &&
          !member.canResetCredentials &&
          status !== "revoked" && (
            <p className="quiet">
              Non hai una delega per cambiare l’accesso di questa persona.
            </p>
          )}
      </section>
      {member.canResetCredentials && (
        <PasswordReset
          id={id}
          name={name}
          path={`workspaces/${workspace}/admin/members/${id}/credential-reset`}
        />
      )}
    </>
  );
}

const outcomes = {
  accepted: "Il link è partito verso l’indirizzo verificato della persona.",
  rejected: "Il servizio di accesso ha rifiutato la richiesta.",
  sending: "L’invio è in corso.",
  delivery_unknown:
    "Il link potrebbe essere già partito, ma l’esito non è confermato.",
};

/** The identity provider sends the link. Nobody here sees a password. */
export function PasswordReset({
  id,
  name,
  path,
}: {
  id: string;
  name: string;
  path: string;
}) {
  const { refresh } = useScreen();
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  const receipt = useReceipt();
  const [asking, setAsking] = useState(false);
  const [outcome, setOutcome] = useState<keyof typeof outcomes | null>(null);
  async function send() {
    // The same key reads the outcome again and never sends a second link.
    const sent = await run(
      () =>
        request<{ status: keyof typeof outcomes }>(path, {
          method: "POST",
          headers: receipt(id),
        }),
      {
        409: "C’è già una richiesta recente per questa persona. Aspetta prima di farne un’altra.",
      },
    );
    if (!sent) return;
    setAsking(false);
    setOutcome(sent.value.status);
  }
  return (
    <section>
      <h3>Password</h3>
      <div role="status">{outcome && <p>{outcomes[outcome]}</p>}</div>
      <Problem>{problem}</Problem>
      {fresh && <FreshSignIn reason={freshReason} confirmed={clear} />}
      {asking ? (
        <Confirm
          label={"Nuova password per " + name}
          effect="Riceverà via email un link per scegliere una nuova password. Tu non vedrai né il link né la password."
          action="Invia il link"
          busy={busy}
          confirm={() => void send()}
          cancel={() => setAsking(false)}
        />
      ) : outcome === null ? (
        <div className="actions">
          <button
            type="button"
            className="button"
            onClick={() => setAsking(true)}
          >
            Invia un link per la password
          </button>
        </div>
      ) : (
        (outcome === "sending" || outcome === "delivery_unknown") && (
          <div className="actions">
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => void send()}
            >
              Controlla l’esito
            </button>
          </div>
        )
      )}
    </section>
  );
}
