/**
 * Commands: the event socket (#12). `GET /api/events` upgrades to a WebSocket on which the daemon sends its events
 * (`../events.ts`); a plain `GET` without the upgrade is refused with 426. Its `response` here is one frame of that
 * socket ({@link EventSocketFrameSchema}): `hello` first, then `event`s.
 *
 * Schemas only, no exported types: `@inspa/ui` re-exports this package's types next to its own names (#60).
 */

import { EVENT_SOCKET_PATH, EventSocketFrameSchema, EventSocketQuerySchema } from "../events.js";
import { defineCommand } from "./command.js";

export const eventSocketCommand = defineCommand({
  name: "events.socket",
  group: "events",
  method: "GET",
  path: EVENT_SOCKET_PATH,
  summary:
    "Open the daemon's event socket (a WebSocket): `hello`, the events missed since `?boot=…&after=<seq>` when they are still kept, then every event as it happens.",
  request: EventSocketQuerySchema,
  response: EventSocketFrameSchema,
});

export const eventsCommands = [eventSocketCommand];
