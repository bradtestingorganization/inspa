/**
 * The inspector's commands (#545), added to `EditorCommands` from here rather than in stores.tsx, which other slices
 * are changing at the same time (#312's collision rules). Inspector.tsx imports this file, so every program that
 * imports @inspa/editor sees them.
 */
export {};

declare module "../stores.js" {
  interface EditorCommands {
    /**
     * IN-2: open the selection's source (`file:line[:col]`, as the overlay stamps it) in the configured editor app.
     * Left out, the header's path is shown but disabled.
     */
    openSource?: (src: string) => void;
  }
}
