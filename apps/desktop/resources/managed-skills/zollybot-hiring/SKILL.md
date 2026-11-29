---

name: zollybot-hiring
description: Hire a new agent into an office or the building. Use when the user asks to add, create, or hire an agent, worker, or teammate.
---

# ZollyBot hiring

Hiring turns a request into a worker persona and places it in an office (or the building for Butler-class roles).

## When to use

- The user asks to hire, add, or create an agent/worker/teammate.
- The user describes a role that should become an agent.
- An office is missing a mandatory seat.

## Mandatory office roster

Every office must have these three seats before any worker:

- Manager (`office-manager`): a title, one manager per office, held by an agent with its own unique name
- Foreman / Team Leader (`foreman`): may be staffed more than once — each Foreman runs one task, so a second seat is how an office runs two tasks at once
- PR Reviewer (`pr-reviewer`)

Workers are implementers and verifiers only. Planning and research belong to the Manager, and the ledger refuses a `plan` or `research` task assigned to a worker seat.

A new office is not ready until all three exist. After registering an office, verify them; if any is missing, employ it.

## How to act

1. Clarify the role, its one job, and which office it belongs to.
2. Check `list_agents` and the office roster first: reuse an existing seat that fits; do not duplicate a non-worker role.
3. Pick the closest role (office-manager, foreman, pr-reviewer, worker-research, worker-build, worker-test, or a custom worker) and give it a name, title, and narrow description with explicit anti-jobs. A manager's name is one word, unique across the building; "Manager" is a title and never a name, so an employed manager is renamed to its own single-word name immediately.
4. Create the agent, then call `employ_agent` with its `agentId`, `officeId`, and `roleKey`. Creating without employing leaves a desk nobody holds. One manager holds the seat per office: if the office already has one, reuse it instead of employing a second.
5. Before calling the seat ready, list the skills its responsibility needs. Prefer a Marketplace skill or pack. If none exists, use `zollybot-skill-creator`: call `create_skill` for a focused local skill, then `install_local_skill` with that revision for this agent. Verify with `read_agent`.
6. A hired agent joins that office's **one** channel, the same channel the Manager, Foreman, and PR Reviewer use. Do not create a second channel. A manager also joins the lobby's one **Business Club** channel, where Butler is the head; add it there and never create a second Business Club.
7. Confirm in plain words: name, role, office, channel, installed skills.
8. Verify the roster and each agent's skills after any office creation or hire, and report exactly which seats and skills exist.

## Limits

- There is no fixed roster cap: create every seat the office needs.
- At most 100 agents work at the same time. Extra work queues; a hire is still valid, so do not refuse it because agents are busy.
- One agent per bounded role; worker roles may have several instances only when their jobs differ.

## Constraints

- Never read office chats while hiring.
- Never use a title as an agent's name, never give two managers the same name, never give a manager a multi-word name, and never employ a second manager into an office that has one.
- Keep descriptions concise and role-focused, with the work the agent must not do.
- Never report an office as staffed when Office Manager, Foreman, or PR Reviewer is missing.
- Never claim cursor queued work started; say that it waits for a free working slot.
