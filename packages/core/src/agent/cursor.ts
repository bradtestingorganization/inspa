// moved to @inspa/agents (#200, part 2): the Cursor CLI adapter (src/cursor.ts). index.ts and the tests keep
// importing "./cursor.js"; part 3 drops this file once they import @inspa/agents themselves.
export {
  CURSOR_BINS,
  CURSOR_GUEST_UNAVAILABLE,
  CursorAgent,
  cursorArgs,
  cursorEnv,
  cursorGuestRefusal,
  cursorModelId,
  type CursorAgentOptions,
  type CursorChild,
  type CursorSpawner,
  type CursorStreamEvent,
} from "@inspa/agents";
