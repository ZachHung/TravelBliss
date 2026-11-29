# Coding standards

Judgement calls a reviewer checks in a diff. Anything mechanical (formatting, imports, `../` paths, type-only imports
in decorated API files) is enforced by `pnpm test` and does not belong here.

## Catch narrowly

Catch the error you expect, by class or code, and rethrow everything else. A broad `catch` that returns a default
(`false`, `undefined`, `[]`) turns an outage into a wrong answer and hides it from the log: the auth checker once
reported a Postgres outage as "access denied".

In the API, an error a client should react to is a `BaseException` with an `ErrorCode`; everything else propagates
and is logged as unexpected (`docs/adr/0002-api-logging.md`).

## Generate migrations

Change the entity, then generate the migration (`migration:generate`) and keep its SQL as generated. A hand-written
migration drifts from the entities: one created constraints under names the entity didn't declare, so every later
`migration:generate` proposed renaming them.

Hand-write one only for what TypeORM cannot generate: moving or backfilling data, or database objects that entities
don't describe (an extension, a trigger, a function). Its first line says why: `// Hand-written: <reason>`. A schema
change never goes in a hand-written migration. e2e runs `migration:check` on a fresh database, which fails when the
migrations and entities disagree.

## Derive, don't copy

Compute a value from its source during render. Copying query data or props into `useState` through `useEffect` lags
one render behind, and anything that branches on it (route guards, the header) acts on the stale value in that gap: it
caused the sign-in flash on reload. When a derived value needs an override, keep the override as its own small state
(`isSignedOut`) and derive from both.

## Pick the test by what makes the code right

- **Its own logic** (a rule, a branch, a mapping): a unit test, `*.test.ts`. Stub collaborators with `vi.fn()` and
  test through the module's interface.
- **What Postgres or Redis does** (a unique constraint, a row lock, a transaction, a conditional UPDATE, a key's
  expiry, GETDEL): an integration test, `*.int.test.ts`, on `useBackingServices()`. If a fake would have to copy the
  database's behaviour to pass, the test belongs here: the hand-written "Postgres in miniature" and fake Redis passed
  while testing only what we assumed (#209).
- **The stack together in a browser** (sign-in, reload, redirects, cookies): e2e, `apps/web/e2e/*.e2e.ts`.

A test earns trust by failing: break the code it guards and watch it go red. The first real-database race test passed
with the retry it guarded deleted, because Postgres ran the two calls one after the other. A race test holds both
calls at the critical point until both arrive. Integration tests fake only `Date`, from now
(`vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })`): faked timers stall ioredis, and a past date makes Redis
expire the keys at once.
