/**
 * What the Library screens ask of the host (the daemon's `/api/library*`): the project's own parts, what its pages
 * build by hand more than once, and the libraries it can add. Tokens come from `panels` (loadTokens, setTokenValue).
 * What writes is `libraryEdits`, so a role that can't edit, or a look at the past, has none of it.
 */
import type { LibComponent } from "../panels/commands.js";

export {};

/** One component of the project's own. */
export interface LibraryPart {
  /** `file#Name`. */
  id: string;
  name: string;
  file: string;
  line: number;
  uses: number;
  /** Where it is used, `file:line:column` each. */
  places: string[];
  pages: Array<{ route: string; count: number }>;
  props: LibComponent["props"];
  description?: string;
  /** The other components its file exports (`CardTitle`). */
  with: string[];
  /** The props that pick a look, with their values. */
  kinds: Array<{ prop: string; values: string[]; default?: string }>;
  /** The words in it, when it takes some. */
  words: string | null;
  /** It can be drawn on its own. */
  drawn: boolean;
  /** When to use it, a line each. */
  note?: string;
  /** The library it came with ({@link LibraryGroup} id); none for the project's own. */
  library?: string;
  /** The package it comes from, when it is no file of the project (`file` is empty then). */
  from?: string;
  /** What it is for, in a few words. */
  about?: string;
  /** An ordinary use of it, with what goes inside: `tag` is the part itself in it. */
  snippet?: { jsx: string; tag: string };
  /** The props that can be switched on and off. */
  flags: string[];
  /** The prop that opens it, when part of it opens over the page. */
  opens?: string;
}

/** A library the project uses, and its parts the project hasn't got. */
export interface LibraryGroup {
  id: string;
  name: string;
  docs: string;
  missing: Array<{ name: string; line: string }>;
}

export interface LibraryData {
  parts: LibraryPart[];
  groups: LibraryGroup[];
  /** Each token's uses, in classes and in `var()`; one nothing uses is left out. */
  uses: Record<string, { n: number; files: Array<{ file: string; n: number }> }>;
  /** The page that draws the parts, or null when this app has none to draw them with. */
  preview: string | null;
  newScreens: string | null;
}

/** Something the pages build by hand more than once. */
export interface Repeat {
  id: string;
  name: string;
  tag: string;
  sites: Array<{ src: string; file: string; words: string; differs: Array<{ name: string; value: string }> }>;
  fields: Array<{ at: string; name: string; value: string; needed: boolean }>;
}

/** A library Inspa can add, and what adding it does to this project. */
export interface KnownLibrary {
  id: string;
  name: string;
  packages: string[];
  docs: string;
  inUse: boolean;
  /** Why it can't be added here. */
  blocked?: string;
  plan: string[];
}

export interface LibraryApi {
  load: () => Promise<LibraryData>;
  /** All of them, or with `at` the piece written there and the others like it. */
  repeats: (at?: string) => Promise<Repeat[]>;
  /** The file a part is written in. */
  code: (id: string) => Promise<string>;
  libraries: () => Promise<{ libraries: KnownLibrary[]; newScreens: string | null }>;
}

export interface LibraryEdits {
  /** Makes a component from the first site and swaps every one of them for it, as one step. */
  makeComponent: (req: {
    sites: string[];
    name: string;
    fields: string[];
    route?: string;
  }) => Promise<{ message: string; name: string; componentFile: string }>;
  notComponent: (id: string) => Promise<void>;
  setNote: (id: string, text: string) => Promise<void>;
  add: (id: string) => Promise<{ message: string }>;
  /** Copies more of shadcn/ui's parts into the project, by their names there. */
  addParts: (names: string[]) => Promise<{ message: string }>;
  /** The library new screens are made with; null is the project's own. */
  setNewScreens: (id: string | null) => Promise<void>;
  /** An agent run that writes one new component, used nowhere yet. */
  askForComponent: (prompt: string) => void;
}

declare module "../stores.js" {
  interface EditorCommands {
    system?: {
      /** One render of a component through the app's harness page, for a drawing it is in; null without a running app. */
      cellUrl?: (c: { name: string; file: string }, props: Record<string, string | boolean>, state: "hover" | "disabled" | null) => string | null;
    };
    library?: LibraryApi;
    libraryEdits?: LibraryEdits;
  }
}
