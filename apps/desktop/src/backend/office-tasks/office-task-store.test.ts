// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCauseEffect } from "../effect-boundary";
import { upsertOffice } from "../offices/office-store";
import { ZollyBotDatabase } from "../zollybot-database";
import { OfficeTaskStore } from "./office-task-store";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function db(root?: string): Promise<ZollyBotDatabase> {
  const dir = root ?? (await mkdtemp(join(tmpdir(), "zollybot-office-task-")));
  if (!root) roots.push(dir);
  const d = new ZollyBotDatabase(dir);
  await runCauseEffect(d.initialize());
  try {
    d.connection
      .prepare(
        "INSERT INTO offices (id, repo_path, name, remote, base_branch, created_at, last_opened_at) VALUES ('o1','/repo','R',NULL,'main',1,NULL)",
      )
      .run();
  } catch {}
  return d;
}

describe("office task store", () => {
  it("creates, pauses/resumes, claims, and recovers expired leases", async () => {
    const d = await db();
    const s = new OfficeTaskStore(d);
    const t = s.create({ officeId: "o1", title: "T", brief: "B" });
    expect(t.status).toBe("queued");
    s.pause(t.id);
    expect(s.get(t.id)?.status).toBe("paused");
    s.resume(t.id);
    expect(s.get(t.id)?.status).toBe("queued");
    const claimed = s.claimNext("o1", "w", 1);
    expect(claimed?.status).toBe("dispatched");
    // directly expire the lease instead of sleeping
    d.connection
      .prepare("UPDATE office_tasks SET lease_expires_at = ? WHERE id = ?")
      .run(new Date(Date.now() - 1000).toISOString(), t.id);
    const rec = s.recoverExpiredLeases(3);
    expect(rec[0]?.status).toBe("queued");
    d.close();
  });

  it("runs one task per assignee and holds the rest", async () => {
    const d = await db();
    const s = new OfficeTaskStore(d);
    const a = s.create({ officeId: "o1", title: "A", brief: "BA", priority: 3, assignedAgentId: "foreman-1" });
    const b = s.create({ officeId: "o1", title: "B", brief: "BB", priority: 2, assignedAgentId: "foreman-2" });
    const c = s.create({ officeId: "o1", title: "C", brief: "BC", priority: 1, assignedAgentId: "foreman-1" });

    expect(s.claimNext("o1", "w", 60_000)?.id).toBe(a.id);
    expect(s.claimNext("o1", "w", 60_000)?.id).toBe(b.id);
    // foreman-1 already holds a lane, so C waits; the office is also at its two-lane cap
    expect(s.claimNext("o1", "w", 60_000)).toBeNull();

    s.complete(a.id, "done");
    expect(s.claimNext("o1", "w", 60_000)?.id).toBe(c.id);
    d.close();
  });

  it("keeps one default lane for tasks with no assignee", async () => {
    const d = await db();
    const s = new OfficeTaskStore(d);
    const a = s.create({ officeId: "o1", title: "A", brief: "BA", priority: 2 });
    s.create({ officeId: "o1", title: "B", brief: "BB", priority: 1 });

    // Dispatch falls back to the Foreman and then the Manager, so both would land on one agent.
    expect(s.claimNext("o1", "w", 60_000)?.id).toBe(a.id);
    expect(s.claimNext("o1", "w", 60_000)).toBeNull();
    d.close();
  });

  it("uses the office's own lane cap", async () => {
    const d = await db();
    const s = new OfficeTaskStore(d);
    upsertOffice(d.connection, { id: "o1", repoPath: "/repo", name: "R", baseBranch: "main", maxParallel: 1 });
    const a = s.create({ officeId: "o1", title: "A", brief: "BA", priority: 2, assignedAgentId: "f1" });
    s.create({ officeId: "o1", title: "B", brief: "BB", priority: 1, assignedAgentId: "f2" });

    expect(s.claimNext("o1", "w", 60_000)?.id).toBe(a.id);
    expect(s.claimNext("o1", "w", 60_000)).toBeNull();
    // An explicit argument still overrides the row, for an operator or a test.
    expect(s.claimNext("o1", "w", 60_000, 2)).not.toBeNull();
    d.close();
  });

  it("honours a higher lane cap", async () => {
    const d = await db();
    const s = new OfficeTaskStore(d);
    const a = s.create({ officeId: "o1", title: "A", brief: "BA", priority: 3, assignedAgentId: "f1" });
    const b = s.create({ officeId: "o1", title: "B", brief: "BB", priority: 2, assignedAgentId: "f2" });
    const c = s.create({ officeId: "o1", title: "C", brief: "BC", priority: 1, assignedAgentId: "f3" });

    expect(s.claimNext("o1", "w", 60_000, 1)?.id).toBe(a.id);
    expect(s.claimNext("o1", "w", 60_000, 1)).toBeNull();
    expect(s.claimNext("o1", "w", 60_000, 3)?.id).toBe(b.id);
    expect(s.claimNext("o1", "w", 60_000, 3)?.id).toBe(c.id);
    d.close();
  });

  it("boot recovery: expired dispatched lease survives restart", async () => {
    const root = await mkdtemp(join(tmpdir(), "zollybot-office-task-boot-"));
    roots.push(root);
    const d1 = await db(root);
    const s1 = new OfficeTaskStore(d1);
    const t = s1.create({ officeId: "o1", title: "T", brief: "B" });
    s1.claimNext("o1", "w", 1);
    // directly expire the lease instead of sleeping
    d1.connection
      .prepare("UPDATE office_tasks SET lease_expires_at = ? WHERE id = ?")
      .run(new Date(Date.now() - 1000).toISOString(), t.id);
    d1.close();
    const d2 = await db(root);
    const s2 = new OfficeTaskStore(d2);
    const rec = s2.recoverExpiredLeases(3);
    expect(rec.some((x) => x.id === t.id)).toBe(true);
    expect(s2.get(t.id)?.status).toBe("queued");
    d2.close();
  });

  it("merge requires done and pr-reviewer review pass", async () => {
    const d = await db();
    const s = new OfficeTaskStore(d);
    const t = s.create({ officeId: "o1", title: "T", brief: "B" });
    expect(s.merge(t.id, "a").ok).toBe(false);
    s.setStatus(t.id, "done");
    expect(s.merge(t.id, "a").error).toBe("merge_requires_review_pass");
    s.setReviewPass(t.id, "pr-reviewer");
    expect(s.merge(t.id, "pr-reviewer").ok).toBe(true);
    d.close();
  });

  it("allows only one dispatched task per office", async () => {
    const d = await db();
    const s = new OfficeTaskStore(d);
    s.create({ officeId: "o1", title: "A", brief: "a" });
    s.create({ officeId: "o1", title: "B", brief: "b" });
    expect(s.claimNext("o1", "w", 60_000)?.title).toBe("A");
    expect(s.claimNext("o1", "w", 60_000)).toBeNull();
    d.close();
  });

  it("records the ledger, notifies changes, and closes after merge", async () => {
    const d = await db();
    const changed: string[] = [];
    const merged: string[] = [];
    const s = new OfficeTaskStore(d, {
      onChanged: (_officeId, taskId) => changed.push(taskId),
      onMerged: (task) => merged.push(task.id),
    });
    const t = s.create({ officeId: "o1", title: "T", brief: "B" });
    expect(changed).toContain(t.id);

    s.assign(t.id, { agentId: "a1", roleKey: "worker-build", threadId: "th-1", actor: "foreman" });
    expect(s.get(t.id)?.status).toBe("dispatched");

    s.requestReview(t.id, "a1");
    expect(s.get(t.id)?.status).toBe("done");
    expect(s.get(t.id)?.gate).toBe("review");

    s.rejectReview(t.id, "pr-reviewer", "fix it");
    expect(s.get(t.id)?.status).toBe("queued");

    expect(s.claimNext("o1", "w", 60_000)?.id).toBe(t.id);
    s.requestReview(t.id, "a1");
    s.setReviewPass(t.id, "pr-reviewer");
    expect(s.merge(t.id, "pr-reviewer").ok).toBe(true);
    expect(merged).toContain(t.id);
    s.close(t.id, "foreman");

    const kinds = s.listEvents(t.id).map((event) => event.kind);
    expect(kinds).toContain("assigned");
    expect(kinds).toContain("review-requested");
    expect(kinds).toContain("review-rejected");
    expect(kinds).toContain("merged");
    expect(kinds).toContain("closed");
    d.close();
  });
});
