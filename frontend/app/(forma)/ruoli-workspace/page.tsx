"use client";
import { useEffect, useState } from "react";
import { request, type Profile } from "../../model";
import { PlatformFrame } from "../../platform-frame";
import { WorkspaceScopedRoles } from "../../workspace-scoped-roles";

export default function WorkspaceRolesPage() {
  const [workspaces, setWorkspaces] = useState<NonNullable<
    Profile["delegated_workspaces"]
  > | null>(null);
  const [workspace, setWorkspace] = useState("");
  const [problem, setProblem] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    request<Profile>("me", { signal: abort.signal }).then(
      (profile) => {
        if (!abort.signal.aborted) {
          setWorkspaces(profile.delegated_workspaces ?? []);
          setWorkspace(profile.delegated_workspaces?.[0]?.id ?? "");
        }
      },
      () => {
        if (!abort.signal.aborted) setProblem(true);
      },
    );
    return () => abort.abort();
  }, []);
  return (
    <PlatformFrame>
      <main className="content workspace-governance">
        <header className="page-heading">
          <h1>Ruoli assegnati</h1>
          <a href="/precedente" className="secondary">
            Torna a Forma
          </a>
        </header>
        <section className="card">
          {problem && (
            <p role="alert">Accesso indisponibile. Accedi a Forma e riprova.</p>
          )}
          {workspaces &&
            (workspaces.length ? (
              <label>
                Workspace assegnato
                <select
                  value={workspace}
                  onChange={(event) => setWorkspace(event.target.value)}
                >
                  {workspaces.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <p>Nessun workspace assegnato.</p>
            ))}
          {!problem && !workspaces && (
            <p role="status">Caricamento dei workspace…</p>
          )}
          {workspace && (
            <WorkspaceScopedRoles key={workspace} workspace={workspace} />
          )}
        </section>
      </main>
    </PlatformFrame>
  );
}
