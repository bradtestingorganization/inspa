// The Library screens: the project's own parts, what its pages repeat by hand, and adding a library.
import type { LibraryApi as EditorLibrary, LibraryEdits } from "@inspa/editor";
import type { Http } from "./http.js";

export interface LibraryApi {
  library?: EditorLibrary;
  libraryEdits?: Omit<LibraryEdits, "askForComponent">;
}

export function libraryApi({ call, postJson }: Http): Required<LibraryApi> {
  const at = (path: string, key: string, value: string) => `/api/library/${path}?${key}=${encodeURIComponent(value)}`;
  return {
    library: {
      load: () => call("/api/library"),
      repeats: async (src) =>
        (await call<{ repeats: Awaited<ReturnType<EditorLibrary["repeats"]>> }>(src ? at("repeats", "at", src) : "/api/library/repeats")).repeats,
      code: async (id) => (await call<{ code: string }>(at("code", "id", id))).code,
      libraries: () => call("/api/library/libraries"),
    },
    libraryEdits: {
      makeComponent: (req) => postJson("/api/library/component", req),
      notComponent: async (id) => void (await postJson("/api/library/not-component", { id })),
      setNote: async (id, text) => void (await postJson("/api/library/note", { id, text })),
      add: (id) => postJson("/api/library/add", { id }),
      addParts: (names) => postJson("/api/library/add-parts", { names }),
      setNewScreens: async (id) => void (await postJson("/api/library/new-screens", { id })),
    },
  };
}
