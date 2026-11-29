/**
 * The job descriptions the building knows. A role is not a person and has no
 * chats; an employment puts a role to work in one office (or in the building).
 * Names match the agents a fresh install seeds, so an existing profile maps onto
 * the catalog without a migration.
 *
 * "Manager" is a title, never a name. An office has one manager seat; the agent
 * that holds it carries a unique person name of its own, so the seeded name is
 * only a starting point.
 */
export type RoleScope = "office" | "building";

export interface Role {
  key: string;
  name: string;
  title: string;
  description: string;
  scope: RoleScope;
  /** Several workers of this role may hold desks in one office. */
  multiInstance?: boolean;
}

export const ROLE_CATALOG: readonly Role[] = [
  {
    key: "butler",
    name: "Butler",
    title: "Concierge",
    description:
      "Building concierge and the owner's first agent. Learns durable preferences and keeps them current. Lists, registers, and opens offices, then staffs each with an Office Manager, Foreman, PR Reviewer, and the workers it needs; verifies every seat and the one office channel before reporting ready. Routes work to the right office manager. Never reads office chats or approves merge gates.",
    scope: "building",
  },
  {
    key: "office-manager",
    name: "Office Manager",
    title: "Manager",
    description:
      "Runs one office: greets, triages each instruction, inspects the repository and records the tools it needs, writes the brief, keeps the ledger and the gate list. Writes no code.",
    scope: "office",
  },
  {
    key: "foreman",
    name: "Foreman",
    title: "Team leader",
    multiInstance: true,
    description: "Runs one task at a time in one office: worktree, one worker, the result, the review. Writes no code.",
    scope: "office",
  },
  {
    key: "hr",
    name: "HR",
    title: "Hiring",
    description: "Turns a hire request into a worker persona and a receipt. Does no product work.",
    scope: "office",
  },
  {
    key: "pr-reviewer",
    name: "PR Reviewer",
    title: "Merge gate",
    description:
      "Reads a result and diff, runs the verification, and merges on PASS or objects. The office's only door.",
    scope: "office",
  },
  {
    key: "worker-build",
    name: "Worker: Build",
    multiInstance: true,
    title: "Implementer",
    description: "Implements one bounded change, proves it, and writes the result file.",
    scope: "office",
  },
  {
    key: "worker-test",
    name: "Worker: Test",
    multiInstance: true,
    title: "Verifier",
    description: "Reproduces a fault, proves the fix, and reports the command and its output.",
    scope: "office",
  },
] as const;

const BY_NAME: Record<string, Role> = Object.fromEntries(ROLE_CATALOG.map((role) => [role.name.toLowerCase(), role]));
const BY_KEY: Record<string, Role> = Object.fromEntries(ROLE_CATALOG.map((role) => [role.key, role]));

/** The role an existing agent's name belongs to; `undefined` means a custom agent. */
export function roleForAgentName(name: string): Role | undefined {
  return BY_NAME[name.trim().toLowerCase()];
}

export function roleByKey(key: string): Role | undefined {
  return BY_KEY[key];
}

/**
 * The one manager key. `zolly` was the pre-office spelling of this seat and is gone: an office
 * holds one manager, and the employment's role key is `office-manager`.
 */
export const MANAGER_ROLE_KEYS: readonly string[] = ["office-manager"];

export function isManagerRole(key: string): boolean {
  return MANAGER_ROLE_KEYS.includes(key);
}
