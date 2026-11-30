/**
 * What the people area asks of the host, added to `EditorCommands` from here (the same way panels/commands.ts does),
 * so stores.tsx stays as it is. A command the host leaves out is simply not used.
 */
export {};

declare module "../stores.js" {
  interface EditorCommands {
    /** Presence (PP-3): tell the room which screen you are on and what you have selected there. */
    where?: (route: string | null, focus: { src: string; label?: string } | null) => void;
  }
}
