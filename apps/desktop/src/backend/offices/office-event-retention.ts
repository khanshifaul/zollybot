import type { DatabaseSync } from "node:sqlite";
import { isDynamicRecord } from "@zollybot/contracts/runtime-values";
import { deleteReceiptsOf } from "../database/database-core";

const DAY_MS = 24 * 60 * 60_000;

/** How long a closed task keeps its append-only trail. The task row itself stays. */
export const DEFAULT_OFFICE_HISTORY_RETENTION_MS = 30 * DAY_MS;

export interface OfficeHistoryRetentionOptions {
  olderThanMs?: number;
  now?: number;
}

export interface OfficeHistoryPruned {
  events: number;
  orchestrationEvents: number;
}

function columnValues(rows: unknown[], column: string): string[] {
  const values: string[] = [];
  for (const row of rows) {
    if (!isDynamicRecord(row)) continue;
    const value = row[column];
    if (typeof value === "string" && value !== "") values.push(value);
  }
  return values;
}

/**
 * Drops the event trail of office tasks that closed long ago, so a long-lived profile does not grow
 * one row per status change per task forever. Only `done` and `failed` tasks older than the cutoff
 * lose their trail; the task row, its runs, and its approvals stay, so the ledger still shows what
 * happened. A queued, dispatched, blocked, paused, or escalated task is never touched: its trail is
 * still the evidence for the next turn.
 */
export function pruneClosedOfficeTaskHistory(
  db: DatabaseSync,
  options: OfficeHistoryRetentionOptions = {},
): OfficeHistoryPruned {
  const now = options.now ?? Date.now();
  const olderThanMs = options.olderThanMs ?? DEFAULT_OFFICE_HISTORY_RETENTION_MS;
  const cutoff = new Date(now - olderThanMs).toISOString();
  const taskIds = columnValues(
    db.prepare("SELECT id FROM office_tasks WHERE status IN ('done','failed') AND updated_at < ?").all(cutoff),
    "id",
  );
  if (taskIds.length === 0) return { events: 0, orchestrationEvents: 0 };
  const placeholders = taskIds.map(() => "?").join(",");
  // The receipts must go with the events they belong to: an orphan receipt replays a stale result
  // to a future command. Read the command ids before the rows are deleted.
  const commandIds = columnValues(
    db
      .prepare(
        `SELECT command_id FROM orchestration_events
         WHERE aggregate_type = 'office-task' AND aggregate_id IN (${placeholders})`,
      )
      .all(...taskIds),
    "command_id",
  );
  const events = Number(
    db.prepare(`DELETE FROM office_task_events WHERE task_id IN (${placeholders})`).run(...taskIds).changes ?? 0,
  );
  const orchestrationEvents = Number(
    db
      .prepare(
        `DELETE FROM orchestration_events
         WHERE aggregate_type = 'office-task' AND aggregate_id IN (${placeholders})`,
      )
      .run(...taskIds).changes ?? 0,
  );
  deleteReceiptsOf(db, commandIds);
  return { events, orchestrationEvents };
}
