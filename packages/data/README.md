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

## The service worker (DA-1)

`src/worker.ts` (`installDataWorker(scope)`) is bundled by `scripts/build-sw.mjs` into `dist/sw.bundle.js` (export `@inspa/data/sw`, about 5 KB: the matcher only). The CLI proxy serves it at `/__inspa/data/sw.js?t=<session token>` with `Service-Worker-Allowed: /` (the proxy's own origin: the frame's, never the user's browser), and the fixtures at `GET /__inspa/data/fixtures` (the `FixtureSet` as JSON, ETag, `x-inspa-token`). The overlay registers it inside a frame only when `window.__INSPA__.dataWorker` is set, which the proxy does only when `inspa/fixtures/` is in the new layout. The worker answers `fetch`/XHR to any host from the frame's state (`x-inspa-state`, else `__inspa_state` on the page's URL, else `data`), holds `loading`, passes unmatched requests to the network, re-checks the fixtures at most once a second (so a hand edit shows on the next request), and unregisters itself when the daemon is unreachable or is another session (403/404).

First load: the first requests go out before the worker controls the page, so the overlay reloads the frame once after the worker is ready (guarded by the navigation type, so never a loop). Not yet: the Vite plugin and Next adapter paths (no proxy, so no endpoint to serve the worker); the proxy path is the zero-config one.

## `@inspa/data/register` (DA-2)

`node --import @inspa/data/register`: patches `globalThis.fetch` so the dev server's own server-side fetch (server components, loaders, SSR) is answered from `INSPA_DATA_FIXTURES`, any host; unmatched requests go to the real fetch. The CLI sets `NODE_OPTIONS` and `INSPA_DATA_FIXTURES` only for a dev server it starts, and only with the new fixtures layout (`packages/cli/src/data-env.ts`). State: `INSPA_DATA_STATE`, else `data`; an `x-inspa-state` request header wins (limit: one state per server process, `shortcut:` in `register.ts`).

## Sample data (DA-4), `@inspa/data/node`

`generateSampleData({ root, agent, endpoints?, mode?, confirm? })`: (1) the repo's mocks (`readRepoMocks`: MSW literals, `__mocks__/*.json`, seed exports; no AI), (2) else ONE run of the designer's agent through the existing adapter with the brief (`buildFixturesPrompt`: every endpoint's shape, the project, the fixed brief) writing `data/`, `empty/`, `error/`, (3) every fixture is checked against its shape, a failure goes back once, what still fails is listed in `failed` and never written. The manifest gets `from` (`repo-mock`, `agent-run`), `sample: true`, the shape `hash` and a `contentHash`. `dataStatus(root)` lists every endpoint with its fixtures, `outOfDate` (shape hash moved) and `handEdited` (from `hand`, or the file differs from `contentHash`): a hand-edited fixture is only overwritten with `confirm`. No agent: `error: "no-agent"`, nothing invented. Routes: `GET /api/data/status`, `POST /api/data/generate`, `POST /api/data/regenerate` (contract at the top of `packages/cli/src/data-api.ts`). `INSPA_AGENT=fake` writes deterministic fixtures from the shapes (`INSPA_FAKE_BAD_FIXTURE=1`: one invalid fixture in the first pass).
