// @vitest-environment node
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCauseEffect } from "../effect-boundary";
import { ZollyBotDatabase } from "../zollybot-database";
import { pruneChannelEventLog, pruneOrphanedReceipts, pruneProviderHistory } from "./history-retention";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const DAY_MS = 24 * 60 * 60_000;

async function database(): Promise<ZollyBotDatabase> {
  const root = await mkdtemp(join(tmpdir(), "zollybot-history-"));
  roots.push(root);
  const database = new ZollyBotDatabase(root);
  await runCauseEffect(database.initialize());
  return database;
}

function channelEvent(database: ZollyBotDatabase, channelId: string, at: number): number {
  const commandId = `test:channel:${randomUUID()}`;
  database.dispatch(
    commandId,
    [{ aggregateType: "channel", aggregateId: channelId, eventType: "channel.changed", payload: { channel: {} } }],
    () => null,
  );
  const row = database.connection.prepare("SELECT max(sequence) AS s FROM orchestration_events").get();
  const sequence = row && typeof row === "object" && "s" in row ? Number(row.s) : 0;
  database.connection
    .prepare("UPDATE orchestration_events SET occurred_at = ? WHERE sequence = ?")
    .run(new Date(at).toISOString(), sequence);
  return sequence;
}

function channelCount(database: ZollyBotDatabase, channelId: string): number {
  const row = database.connection
    .prepare("SELECT count(*) AS c FROM orchestration_events WHERE aggregate_type = 'channel' AND aggregate_id = ?")
    .get(channelId);
  return row && typeof row === "object" && "c" in row ? Number(row.c) : -1;
}

describe("channel event retention", () => {
  it("keeps the newest snapshots per channel and drops the rest", async () => {
    const d = await database();
    const now = Date.now();
    for (let index = 0; index < 600; index += 1) channelEvent(d, "channel-a", now - (600 - index) * 60_000);
    channelEvent(d, "channel-b", now - 30 * DAY_MS);

    expect(pruneChannelEventLog(d.connection, { keepPerAggregate: 500, keepRecentMs: 0 })).toBe(100);

    expect(channelCount(d, "channel-a")).toBe(500);
    // A quiet channel keeps its one snapshot: the cap is per channel, not across the log.
    expect(channelCount(d, "channel-b")).toBe(1);
    d.close();
  });

  it("never deletes the live tail", async () => {
    const d = await database();
    const now = Date.now();
    for (let index = 0; index < 20; index += 1) channelEvent(d, "channel-a", now - index * 60_000);

    expect(pruneChannelEventLog(d.connection, { keepPerAggregate: 1, keepRecentMs: 60 * 60_000 })).toBe(0);
    d.close();
  });
});

describe("provider history retention", () => {
  it("drops history abandoned for days and keeps a live import", async () => {
    const d = await database();
    const thread = "thread-1";
    d.connection
      .prepare(
        "INSERT INTO projection_threads (thread_id, agent_id, title, active_turn_id, created_at, updated_at, last_event_sequence) VALUES (?,?,?,?,?,?,?)",
      )
      .run(thread, "agent-1", "T", null, "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z", 0);
    const longAgo = new Date(Date.now() - 30 * DAY_MS).toISOString();
    const justNow = new Date(Date.now() - 60_000).toISOString();
    for (const [sessionId, state, at] of [
      ["s-old", "complete", longAgo],
      ["s-live", "active", justNow],
    ] as const) {
      d.connection
        .prepare(
          "INSERT INTO provider_history_imports (session_id, thread_id, provider, external_session_id, cursor_json, state, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)",
        )
        .run(sessionId, thread, "claude", sessionId, null, state, at, at);
    }
    const staging = d.connection.prepare(
      "INSERT INTO provider_history_staging (session_id, turn_id, item_key, item_index, item_json, imported, updated_at) VALUES (?,?,?,?,?,?,?)",
    );
    staging.run("s-old", "t1", "k1", 0, "{}", 1, longAgo);
    staging.run("s-live", "t2", "k2", 0, "{}", 0, justNow);
    const turns = d.connection.prepare(
      "INSERT INTO provider_history_turns (session_id, turn_id, turn_status, turn_started_at, complete, imported, updated_at) VALUES (?,?,?,?,?,?,?)",
    );
    turns.run("s-old", "t1", "done", 0, 1, 1, longAgo);
    turns.run("s-live", "t2", null, 0, 0, 0, justNow);

    const pruned = pruneProviderHistory(d.connection);

    expect(pruned.items).toBe(1);
    expect(pruned.turns).toBe(1);
    expect(pruned.imports).toBe(1);
    const imports = d.connection
      .prepare("SELECT session_id FROM provider_history_imports ORDER BY session_id")
      .all()
      .map((row) => (row && typeof row === "object" && "session_id" in row ? String(row.session_id) : ""));
    expect(imports).toEqual(["s-live"]);
    d.close();
  });
});

describe("receipt retention", () => {
  it("drops a receipt whose event is gone and keeps the one that still has it", async () => {
    const d = await database();
    channelEvent(d, "channel-a", Date.now());
    d.connection
      .prepare(
        "INSERT INTO orchestration_command_receipts (command_id, accepted_at, first_sequence, last_sequence, result_json) VALUES (?,?,?,?,?)",
      )
      .run("orphan-command", new Date().toISOString(), 0, 0, "{}");

    expect(pruneOrphanedReceipts(d.connection)).toBe(1);
    const receipts = d.connection.prepare("SELECT count(*) AS c FROM orchestration_command_receipts").get();
    expect(receipts && typeof receipts === "object" && "c" in receipts ? Number(receipts.c) : -1).toBe(1);
    d.close();
  });
});
