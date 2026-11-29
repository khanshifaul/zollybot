---

name: zollybot-health
description: Check this computer's memory and disk, and clean only what regenerates. Use when a turn stalls, the app feels slow, a build fails for space, or the user asks about RAM, storage, or cleanup.
---

# ZollyBot health

ZollyBot runs agents, dev servers, worktrees, and a browser on this one computer. Memory and disk
fill quietly: an agent turn stalls, a build dies with `ENOSPC`, or a tmpfs runs out of quota while
`df` still reports free space. Check before the machine is under pressure, not after.

## Check

Run these, and keep the numbers for the report:

- Memory: `free -m` (read `available`, not `free`) and `cat /proc/pressure/memory` (`some avg10`).
- Disk: `df -h ~/ZollyBot ~/.config/ZollyBot` and `df -h /tmp`.
- `/tmp` quota: `echo probe > /tmp/.zolly-probe && rm /tmp/.zolly-probe`. A `Disk quota exceeded`
  here means the tmpfs user quota is full even when `df` shows space. Never assume `df` alone.
- Profile: `du -sh ~/.config/ZollyBot/* | sort -rh | head`, `du -sh ~/ZollyBot/Agents`.
- Worktrees: `git -C <office repo> worktree list`, and `du -sh <repo>/.agents/worktrees`.

## When to act

- `available` under 15% of total RAM, or `memory.some avg10` over 25 for a sustained minute.
- Under 10 GB free on the volume that holds the profile, or over 85% used.
- `/tmp` refuses a write, or a command fails with `ENOSPC` or `EDQUOT`.

## Clean, safest first

1. **Merged and closed task worktrees**: `git -C <repo> worktree prune`, then delete the
   `.agents/worktrees/<taskId>` of a task whose ledger status is `done` or `failed`. A live
   `dispatched` task owns its worktree; never touch it.
2. **Rotated logs**: `~/.config/ZollyBot/logs/**` files ending in `.1`, and trace files older than
   a week. The current file is open.
3. **Browser caches**: `Partitions/*/Cache`, `Code Cache`, `GPUCache`. They regenerate.
4. **Database copies**: `zollybot.db.before-*` older than a week, once the live database opens and
   passes `pragma integrity_check`.
5. **`/tmp` scratch**: a served build directory, a `bunx` cache, a test run's leftovers. Check no
   running process owns the path before removing it.
6. **Idle agents**: an agent that holds no turn and no task can be stopped before one that works.
   Ask before stopping anything the user started by hand.

## Never delete

- `zollybot.db`, its `-wal`, or `-shm`.
- `~/ZollyBot/Agents/*` (agent workspaces and their memories) and `~/ZollyBot/Shared`.
- An office repository, or a worktree of a task that is still running.
- Sign-in and secret state: `zollybot-vault-v1.json`, `Cookies`, `TransportSecurity`, `Local Storage`,
  and the `Partitions/*` browser profiles outside their caches.

## Report

Give the numbers before and after, one line per action, and what each freed. Say plainly what you
did not touch and why. A cleanup that loses the user's work costs more than the disk it saves.
