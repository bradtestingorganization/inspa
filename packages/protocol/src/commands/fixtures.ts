/**
 * Commands: fixtures (#242, master doc › PANEL-Actions › P0-1 "Run without a local backend"), served by the CLI's
 * `fixtures-api.ts` on the app proxy's fixtures store (`packages/cli/src/proxy/fixtures.ts`). The request and answer
 * schemas are `FIXTURE_COMMANDS` (`../fixtures.ts`); this file gives each its route.
 *
 * Refusals are {@link ErrorReplySchema} with `ok: false`: 400 `invalid-request`, 409 `no-proxy` (the app is opened
 * without the Inspa proxy, so nothing passes through it) and 409 `other-file` (a name other than the fixtures file
 * this run opened; `inspa --fixtures-name <name>` picks it).
 */

import { FIXTURE_COMMANDS } from "../fixtures.js";
import { defineCommand } from "./command.js";

export const startFixturesRecordCommand = defineCommand({
  name: "fixtures.record.start",
  group: "fixtures",
  method: "POST",
  path: "/api/fixtures/record/start",
  summary: FIXTURE_COMMANDS["fixtures.record.start"].summary,
  request: FIXTURE_COMMANDS["fixtures.record.start"].request,
  response: FIXTURE_COMMANDS["fixtures.record.start"].response,
});

export const stopFixturesRecordCommand = defineCommand({
  name: "fixtures.record.stop",
  group: "fixtures",
  method: "POST",
  path: "/api/fixtures/record/stop",
  summary: FIXTURE_COMMANDS["fixtures.record.stop"].summary,
  request: FIXTURE_COMMANDS["fixtures.record.stop"].request,
  response: FIXTURE_COMMANDS["fixtures.record.stop"].response,
});

export const listFixturesCommand = defineCommand({
  name: "fixtures.list",
  group: "fixtures",
  method: "GET",
  path: "/api/fixtures",
  summary: FIXTURE_COMMANDS["fixtures.list"].summary,
  request: FIXTURE_COMMANDS["fixtures.list"].request,
  response: FIXTURE_COMMANDS["fixtures.list"].response,
});

export const setFixturesModeCommand = defineCommand({
  name: "fixtures.mode",
  group: "fixtures",
  method: "POST",
  path: "/api/fixtures/mode",
  summary: FIXTURE_COMMANDS["fixtures.mode"].summary,
  request: FIXTURE_COMMANDS["fixtures.mode"].request,
  response: FIXTURE_COMMANDS["fixtures.mode"].response,
});

/** The fixtures commands, for `COMMANDS`. */
export const fixturesCommands = [startFixturesRecordCommand, stopFixturesRecordCommand, listFixturesCommand, setFixturesModeCommand];
