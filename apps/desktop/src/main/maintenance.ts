import { readdir, stat, statfs, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createZollyBotLogger } from "@zollybot/logging";
import { databaseRow } from "../backend/database/database-rows";
import { pruneHistory } from "../backend/database/history-retention";
import { sweepMergedTaskWorktrees } from "../backend/office-tasks/worktree";
import {
  DEFAULT_OFFICE_HISTORY_RETENTION_MS,
  pruneClosedOfficeTaskHistory,
} from "../backend/offices/office-event-retention";
import type { ZollyBotDatabase } from "../backend/zollybot-database";

const logger = createZollyBotLogger("maintenance");

/** Six hours: often enough that no working day runs on a stale worktree, rare enough to be free. */
export const MAINTENANCE_INTERVAL_MS = 6 * 60 * 60_000;
/** A copy of the database from a manual import is a safety net, not an archive. */
const DATABASE_COPY_RETENTION_MS = 7 * 24 * 60 * 60_000;
const DATABASE_COPY_PREFIX = "zollybot.db.before-";
const TEMP_PROBE_NAME = ".zollybot-write-probe";

export interface MaintenanceNotice {
  /** `temp-unwritable` or `low-disk`: the idempotency key that stops a repeat on the same day. */
  condition: "temp-unwritable" | "low-disk";
  text: string;
}

export interface MaintenanceOptions {
  database: ZollyBotDatabase;
  /** The profile directory: `zollybot.db` and its manual copies live here. */
  profileDirectory: string;
  tempDirectory?: string;
  intervalMs?: number;
  historyRetentionMs?: number;
  /** Warn below this fraction of free space. A tenth by default. */
  diskFreeFloor?: number;
  /** Told about a machine problem, so Butler can raise it where the managers read it. */
  notify?: (notice: MaintenanceNotice) => void;
  now?: () => number;
}

export interface MaintenanceReport {
  worktrees: number;
  events: number;
  orchestrationEvents: number;
  channelEvents: number;
  providerItems: number;
  providerTurns: number;
  providerImports: number;
  receipts: number;
  databaseCopies: number;
  tempWritable: boolean;
  tempError: string | null;
  tempFreeBytes: number | null;
  tempTotalBytes: number | null;
  /** True when the pass rewrote the database file to give the freed pages back. */
  compacted?: boolean;
}

/**
 * One pass of the collectors the app only ever ran at boot: merged task worktrees, the event trail
 * of tasks that closed long ago, and profile copies left behind by a manual import. It also probes
 * the temp directory, because a tmpfs user quota can refuse a write while `df` still shows space.
 */
export async function runMaintenance(options: MaintenanceOptions): Promise<MaintenanceReport> {
  const now = options.now ? options.now() : Date.now();
  const tempDirectory = options.tempDirectory ?? tmpdir();
  let worktrees = 0;
  try {
    worktrees = sweepMergedTaskWorktrees(options.database.connection);
  } catch (cause) {
    logger.warn("Could not sweep merged task worktrees.", cause);
  }
  let events = 0;
  let orchestrationEvents = 0;
  try {
    const pruned = pruneClosedOfficeTaskHistory(options.database.connection, {
      olderThanMs: options.historyRetentionMs ?? DEFAULT_OFFICE_HISTORY_RETENTION_MS,
      now,
    });
    events = pruned.events;
    orchestrationEvents = pruned.orchestrationEvents;
  } catch (cause) {
    logger.warn("Could not prune closed office task history.", cause);
  }
  const databaseCopies = await pruneDatabaseCopies(options.profileDirectory, now);
  let history = { channelEvents: 0, providerItems: 0, providerTurns: 0, providerImports: 0, receipts: 0 };
  try {
    history = pruneHistory(options.database.connection, { now });
  } catch (cause) {
    logger.warn("Could not prune the event log or provider history.", cause);
  }
  const probe = await probeTempWrite(tempDirectory);
  const disk = await readDisk(tempDirectory);
  const report: MaintenanceReport = {
    worktrees,
    events,
    orchestrationEvents,
    channelEvents: history.channelEvents,
    providerItems: history.providerItems,
    providerTurns: history.providerTurns,
    providerImports: history.providerImports,
    receipts: history.receipts,
    databaseCopies,
    tempWritable: probe.ok,
    tempError: probe.error,
    tempFreeBytes: disk.freeBytes,
    tempTotalBytes: disk.totalBytes,
  };
  if (probe.ok) logger.info("Office maintenance finished.", report);
  else
    logger.warn("The temp directory cannot be written: a build or an agent will fail with EDQUOT or ENOSPC.", report);
  notifyAboutMachine(report, options);
  report.compacted = compactAfterPrune(options.database);
  return report;
}

/**
 * A delete leaves free pages behind: the file keeps its size until the database is rewritten. Rewrite
 * it only when the free pages are worth the copy, and never fail the pass over it.
 */
function compactAfterPrune(database: ZollyBotDatabase): boolean {
  const db = database.connection;
  try {
    const free = Number(databaseRow(db.prepare("PRAGMA freelist_count").get())?.freelist_count ?? 0);
    const pages = Number(databaseRow(db.prepare("PRAGMA page_count").get())?.page_count ?? 0);
    if (pages === 0 || free / pages < 0.2) return false;
    db.exec("VACUUM");
    return true;
  } catch (cause) {
    logger.warn("Could not compact the database after pruning.", cause);
    return false;
  }
}

/** Tells Butler about a machine that will break work, once a condition and once a day. */
function notifyAboutMachine(report: MaintenanceReport, options: MaintenanceOptions): void {
  const notify = options.notify;
  if (!notify) return;
  const free = report.tempFreeBytes;
  const total = report.tempTotalBytes;
  const ratio = free !== null && total !== null && total > 0 ? free / total : null;
  const numbers = `${free === null ? "unknown" : `${Math.round(free / 1e9)} GB`} free of ${
    total === null ? "unknown" : `${Math.round(total / 1e9)} GB`
  } in the temp directory`;
  if (!report.tempWritable) {
    notify({
      condition: "temp-unwritable",
      text: `ZollyBot maintenance found a problem on this computer: the temp directory cannot be written (${report.tempError ?? "unknown error"}), so builds, tests, and agent commands fail. ${numbers}. Post this in the Business Club channel with send_to_channel, addressed to every office manager: each one gets a task to free space in its own office — merged task worktrees, rotated logs, its own browser cache — and to answer in the channel with what it freed. Name the office that is blocked first. Clean only what regenerates; never delete the database, an agent workspace, or a repository.`,
    });
    return;
  }
  if (ratio !== null && ratio < (options.diskFreeFloor ?? 0.1)) {
    notify({
      condition: "low-disk",
      text: `ZollyBot maintenance found a problem on this computer: storage is ${Math.round(ratio * 100)}% full. ${numbers}. Post this in the Business Club channel with send_to_channel, addressed to every office manager: each one gets a task to free space in its own office — merged task worktrees, rotated logs, its own browser cache — and to answer in the channel with what it freed. Name the office that is blocked first. Clean only what regenerates; never delete the database, an agent workspace, or a repository.`,
    });
  }
}

/** Runs one pass at boot and then on an interval, so an app that stays open still collects. */
export function startMaintenance(options: MaintenanceOptions): () => void {
  const intervalMs = options.intervalMs ?? MAINTENANCE_INTERVAL_MS;
  let running = false;
  const pass = () => {
    if (running) return;
    running = true;
    void runMaintenance(options)
      .catch((cause) => logger.warn("Office maintenance failed.", cause))
      .finally(() => {
        running = false;
      });
  };
  pass();
  const timer = setInterval(pass, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

async function pruneDatabaseCopies(directory: string, now: number): Promise<number> {
  let removed = 0;
  const cutoff = now - DATABASE_COPY_RETENTION_MS;
  try {
    for (const name of await readdir(directory)) {
      if (!name.startsWith(DATABASE_COPY_PREFIX)) continue;
      const path = join(directory, name);
      const stats = await stat(path);
      if (stats.mtimeMs >= cutoff) continue;
      await unlink(path);
      removed += 1;
    }
  } catch (cause) {
    logger.warn("Could not prune old database copies.", cause);
  }
  return removed;
}

/** A write, not a `df`: a tmpfs with `usrquota` reports free space while every write fails. */
async function probeTempWrite(directory: string): Promise<{ ok: boolean; error: string | null }> {
  const path = join(directory, TEMP_PROBE_NAME);
  try {
    await writeFile(path, "zollybot");
    await unlink(path);
    return { ok: true, error: null };
  } catch (cause) {
    const code = cause && typeof cause === "object" && "code" in cause ? String(cause.code) : String(cause);
    return { ok: false, error: code };
  }
}

async function readDisk(directory: string): Promise<{ freeBytes: number | null; totalBytes: number | null }> {
  try {
    const stats = await statfs(directory);
    return {
      totalBytes: stats.blocks * stats.bsize,
      freeBytes: stats.bavail * stats.bsize,
    };
  } catch {
    return { freeBytes: null, totalBytes: null };
  }
}
