import type { DatabaseSync } from "node:sqlite";
import { isDynamicRecord } from "@zollybot/contracts/runtime-values";
import { isManagerRole, type Role, type RoleScope } from "./role-catalog";

/**
 * The building's geography, in SQLite. `offices` holds the repos; each row of
 * `agent_employments` puts one agent to work in one office, or in the building
 * when `office_id` is null.
 */
export interface OfficeRecord {
  id: string;
  repoPath: string;
  name: string;
  remote: string | null;
  baseBranch: string;
  /** Tasks this office may run at once, one lane per assignee. Null or absent uses the default. */
  maxParallel?: number | null;
}

export interface EmploymentRecord {
  agentId: string;
  officeId: string | null;
  roleKey: string;
  scope: RoleScope;
}

export const UNASSIGNED_OFFICE_ID = "unassigned";

/**
 * The office that a new employment lands in when the caller names none: the
 * first registered repository. `null` means no repository is registered yet.
 */
export function primaryOfficeId(db: DatabaseSync): string | null {
  const row = db.prepare("SELECT id FROM offices WHERE repo_path <> '' ORDER BY created_at ASC, id ASC LIMIT 1").get();
  return isDynamicRecord(row) ? String(row.id) : null;
}

export function listOffices(db: DatabaseSync): OfficeRecord[] {
  const rows: unknown[] = db
    .prepare("SELECT id, repo_path, name, remote, base_branch, max_parallel FROM offices ORDER BY name")
    .all();
  return rows.map((row) => {
    if (!isDynamicRecord(row)) throw new Error("An office row is not a record.");
    const maxParallel = row.max_parallel === null || row.max_parallel === undefined ? null : Number(row.max_parallel);
    return {
      id: String(row.id),
      repoPath: String(row.repo_path),
      name: String(row.name),
      remote: row.remote === null || row.remote === undefined ? null : String(row.remote),
      baseBranch: String(row.base_branch),
      maxParallel: Number.isFinite(maxParallel) ? maxParallel : null,
    };
  });
}

export function upsertOffice(
  db: DatabaseSync,
  office: Omit<OfficeRecord, "remote" | "maxParallel"> & {
    remote?: string | null;
    lastOpenedAt?: number | null;
    maxParallel?: number | null;
  },
  now = Date.now(),
): void {
  db.prepare(
    `INSERT INTO offices (id, repo_path, name, remote, base_branch, created_at, last_opened_at, max_parallel)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       repo_path = excluded.repo_path,
       name = excluded.name,
       remote = excluded.remote,
       base_branch = excluded.base_branch,
       last_opened_at = COALESCE(excluded.last_opened_at, offices.last_opened_at),
       max_parallel = COALESCE(excluded.max_parallel, offices.max_parallel)`,
  ).run(
    office.id,
    office.repoPath,
    office.name,
    office.remote ?? null,
    office.baseBranch,
    now,
    office.lastOpenedAt ?? null,
    office.maxParallel ?? null,
  );
}

export function listEmployments(db: DatabaseSync): EmploymentRecord[] {
  const rows: unknown[] = db
    .prepare("SELECT agent_id, office_id, role_key, scope FROM agent_employments ORDER BY agent_id")
    .all();
  return rows.map((row) => {
    if (!isDynamicRecord(row)) throw new Error("An employment row is not a record.");
    return {
      agentId: String(row.agent_id),
      officeId: row.office_id === null || row.office_id === undefined ? null : String(row.office_id),
      roleKey: String(row.role_key),
      scope: row.scope === "building" ? "building" : "office",
    };
  });
}

export function upsertEmployment(db: DatabaseSync, employment: EmploymentRecord): void {
  db.prepare(
    `INSERT INTO agent_employments (agent_id, office_id, role_key, scope)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(agent_id) DO UPDATE SET
       office_id = excluded.office_id,
       role_key = excluded.role_key,
       scope = excluded.scope`,
  ).run(employment.agentId, employment.officeId, employment.roleKey, employment.scope);
}

/**
 * Gives every agent an employment once. An office role lands in the primary
 * office, or in Unassigned when no repository is registered. A provisional
 * Unassigned desk moves to the primary office; any other existing desk is kept,
 * so a later manual move is not undone on the next start.
 */
export function syncEmployments(
  db: DatabaseSync,
  agents: readonly { id: string; name: string }[],
  roleFor: (name: string) => Pick<Role, "key" | "scope"> | undefined,
  now = Date.now(),
): void {
  const primary = primaryOfficeId(db);
  // Keep an Unassigned holding desk available when there is no registered office.
  // Do not auto-move all Unassigned office employments into one primary office:
  // that can incorrectly place every agent in a single office.
  if (primary === null) {
    db.prepare(
      `INSERT INTO offices (id, repo_path, name, remote, base_branch, created_at, last_opened_at)
       VALUES (?, '', 'Unassigned', NULL, 'main', ?, NULL)
       ON CONFLICT(id) DO NOTHING`,
    ).run(UNASSIGNED_OFFICE_ID, now);
  }
  const byId = new Map(listEmployments(db).map((employment) => [employment.agentId, employment]));
  for (const agent of agents) {
    const role = roleFor(agent.name);
    if (role?.scope === "building") {
      const employment: EmploymentRecord = { agentId: agent.id, officeId: null, roleKey: role.key, scope: "building" };
      const prev = byId.get(agent.id);
      if (!prev || prev.roleKey !== employment.roleKey || prev.scope !== "building" || prev.officeId !== null) {
        upsertEmployment(db, employment);
      }
      continue;
    }
    const existing = byId.get(agent.id);
    if (existing) {
      if (existing.scope === "office" && existing.officeId === UNASSIGNED_OFFICE_ID && primary !== null) {
        upsertEmployment(db, { ...existing, officeId: primary });
      }
      continue;
    }
    const scope: RoleScope = "office";
    const employment: EmploymentRecord = {
      agentId: agent.id,
      officeId: primary ?? UNASSIGNED_OFFICE_ID,
      roleKey: role?.key ?? "worker",
      scope,
    };
    upsertEmployment(db, employment);
  }
  // An employment of an agent that is gone is a desk nobody holds.
  db.exec("DELETE FROM agent_employments WHERE agent_id NOT IN (SELECT agent_id FROM projection_agents)");
}

/** True when the role already holds a desk in that office. */
export function isRoleEmployed(db: DatabaseSync, roleKey: string, officeId: string | null): boolean {
  return listEmployments(db).some((employment) => employment.roleKey === roleKey && employment.officeId === officeId);
}

/** One manager per office, whichever manager role names the seat. */
export function isManagerEmployed(db: DatabaseSync, officeId: string | null): boolean {
  return listEmployments(db).some(
    (employment) => employment.officeId === officeId && isManagerRole(employment.roleKey),
  );
}
