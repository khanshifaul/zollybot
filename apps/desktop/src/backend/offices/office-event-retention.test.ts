// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCauseEffect } from "../effect-boundary";
import { OfficeTaskStore } from "../office-tasks/office-task-store";
import { ZollyBotDatabase } from "../zollybot-database";
import { pruneClosedOfficeTaskHistory } from "./office-event-retention";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const DAY_MS = 24 * 60 * 60_000;

async function database(): Promise<ZollyBotDatabase> {
  const root = await mkdtemp(join(tmpdir(), "zollybot-retention-"));
  roots.push(root);
  const database = new ZollyBotDatabase(root);
  await runCauseEffect(database.initialize());
  database.connection
    .prepare(
      "INSERT INTO offices (id, repo_path, name, remote, base_branch, created_at, last_opened_at) VALUES ('o1','/repo','R',NULL,'main',1,NULL)",
    )
    .run();
  return database;
}

function count(database: ZollyBotDatabase, sql: string, taskId: string): number {
  const row = database.connection.prepare(sql).get(taskId);
  return row && typeof row === "object" && "c" in row ? Number(row.c) : 0;
}

const taskEvents = "SELECT count(*) AS c FROM office_task_events WHERE task_id = ?";
const taskEventsInLog =
  "SELECT count(*) AS c FROM orchestration_events WHERE aggregate_type = 'office-task' AND aggregate_id = ?";

describe("office history retention", () => {
  it("drops the trail of a task that closed long ago and keeps every other trail", async () => {
    const d = await database();
    const store = new OfficeTaskStore(d);
    const old = store.create({ officeId: "o1", title: "Old", brief: "B" });
    store.setStatus(old.id, "done");
    store.recordEvent(old.id, "closed");
    const recent = store.create({ officeId: "o1", title: "Recent", brief: "B" });
    store.setStatus(recent.id, "done");
    store.recordEvent(recent.id, "closed");
    const open = store.create({ officeId: "o1", title: "Open", brief: "B" });
    store.recordEvent(open.id, "queued");
    d.connection
      .prepare("UPDATE office_tasks SET updated_at = ? WHERE id = ?")
      .run(new Date(Date.now() - 40 * DAY_MS).toISOString(), old.id);
    expect(count(d, taskEvents, old.id)).toBeGreaterThan(0);
    expect(count(d, taskEventsInLog, old.id)).toBeGreaterThan(0);

    const pruned = pruneClosedOfficeTaskHistory(d.connection);

    expect(pruned.events).toBe(1);
    expect(pruned.orchestrationEvents).toBeGreaterThan(0);
    expect(count(d, taskEvents, old.id)).toBe(0);
    expect(count(d, taskEventsInLog, old.id)).toBe(0);
    // The task row and its neighbours survive: only the trail of a long-closed task is dropped.
    expect(store.get(old.id)?.status).toBe("done");
    expect(count(d, taskEvents, recent.id)).toBe(1);
    expect(count(d, taskEvents, open.id)).toBe(1);
    d.close();
  });

  it("never touches a task that is still open, however old it is", async () => {
    const d = await database();
    const store = new OfficeTaskStore(d);
    const open = store.create({ officeId: "o1", title: "Stuck", brief: "B" });
    store.recordEvent(open.id, "queued");
    d.connection
      .prepare("UPDATE office_tasks SET updated_at = ? WHERE id = ?")
      .run(new Date(Date.now() - 90 * DAY_MS).toISOString(), open.id);

    const pruned = pruneClosedOfficeTaskHistory(d.connection);

    expect(pruned).toEqual({ events: 0, orchestrationEvents: 0 });
    expect(count(d, taskEvents, open.id)).toBe(1);
    expect(count(d, taskEventsInLog, open.id)).toBeGreaterThan(0);
    d.close();
  });
});
