---
name: babysit-pr
description: Loop on one pull request until CI is green and no review comment is left open. Each round reads the checks and the review threads, fixes what is valid, answers what isn't with evidence, reviews and cleans up the whole PR, runs the gate, pushes, then replies and resolves. Use for "babysit/watch/loop PR #243", "/babysit-pr 3m 243", "keep fixing CI and the bot's comments on this PR until it's green", or a scheduled tick of that loop.
---

# Babysit a PR to green

The goal is a **settled** PR: every check passes on the head commit with no warning on this PR's lines, every
review thread is resolved or **deferred**, and the review bot has reviewed the head commit without raising anything
new. Each round moves the PR towards settled, or explains why it can't move (a failure outside the PR's control).

A **deferred** thread is valid but out of this PR's scope, and left open on purpose for the user: its last comment
is this skill's own reply starting `Deferred:` (step 4). It needs nothing more from a round, so a later round skips
it rather than answering it again.

A round starts with no memory of the last one: everything it needs to know, it reads from GitHub. "The head commit"
is the PR's `headRefOid`. "The review bot" is whichever automated reviewer posts reviews and inline threads here (in
this repo, the Claude review: author login `claude`, run by the `review` check). It has reviewed the head when one of
its reviews has `commit.oid` equal to `headRefOid`, or, when it finds nothing to raise, when it posted a plain PR
comment after the head commit was pushed and its `review` check passed on that commit: with no findings it leaves a
comment, not a review. This skill's own thread replies also appear as reviews, by the user's account: they are not a
verdict. Threads from people count the same as the bot's, and a person's request wins
over the bot's when they conflict.

## Start the loop

Arguments: an interval and a PR number, e.g. `3m 243`. With an interval, schedule the rounds with CronCreate:
cron from the interval (`3m` → `*/3 * * * *`), prompt `/babysit-pr <PR>`, recurring. Tell the user the job id, then
run the first round now. Without an interval, this is one round: do it.

## One round

1. **Read the PR's state:** `gh pr view` (state, `headRefOid`, base), `gh pr checks`, the annotations of every check
   run on the head commit (`commits/<sha>/check-runs`, then each run's `annotations`: a passing check can still
   carry a lint warning on this PR's lines), and GraphQL `reviewThreads` (`isResolved`) and `reviews` (`commit.oid`,
   author, body). Merged or closed: stop the loop (below). Base branch gone (a stacked PR whose base merged and was
   deleted): count the PR's own commits (`gh pr view --json commits`), replay just those onto the new base
   (`git rebase --onto origin/main HEAD~<count>`), force-push with lease, and retarget the PR
   (`gh pr edit --base main`).
2. **Nothing to act on:** no failed check, no warning on a line this PR touched, and no unresolved thread that isn't
   deferred. Checks still running, or the review bot not yet on the head commit, means waiting, not settled: report
   it in one line and end the round. Failed checks or open threads go on to steps 3 and 4 even while other checks
   are still running.
3. **Each failing check:** read its log and find the cause.
   - Caused by the PR's code: fix it.
   - Outside the PR (a registry's release-age window, an outage, a flaky runner): re-run it once that cause has
     cleared; until then, report it with when it clears. Keep the guard intact: a check that fails on purpose is not
     a bug to switch off.
4. **Each unresolved thread that isn't deferred:** check the claim against the code before acting. Run it, read the
   real data, break the thing it says is untested. A reviewer is often right in spirit and wrong in detail; fix what
   is true.
   - Valid: fix it, in the way that suits this codebase, which may differ from the suggestion. When the suggestion
     breaks a rule in `CODING_STANDARDS.md` (a silent `catch {}`, say), follow the rule and say why in the reply.
   - Not valid: no change; the reply carries the evidence (the command and its output).
   - Valid but out of this PR's scope: open an issue for it if it's worth doing, reply `Deferred: <why>, <issue>`,
     and leave the thread open for the user to decide. That reply is what marks it deferred.
5. **Review the whole PR, not just the fix.** Read the full diff against the base: the fix may have made a comment,
   a doc line or a PR-body claim stale, or left duplication, an unused import, or a pattern the PR's own rules
   forbid. Clean those up now. Review against `CODING_STANDARDS.md`; new rules this PR adds apply to this PR.
6. **Prove each new or changed test:** break the code it guards and watch it fail, then restore. A race test holds
   both calls at the critical point (see `CODING_STANDARDS.md`).
7. **Gate**, before any push that changes code: `pnpm test`, plus `pnpm --filter @travelbliss/api test:integration`
   when API integration tests, `apps/api/integration/` or the storage code they cover changed. A change to comments,
   docs or the PR body alone needs only prettier. Then `git status`: only intended files. A formatter run must not
   rewrite generated files (`apps/api/schema.graphql`): restore them.
8. **Push and answer.** One commit per concern, then push. On each thread: a reply naming the commit and what was
   checked, then resolve it. Resolve only threads this round addressed (fixed, or answered with evidence). Update
   the PR body where a claim in it is no longer true. A push makes a new head commit, so the round ends here: the
   next round waits for that commit's checks and review.

## Settled: stop

When the PR is settled, or merged or closed, cancel the loop: CronList, then CronDelete the job whose prompt is
`/babysit-pr <PR>`. Then report: what each round fixed, what was declined and why, each deferred thread with its
issue (the user decides: resolve it, or bring it into this PR), and anything still waiting outside the PR. Leave the
merge to the user.

## Each round's report

A few lines: the head commit, the checks that aren't passing and why, each thread handled (fixed, or declined with
the reason), and whether the PR is settled. Name a check or thread by what it is, not its id.

## Working safely

- **Work in a git worktree of the PR's branch**, never the user's checkout: it may hold uncommitted work. Find one
  already on the branch with `git worktree list` and use it if `git status` is clean there; otherwise make one in
  the scratchpad, named `pr-<number>`, and keep it across rounds. Pull (`--ff-only`) before working in it.
- **Push only to the PR's own branch**, force only with `--force-with-lease`, and only after a rebase this skill
  did.
- **This repo's hooks** block any shell command or file write that names a `.env` file. Write commit messages and
  PR or reply bodies that mention one to a file with the Write tool, and pass the file (`-F`, `--body-file`).
- **zsh:** `path` is tied to `PATH`; a loop variable named `path` empties it mid-loop. Use another name.
- **`pnpm test` already runs turbo with `--concurrency=1`.** Run it alone: alongside other test runs it can be
  killed for memory (exit 137), which is not a test failure.
