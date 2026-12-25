// Local development only. Each browser receives its own isolated synthetic workspaces.
import type { PoolClient } from "pg";
import { randomUUID } from "node:crypto";

const examples = [
  [
    "Design system",
    "Design",
    "violet",
    "Validare i componenti",
    "Aggiornare i token colore",
  ],
  [
    "Portale clienti",
    "Prodotto",
    "blue",
    "Rivedere il flusso di accesso",
    "Verificare la navigazione",
  ],
  [
    "Piano editoriale",
    "Marketing",
    "amber",
    "Preparare il brief editoriale",
    "Revisionare il calendario",
  ],
  [
    "Operations hub",
    "Operations",
    "teal",
    "Confermare le milestone",
    "Allineare il piano operativo",
  ],
];

export async function createFixtures(db: PoolClient) {
  const user = (
    await db.query(
      "INSERT INTO identities(issuer,subject,name) VALUES('local-development',$1,'Studio') RETURNING id",
      [randomUUID()],
    )
  ).rows[0].id;
  for (const name of ["Studio Atlas", "Laboratorio"]) {
    const workspace = (
      await db.query("INSERT INTO workspaces(name) VALUES($1) RETURNING id", [
        name,
      ])
    ).rows[0].id;
    await db.query(
      "INSERT INTO workspace_modules VALUES ($1,'projects'),($1,'tasks'),($1,'calendar'),($1,'notes'),($1,'storage')",
      [workspace],
    );
    await db.query(
      "INSERT INTO memberships(workspace_id,user_id,may_create_projects) VALUES($1,$2,true)",
      [workspace, user],
    );
    await db.query(
      "SELECT set_config('app.workspace_id',$1,true),set_config('app.user_id',$2,true)",
      [workspace, user],
    );
    await db.query("INSERT INTO workspace_team_managers VALUES($1,$2)", [
      workspace,
      user,
    ]);
    await db.query(
      "INSERT INTO workspace_admin_roles(workspace_id,user_id) VALUES($1,$2)",
      [workspace, user],
    );
    await db.query("INSERT INTO workspace_calendar_publishers VALUES($1,$2)", [
      workspace,
      user,
    ]);
    await db.query(
      "INSERT INTO workspace_member_directory_readers(workspace_id,user_id) VALUES($1,$2)",
      [workspace, user],
    );
    await db.query(
      "INSERT INTO workspace_membership_audit_readers(workspace_id,user_id) VALUES($1,$2)",
      [workspace, user],
    );
    await db.query(
      "INSERT INTO workspace_invitation_managers(workspace_id,user_id) VALUES($1,$2)",
      [workspace, user],
    );
    await db.query(
      "INSERT INTO workspace_storage_policies(workspace_id,quota_bytes,retention_days) VALUES($1,104857600,30)",
      [workspace],
    );
    await db.query("INSERT INTO workspace_storage_managers VALUES($1,$2)", [
      workspace,
      user,
    ]);
    await db.query(
      "INSERT INTO workspace_storage_quota_delegations(workspace_id,user_id,max_quota_bytes) VALUES($1,$2,268435456)",
      [workspace, user],
    );
    if (name !== "Studio Atlas") continue;
    await db.query(
      "INSERT INTO workspace_settings_audit_readers(workspace_id,user_id,expires_at) VALUES($1,$2,now()+interval '30 days')",
      [workspace, user],
    );
    await db.query("INSERT INTO workspace_modules VALUES ($1,'finance')", [
      workspace,
    ]);
    if (process.env.LOCAL_MEETINGS_FIXTURES === "1")
      await db.query(
        "INSERT INTO workspace_modules(workspace_id,module) VALUES ($1,'meetings')",
        [workspace],
      );
    if (process.env.LOCAL_CHAT_FIXTURES === "1")
      await db.query(
        "INSERT INTO workspace_modules(workspace_id,module) VALUES ($1,'chat')",
        [workspace],
      );
    await db.query(
      "INSERT INTO workspace_timezone_delegations(workspace_id,user_id) VALUES($1,$2)",
      [workspace, user],
    );
    await db.query(
      "INSERT INTO workspace_module_delegations(workspace_id,user_id,module) SELECT $1,$2,module FROM workspace_modules WHERE workspace_id=$1",
      [workspace, user],
    );
    const peer = await db.query(
      "INSERT INTO identities(issuer,subject,name) VALUES('local-development',$1,'Collaboratore demo') RETURNING id",
      [randomUUID()],
    );
    await db.query(
      "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
      [workspace, peer.rows[0].id],
    );
    await db.query(
      "INSERT INTO workspace_membership_lifecycle_grants(workspace_id,operator_id,member_id) VALUES($1,$2,$3)",
      [workspace, user, peer.rows[0].id],
    );
    await db.query(
      "INSERT INTO workspace_calendar_publisher_delegations(workspace_id,operator_id,member_id) VALUES($1,$2,$3)",
      [workspace, user, peer.rows[0].id],
    );
    for (const [
      index,
      [project, category, color, first, second],
    ] of examples.entries()) {
      const id = (
        await db.query(
          "INSERT INTO projects(workspace_id,name,category,color) VALUES($1,$2,$3,$4) RETURNING id",
          [workspace, project, category, color],
        )
      ).rows[0].id;
      for (let i = 0; i < 10; i++) {
        const completed = i >= 2 + index;
        const age = (i * 3 + index * 5) % 15;
        const title = [
          first,
          second,
          "Raccogliere feedback",
          "Condividere la revisione",
          "Finalizzare i dettagli",
          "Verificare i requisiti",
          "Rivedere la proposta",
          "Pianificare il rilascio",
          "Aggiornare la documentazione",
          "Confermare gli obiettivi",
        ][i];
        await db.query(
          `INSERT INTO tasks(workspace_id,owner_id,project_id,title,due,priority,created_at,completed_at,uncompleted_status)
          VALUES($1,$2,$3,$4,current_date+$5::int,$6,now()-$7::int*interval '1 day',
          CASE WHEN $8::boolean THEN now()-$9::int*interval '1 day' END,$10)`,
          [
            workspace,
            user,
            id,
            title,
            completed ? -age : index + i,
            ["Alta", "Media", "Bassa"][(i + index) % 3],
            age + 3,
            completed,
            age,
            completed
              ? "todo"
              : ["todo", "in_progress", "in_review", "backlog"][
                  (index + i) % 4
                ],
          ],
        );
      }
    }
  }
  return user as string;
}
