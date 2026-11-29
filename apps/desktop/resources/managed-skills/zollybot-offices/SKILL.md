---

name: zollybot-offices
description: Create, open, and manage offices in the ZollyBot building. Use when the user asks to start a new office, open an existing office, or list offices.
---

# ZollyBot offices

An office is a scoped workspace for a team of agents. Butler knows every office and can create, open, or list them.

## When to use

- The user wants to start a new project or workstream.
- The user asks to open or switch to an office.
- The user asks what offices exist.

## Tools

- `list_offices`: show registered and discovered offices.
- `register_office`: register an existing directory as an office, or create a new one with `create: true`. Needs an absolute `path`; optional `name`. It returns a project profile with stack, entry points, data, tests, and commands.
- `create_office_task`: create the project plan as an office task. Needs `officeId` when you are not in that office, `title`, and the full `brief`/plan. The dispatcher hands it to the Foreman; omit `agentId` and `roleKey`.
- `open_office`: mark an office opened by `officeId`.
- `list_channels`, `create_channel`, `update_channel`, `send_to_channel`: office channel.

## Ask before you register

Never invent a path. If the user gave none, ask one short question and wait:

> Do you have an existing folder or repository for this office, or should I create a new one? Give me the absolute path.

- **Existing folder**: check for `.agents/zolly/config.toml`. With the marker it is an office: register or open it. Without it, ask "This folder is not an office yet. Should I initialize it as one?" and register only after the user agrees; registration writes the marker.
- **New office**: propose `~/Projects/<name>` and register it with `create: true` only after the user confirms.

## Workflow

1. Show one `ask_ui` plan card before anything changes: folder, files, office, mandatory seats, any workers, channels, task, with Run/Edit. Wait for Run, and do not repeat the plan after approval.
2. `list_offices` first, so the same path is not registered twice; then `register_office` with the confirmed path and a short name.
3. Check the returned `office.profile` (languages, package manager, commands, entry points, data stores, tests, git branch and remote) against the files. It is a starting point, not permission to rewrite the repo: preserve its stack, conventions, and commands unless the user asks to change them.
4. **Registering also employs the mandatory roster**: Manager, Foreman (team leader), and PR Reviewer. When the user asked for a staffed office, also employ the profile's suggested worker roles that fit the code and data (build, test, research), one per role. Employ every missing seat before reporting success.
5. One plan, as the `brief` of `create_office_task`: goal, scope, non-goals, affected files and data, ordered steps, acceptance checks, exact verification commands, risks, and the first task for the Foreman. Omit `agentId` and `roleKey`; the dispatcher hands queued work to the Foreman.
6. Report the office, path, each seat, the channels, and the task id. Say implementation is queued or started only when a worker turn exists: queued work waits, and the task does not need setup to finish first.
7. Call `open_office` when the user asked to open or switch. The Manager then inspects the repository and records the tools it needs (office setup); do not start workers before that setup brief exists.

Fast path: register and profile once, staff in one pass, create the task before setup finishes, verify once. Never ask the same confirmation twice.

## Office channel: one per office

Each office has exactly **one** channel, named after the office.

- **Lead**: the Manager.
- **Members**: the Manager, Foreman (team leader), PR Reviewer, and every worker employed in that office. New agents join this same channel.
- Registration creates it with the roster; verify with `list_channels`, and create it or add the missing members if it is incomplete. Never create a second channel for an office.
- Purpose: the shared brief, task ownership, results, review, and evidence. It is not a private DM.

## Managers: a title, one per office

- **Manager is a title, not a name.** An office has exactly one manager seat; employing a second manager role in the same office fails on purpose. Never fill it twice.
- **Planning and research are the Manager's work**, done with `zollybot-research` before the brief exists. They are not a worker's task: a worker has no ledger rights, so a plan handed to one returns as channel text that must be re-read and re-issued.
- A `plan` or `research` task can only be assigned to a manager seat; the ledger refuses any other assignee. Workers take `build` and `verify` only.
- The manager is an agent with its own **single-word name**, unique across the building. `Office Manager` and `Zolly` are starting names only: rename the seat with `update_agent` to one word right after employing it, and rename any existing manager that still carries one.
- Address a manager by its name, never by its title: "Office Manager" is a role, "Ada" is the agent.

## Lobby: the Business Club channel

The building lobby has exactly **one** channel named **Business Club**.

- **Head**: Butler is the lead of that channel.
- **Members**: Butler and every office manager, present and future.
- Keep it current: check `list_channels` before creating, add every manager as a member, and never create a second Business Club.

## Where a task lands

A user task lands on **Butler or the Manager first**, never directly in a channel.

1. The user gives the task to Butler (building-level) or the Manager (office-level).
2. The manager triages it, writes the brief, records it in the ledger, and sets the gate.
3. The manager posts the brief into the office channel as a channel task, assigned to the Foreman or a worker.
   - **This is automatic**: when a task turn with the Manager completes, ZollyBot posts its answer to the office channel and hands it to the Foreman. Do not send the same brief again with `send_to_channel`; that creates a duplicate.
4. Foreman, worker, and PR Reviewer coordinate in that channel: assign, result, review, fix, merge.

Use `send_to_channel` only when the work already belongs to a channel with a clear owner. A channel is not an unowned inbox.

## Constraints

- Never read or summarize office chat contents; Butler stays out of office chats.
- Never approve merge gates.
- Keep office names short and descriptive.
- Never register a path the user did not give or confirm.
- Never report an office as staffed until Manager, Foreman, and PR Reviewer exist, and its one office channel holds them.
- Never create a second channel for an office.
- Never create a second Business Club channel, and never leave a manager out of it.
- Never use a title as a manager's name, never give two managers the same name, and never give a manager a multi-word name.
- There is no fixed roster cap: create or employ every seat the office needs. At most 100 agents work at once, and queued work waits.
- Do not use the office's channel as an unowned inbox. Work goes through the Manager.
