/**
 * The wireframe kit in drafts (#569, FR-18; Decisions › Wireframe kit): for a draft with no design system the Library's
 * Components tab lists the kit's grey WF-* parts (`wireframeLibrary()`, in the Library panel's own `LibComponent`
 * shape, to drag onto a blank draft), and a placed part is drawn here straight from @inspa/kit/wireframe (it needs no
 * harness page). A repo with its own components swaps to them: the Library only lists these when no repo is linked.
 */
import { WIREFRAME_COMPONENTS, WireframeRoot } from "@inspa/kit/wireframe";
import "@inspa/kit/wireframe.css";
import type { LibComponent } from "../panels/commands.js";
import type { BlankItem } from "./blank.js";

/** The `file` a wireframe part is dragged with and imported from. */
export const WIREFRAME_FILE = "@inspa/kit/wireframe";
export const WIREFRAME_FOLDER = "Wireframe kit";

export const isWireframe = (i: Pick<BlankItem, "import">): boolean => i.import === WIREFRAME_FILE;

/** The kit as Library components: name, the file to drag with it, and what it is. */
export function wireframeLibrary(): LibComponent[] {
  return WIREFRAME_COMPONENTS.map((c) => ({
    name: c.name,
    file: WIREFRAME_FILE,
    line: 0,
    folder: WIREFRAME_FOLDER,
    shared: true,
    props: [],
    description: c.description,
    uses: 0,
  }));
}

/** Where a part first lands: the manifest's default size (a null height follows the content). */
export function wireframeSize(name: string): { w: number; h: number } | null {
  const c = WIREFRAME_COMPONENTS.find((x) => x.name === name);
  return c ? { w: c.size.width, h: c.size.height ?? 120 } : null;
}

/** One placed part, drawn at its box. */
export function WireframeItem({ item }: { item: BlankItem }) {
  const c = WIREFRAME_COMPONENTS.find((x) => x.name === item.component);
  if (!c) return <span className="ed-bd-name">{item.component}</span>;
  const C = c.component;
  return (
    <WireframeRoot style={{ width: "100%", height: "100%", pointerEvents: "none" }}>
      <C size={{ width: "100%", height: "100%" }} />
    </WireframeRoot>
  );
}
