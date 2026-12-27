import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { test } from "node:test";
import {
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteObjectsCommand,
  ListObjectsV2Command,
  S3Client,
} from "@aws-sdk/client-s3";
import pg from "pg";
import { startLocalDatabase } from "../scripts/local-database.mjs";
import { captureWorkspaceManifest } from "../scripts/workspace-restore-manifest.mjs";
import { archive, officeParts } from "./helpers/synthetic-office.mjs";
import { syntheticPdf } from "./helpers/synthetic-pdf.mjs";

test(
  "FIN-01/02 · scanned receipt evidence is immutable, tenant-scoped and protected by live delegation",
  { skip: process.env.TEST_ATTACHMENTS !== "1" },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "forma-finance-receipts-"));
    const origin = "http://127.0.0.1:25872";
    const endpoint = new URL(process.env.S3_ENDPOINT);
    assert.ok(["localhost", "127.0.0.1"].includes(endpoint.hostname));
    const Bucket = "finance-receipts-" + randomUUID();
    const storage = new S3Client({
      region: "us-east-1",
      endpoint: endpoint.href,
      forcePathStyle: true,
      credentials: {
        accessKeyId: process.env.S3_ACCESS_KEY_ID,
        secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
      },
    });
    let bucketCreated, cluster, owner, child;
    t.after(async () => {
      try {
        if (child?.exitCode === null && child.signalCode === null) {
          const exited = once(child, "exit");
          child.kill();
          await exited;
        }
        await owner?.end();
        await cluster?.stop();
        if (bucketCreated) {
          const { Contents = [] } = await storage.send(
            new ListObjectsV2Command({ Bucket }),
          );
          if (Contents.length)
            await storage.send(
              new DeleteObjectsCommand({
                Bucket,
                Delete: { Objects: Contents.map(({ Key }) => ({ Key })) },
              }),
            );
          await storage.send(new DeleteBucketCommand({ Bucket }));
        }
      } finally {
        storage.destroy();
        await rm(directory, { recursive: true, force: true });
      }
    });
    await storage.send(new CreateBucketCommand({ Bucket }));
    bucketCreated = true;
    cluster = await startLocalDatabase(directory, 25871);
    const credentials = JSON.parse(
      await readFile(join(directory, "database.json"), "utf8"),
    );
    const connection = new URL(cluster.url);
    connection.username = "local_owner";
    connection.password = credentials.admin;
    owner = new pg.Client({ connectionString: connection.href });
    await owner.connect();
    child = spawn(process.execPath, ["dist/main.js"], {
      env: {
        ...process.env,
        DATABASE_URL: cluster.url,
        NODE_ENV: "test",
        DASHBOARD_LOCAL: "1",
        API_PORT: "25872",
        PUBLIC_ORIGIN: origin,
        S3_BUCKET: Bucket,
      },
      stdio: ["ignore", "ignore", "inherit"],
    });

    async function api(path, actor, method = "GET", body, key) {
      return fetch(origin + "/api/v1/" + path, {
        method,
        headers: {
          Origin: origin,
          Cookie: actor?.cookie ?? "",
          "Content-Type": "application/json",
          ...(key ? { "Idempotency-Key": key } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    }
    let running = false;
    for (let attempt = 0; attempt < 100 && !running; attempt++) {
      running = await api("auth/mode").then(
        (response) => response.ok,
        () => false,
      );
      if (!running) await wait(50);
    }
    assert.ok(running);

    async function signIn() {
      const response = await api("auth/local", null, "POST");
      assert.equal(response.status, 201);
      const cookie = response.headers.get("set-cookie").split(";")[0];
      const digest = createHash("sha256")
        .update(cookie.split("=")[1])
        .digest("hex");
      const {
        rows: [{ user_id: id }],
      } = await owner.query("SELECT user_id FROM sessions WHERE digest=$1", [
        digest,
      ]);
      const { workspaces } = await (await api("me", { cookie })).json();
      return {
        id,
        cookie,
        workspace: workspaces.find(({ name }) => name === "Studio Atlas").id,
      };
    }
    const author = await signIn();
    const approver = await signIn();
    const peer = await signIn();
    const workspace = author.workspace;
    await owner.query(
      "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2),($1,$3)",
      [workspace, approver.id, peer.id],
    );
    await owner.query(
      "INSERT INTO finance_workflow_policies(workspace_id,receipt_policy,cost_center_required,allow_cancel,allow_reimbursement) VALUES($1,'required',false,false,false)",
      [workspace],
    );
    await owner.query(
      "INSERT INTO finance_allowed_currencies(workspace_id,currency,max_amount) VALUES($1,'EUR',100)",
      [workspace],
    );
    await owner.query(
      "INSERT INTO finance_approver_delegations(workspace_id,user_id,expires_at,can_reimburse) VALUES($1,$2,now()+interval '1 hour',false),($1,$3,now()+interval '1 hour',false)",
      [workspace, approver.id, peer.id],
    );
    const workspacePath = "workspaces/" + workspace;
    const expenses = workspacePath + "/finance/expenses";
    const draft = {
      spent_on: "2026-11-28",
      amount: "19.25",
      currency: "EUR",
      category: "Materials",
      description: "Synthetic expense",
    };
    // Until the workspace writes its claim rules, owners keep documents.
    const byRule = async (rule) => {
      await owner.query("DELETE FROM finance_workflow_policies");
      if (rule)
        await owner.query(
          "INSERT INTO finance_workflow_policies(workspace_id,receipt_policy,cost_center_required,allow_cancel,allow_reimbursement) VALUES($1,$2,false,false,false)",
          [workspace, rule],
        );
    };
    async function createDraft() {
      const response = await api(expenses, author, "POST", draft, randomUUID());
      assert.equal(response.status, 201);
      return (await response.json()).id;
    }
    const looseId = await createDraft();
    const loose = `${expenses}/${looseId}/receipts`;
    const workbook = {
      filename: "order.xlsx",
      data: archive(officeParts.xlsx("Synthetic order")).toString("base64"),
    };
    await byRule(null);
    const kept = loose + "/" + randomUUID();
    assert.equal((await api(kept, peer, "PUT", workbook)).status, 404);
    assert.equal((await api(kept, author, "PUT", workbook)).status, 200);
    assert.equal((await api(kept, author)).status, 200);
    assert.equal((await api(kept, peer)).status, 404);
    assert.equal(
      (
        await api(loose + "/" + randomUUID(), author, "PUT", {
          ...workbook,
          data: archive({
            ...officeParts.xlsx("Synthetic order"),
            "xl/vbaProject.bin": "macro",
          }).toString("base64"),
        })
      ).status,
      400,
    );
    await byRule("none");
    assert.equal(
      (await api(loose + "/" + randomUUID(), author, "PUT", workbook)).status,
      404,
    );
    await byRule("required");

    const expenseId = await createDraft();
    const expense = expenses + "/" + expenseId;
    const receipts = expense + "/receipts";
    const claim = { revision: 1, approver_id: approver.id };
    const options = await (
      await api(expenses + "/claim-options", author)
    ).json();
    assert.equal(options.receipt_policy, "required");
    assert.equal(options.receipts_available, true);
    assert.equal(
      (await api(expense + "/claim", author, "POST", claim, randomUUID()))
        .status,
      422,
    );
    assert.equal((await api(receipts, approver)).status, 404);

    const pdf = syntheticPdf("Synthetic finance evidence");
    const body = {
      filename: "private-finance-proof.pdf",
      data: pdf.toString("base64"),
    };
    const id = randomUUID();
    const file = receipts + "/" + id;
    assert.equal((await api(file, peer, "PUT", body)).status, 404);
    const uploaded = await api(file, author, "PUT", body);
    assert.equal(uploaded.status, 200, await uploaded.clone().text());
    assert.deepEqual(await uploaded.json(), {
      id,
      filename: body.filename,
      size_bytes: pdf.length,
      ready: true,
    });
    assert.equal((await api(file, author, "PUT", body)).status, 200);
    assert.equal(
      (await api(file, author, "PUT", { ...body, filename: "replaced.pdf" }))
        .status,
      409,
    );
    assert.equal((await api(file, approver)).status, 404);
    const pendingId = randomUUID();
    const runtime = new pg.Client({ connectionString: cluster.url });
    await runtime.connect();
    try {
      await runtime.query("BEGIN");
      await runtime.query(
        "SELECT set_config('app.user_id',$1,true),set_config('app.workspace_id',$2,true)",
        [author.id, workspace],
      );
      await assert.rejects(
        runtime.query(
          "UPDATE note_attachments SET file_revision=2,sharing_revision=1 WHERE workspace_id=$1 AND id=$2",
          [workspace, id],
        ),
        { code: "PT409" },
      );
      await runtime.query("ROLLBACK");
      await runtime.query("BEGIN");
      await runtime.query(
        "SELECT set_config('app.user_id',$1,true),set_config('app.workspace_id',$2,true)",
        [author.id, workspace],
      );
      await runtime.query(
        `INSERT INTO note_attachments(workspace_id,expense_id,owner_id,id,filename,size_bytes,digest)
         VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [
          workspace,
          expenseId,
          author.id,
          pendingId,
          body.filename,
          pdf.length,
          createHash("sha256").update(pdf).digest("hex"),
        ],
      );
      await runtime.query("COMMIT");
    } finally {
      await runtime.end();
    }
    assert.equal((await api(receipts + "/" + pendingId, author)).status, 404);
    const preSubmit = await (await api(receipts, author)).json();
    assert.equal(
      preSubmit.items.find((item) => item.id === pendingId).ready,
      false,
    );
    assert.equal(
      (await api(expense + "/claim", author, "POST", claim, randomUUID()))
        .status,
      422,
    );
    assert.equal(
      (await api(receipts + "/" + pendingId, author, "DELETE")).status,
      200,
    );
    const search = await (
      await api(
        workspacePath + "/search?type=files&q=private-finance-proof",
        author,
      )
    ).json();
    assert.deepEqual(search.items, []);

    const removedId = randomUUID();
    const removed = receipts + "/" + removedId;
    assert.equal((await api(removed, author, "PUT", body)).status, 200);
    assert.equal((await api(removed, author, "DELETE")).status, 200);
    await owner.query(
      "INSERT INTO storage_retention_delegations(workspace_id,login_name) VALUES($1,session_user)",
      [workspace],
    );
    await owner.query(
      "UPDATE workspace_storage_policies SET retention_days=0 WHERE workspace_id=$1",
      [workspace],
    );
    const {
      rows: [retention],
    } = await owner.query(
      "SELECT reserve_retained_file($1) AS reserved,lock_retained_object($1,$2) AS object",
      [workspace, removedId],
    );
    assert.deepEqual(retention, { reserved: null, object: null });
    assert.equal((await api(removed + "/purge", author, "DELETE")).status, 404);

    const submitted = await api(
      expense + "/claim",
      author,
      "POST",
      claim,
      randomUUID(),
    );
    assert.equal(submitted.status, 201, await submitted.clone().text());
    const delegated = await api(file, approver);
    assert.equal(delegated.status, 200);
    assert.match(delegated.headers.get("content-disposition"), /attachment/);
    assert.deepEqual(Buffer.from(await delegated.arrayBuffer()), pdf);
    const visible = await (await api(receipts, approver)).json();
    assert.deepEqual(visible, {
      enabled: true,
      writable: false,
      removable: false,
      items: [
        { id, filename: body.filename, size_bytes: pdf.length, ready: true },
      ],
    });
    assert.equal((await api(file, peer)).status, 404);
    assert.equal((await api(removed, approver)).status, 404);
    assert.equal((await api(file, author, "DELETE")).status, 404);
    assert.equal(
      (await api(receipts + "/" + randomUUID(), author, "PUT", body)).status,
      404,
    );

    const manifest = await captureWorkspaceManifest(owner, workspace, {
      cutover: true,
      includeObjects: true,
    });
    assert.equal(
      manifest.tables["public.note_attachments (claimed Finance receipts)"]
        .count,
      1,
    );
    const manifestReceipt = manifest.objects.find(({ key }) =>
      key.endsWith(id),
    );
    assert.equal(
      manifestReceipt.key,
      [workspace, "finance-receipts", expenseId, id].join("/"),
    );
    assert.equal(
      manifestReceipt.digest,
      createHash("sha256").update(pdf).digest("hex"),
    );

    await owner.query(
      "DELETE FROM finance_approver_delegations WHERE workspace_id=$1 AND user_id=$2",
      [workspace, approver.id],
    );
    assert.equal((await api(file, approver)).status, 404);
    assert.equal((await api(file, author)).status, 200);
    const crossTenant = file.replace(workspace, approver.workspace);
    assert.notEqual((await api(crossTenant, approver)).status, 200);

    await owner.query(
      "UPDATE finance_workflow_policies SET receipt_policy='optional' WHERE workspace_id=$1",
      [workspace],
    );
    const optional = expenses + "/" + (await createDraft());
    assert.equal(
      (
        await api(
          optional + "/claim",
          author,
          "POST",
          { ...claim, approver_id: peer.id },
          randomUUID(),
        )
      ).status,
      201,
    );
    await owner.query(
      "UPDATE finance_workflow_policies SET receipt_policy='none' WHERE workspace_id=$1",
      [workspace],
    );
    const disabled = expenses + "/" + (await createDraft()) + "/receipts";
    assert.deepEqual(await (await api(disabled, author)).json(), {
      enabled: false,
    });
    assert.equal(
      (await api(disabled + "/" + randomUUID(), author, "PUT", body)).status,
      404,
    );
  },
);
