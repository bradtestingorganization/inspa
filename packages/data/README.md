# @inspa/data

Data without a backend (DA-3): the fixture matcher, plus the reader, writer and migration for `inspa/fixtures/`.

```
inspa/fixtures/
  _manifest.json          FixtureManifestSchema (@inspa/protocol): endpoints, shape source, origin, shape hash, host pin, Sample flag
  data/ empty/ error/     one folder per frame state; a missing file falls back to data/
    GET api.invoices.json
    GET api.invoices.[id].json        [id] matches any one path segment
    GET api.invoices~page=2.json      only when the query has page=2 (~ starts the query)
    gql.GetCustomers.json             GraphQL by operation name
    trpc.invoices.list.json           tRPC by procedure (batch calls are split)
  loading/                held: a matching request is never answered
```

A file is `{ "status": 500, "headers": {}, "delay": 250, "body": ... }` (`DataFixtureSchema`); any other JSON is the bare body, status 200.

## `@inspa/data` (pure: no Node or DOM API, safe in a service worker)

- `createFixtureSet(files: FixtureFile[], manifest?): FixtureSet` where `FixtureFile = { state, name, content }`.
- `matchRequest(set, { method, url, body?, state? }): MatchResult` -> `{ kind: "none" } | { kind: "held", sources } | { kind: "answer", answer: { status, headers, delayMs, body }, sources, params }`.
- `answerBody(answer): { text, contentType }`; `parseDataFixture(json)`; `stateFolder(stateId)`.
- Codec: `fixtureFileName(key)`, `fixtureStem(key)`, `parseFixtureName(name)`, `matchPath(pattern, path)`, `paramNames(path)`; `FixtureKey` is `rest | gql | trpc`.
- `shapeHash(shape): string` (stable under key order), `canonicalJson(value)`.

## `@inspa/data/node`

- `fixturesDirOf(root)`, `hasDataLayout(dir)`, `readFixtureDir(dir): FixtureSet`, `createFixtureDirReader(dir).load(): FixtureSet | null` (re-reads on change), `writeFixtureDir(dir, files, manifest?)`.
- Migration: `planMigration(oldFiles): MigrationPlan` (pure), `migrateFixtures(root, { write? }): { plan, written, moved }`; the CLI is `inspa fixtures migrate [--write]` (dry run by default; `--write` moves the old flat files to `.inspa/recovered/fixtures/`, nothing is deleted).

Limits (marked `shortcut:` in the code): tRPC transformers (superjson) are not applied; a GraphQL/tRPC fixture body is the operation's data; the CLI proxy adapter answers REST only (no request body, only `content-type` is sent), the service worker (DA-1) will do the rest.

## `@inspa/data/register` (DA-2)

`node --import @inspa/data/register`: patches `globalThis.fetch` so the dev server's own server-side fetch (server components, loaders, SSR) is answered from `INSPA_DATA_FIXTURES`, any host; unmatched requests go to the real fetch. The CLI sets `NODE_OPTIONS` and `INSPA_DATA_FIXTURES` only for a dev server it starts, and only with the new fixtures layout (`packages/cli/src/data-env.ts`). State: `INSPA_DATA_STATE`, else `data`; an `x-inspa-state` request header wins (limit: one state per server process, `shortcut:` in `register.ts`).
