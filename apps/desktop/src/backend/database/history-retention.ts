import type { DatabaseSync } from "node:sqlite";

const DAY_MS = 24 * 60 * 60_000;

/**
 * An imported provider transcript is a convenience copy of an external session, not the record. Two
 * days without an update means the import is abandoned: it is started per turn, so nothing sits that
 * long midway.
 */
export const DEFAULT_PROVIDER_HISTORY_RETENTION_MS = 2 * DAY_MS;

export interface HistoryRetentionOptions {
  olderThanMs?: number;
  now?: number;
}

export interface ChannelRetentionOptions {
  now?: number;
  /** Snapshots kept per channel, newest first. An office channel writes one per message. */
  keepPerAggregate?: number;
  /** The live tail: nothing this recent is deleted, whatever its rank. */
  keepRecentMs?: number;
}

const DEFAULT_CHANNEL_EVENTS_PER_AGGREGATE = 500;
const DEFAULT_CHANNEL_KEEP_RECENT_MS = 60 * 60_000;

export interface HistoryPruned {
  channelEvents: number;
  providerItems: number;
  providerTurns: number;
  providerImports: number;
  receipts: number;
}

function changesOf(result: unknown): number {
  return result && typeof result === "object" && "changes" in result ? Number(result.changes) : 0;
}

function cutoffIso(now: number, olderThanMs: number): string {
  return new Date(now - olderThanMs).toISOString();
}

/**
 * Drops channel snapshots beyond the newest few per channel, never touching the last hour. Nothing
 * replays a channel from its log — the projection is authoritative — so a reader that folds the
 * aggregate still meets full snapshots per channel. One busy office channel writes a snapshot per
 * message, which is why the count, not the age, is what bounds it in practice.
 */
export function pruneChannelEventLog(db: DatabaseSync, options: ChannelRetentionOptions = {}): number {
  const now = options.now ?? Date.now();
  const keepAfter = cutoffIso(now, options.keepRecentMs ?? DEFAULT_CHANNEL_KEEP_RECENT_MS);
  const keep = Math.max(1, Math.trunc(options.keepPerAggregate ?? DEFAULT_CHANNEL_EVENTS_PER_AGGREGATE));
  return changesOf(
    db
      .prepare(
        `DELETE FROM orchestration_events
         WHERE aggregate_type = 'channel'
           AND occurred_at < ?
           AND sequence NOT IN (
             SELECT sequence FROM (
               SELECT sequence, ROW_NUMBER() OVER (
                 PARTITION BY aggregate_id ORDER BY sequence DESC
               ) AS rank
               FROM orchestration_events
               WHERE aggregate_type = 'channel'
             ) WHERE rank <= ?
           )`,
      )
      .run(keepAfter, keep),
  );
}

/**
 * Drops provider history that can no longer be needed: a staged item already imported, one whose
 * import finished or failed, and every row untouched for the cutoff. Two days without an update means
 * the import is abandoned, so its staged items go with it.
 */
export function pruneProviderHistory(
  db: DatabaseSync,
  options: HistoryRetentionOptions = {},
): { items: number; turns: number; imports: number } {
  const cutoff = cutoffIso(options.now ?? Date.now(), options.olderThanMs ?? DEFAULT_PROVIDER_HISTORY_RETENTION_MS);
  const items = changesOf(db.prepare("DELETE FROM provider_history_staging WHERE updated_at < ?").run(cutoff));
  const turns = changesOf(
    db.prepare("DELETE FROM provider_history_turns WHERE complete = 1 AND imported = 1 AND updated_at < ?").run(cutoff),
  );
  const imports = changesOf(
    db
      .prepare(
        `DELETE FROM provider_history_imports
         WHERE updated_at < ?
           AND session_id NOT IN (
             SELECT session_id FROM provider_history_staging
             UNION SELECT session_id FROM provider_history_turns
           )`,
      )
      .run(cutoff),
  );
  return { items, turns, imports };
}

/**
 * A receipt with no event is a stale result waiting to be replayed to a future command. Every delete
 * of events removes the matching receipts, so this only catches what an older build left behind.
 */
export function pruneOrphanedReceipts(db: DatabaseSync): number {
  return changesOf(
    db
      .prepare(
        "DELETE FROM orchestration_command_receipts WHERE command_id NOT IN (SELECT command_id FROM orchestration_events)",
      )
      .run(),
  );
}

/** One pass of the log collectors the maintenance run uses. */
export function pruneHistory(db: DatabaseSync, options: HistoryRetentionOptions = {}): HistoryPruned {
  const channelEvents = pruneChannelEventLog(db, options);
  const provider = pruneProviderHistory(db, {
    now: options.now,
    olderThanMs: options.olderThanMs ?? DEFAULT_PROVIDER_HISTORY_RETENTION_MS,
  });
  return {
    channelEvents,
    providerItems: provider.items,
    providerTurns: provider.turns,
    providerImports: provider.imports,
    receipts: pruneOrphanedReceipts(db),
  };
}
