/** What Home shows: packages/cli/src/launcher/routes/home.ts. */
import { LIBRARY } from "@inspa/protocol";
import { nameFromRoute } from "../screenName.js";
import { libraryUrl } from "../shell/tabLink.js";
import type { LauncherApi } from "./api.js";

/** The slug that stands for the app as it is, without a design. */
export const ORIGINAL = "original";

export interface HomeDesign {
  slug: string;
  name: string;
  changes: number;
  prototypes: number;
  status: "draft" | "in-review" | "approved" | "shipped" | "closed" | "handed-off";
  pr?: { number: number };
  /** When its picture was taken. */
  picture: number | null;
  lastUsed: string;
}

export interface HomeProject {
  path: string;
  name: string;
  missing: boolean;
  running: boolean;
  /** The branch the app is on; null without git. */
  branch: string | null;
  /** Why it can have no designs. */
  noDesigns?: string;
  /** Inspa started it, and changes go into the project itself. */
  direct?: boolean;
  picture: number | null;
  designs: HomeDesign[];
  /** What was changed in its library; none: it is as the app has it. */
  library?: HomeDesign;
}

export interface HomePage {
  path: string;
  /** The name it has on the canvas. */
  label: string;
  dynamic: boolean;
}

export interface ProjectPages {
  stack: string[];
  pages: HomePage[];
}

/** Where to land once the project is open. */
export interface Target {
  /** A design's slug, {@link ORIGINAL}, `LIBRARY`, or null for a new one. Absent: as it was left. */
  design?: string | null;
  page?: string;
  /** Only that page, filling the canvas. */
  alone?: boolean;
}

export const readHome = (api: LauncherApi, prs = false) =>
  api.get<{ projects: HomeProject[] }>(`/api/launcher/home${prs ? "?prs=1" : ""}`).then((r) => r.projects);
export const readPages = (api: LauncherApi, path: string): Promise<ProjectPages> =>
  api
    .get<{ stack: string[]; pages: Array<Omit<HomePage, "label">> }>(`/api/launcher/home/pages?path=${encodeURIComponent(path)}`)
    .then(({ stack, pages }) => ({ stack, pages: pages.map((p) => ({ ...p, label: nameFromRoute(p.path) })) }));
export const pictureUrl = (path: string, slug: string, at: number) =>
  `/api/launcher/home/picture?path=${encodeURIComponent(path)}&slug=${encodeURIComponent(slug)}&at=${at}`;

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** The line under a design, and the colour of its dot. */
export function designLine(d: HomeDesign): { text: string; tone?: "sel" | "ok" | "component" } {
  if (d.pr) {
    const state = { draft: "", "handed-off": "", "in-review": ", open", approved: ", approved", shipped: ", merged", closed: ", closed" }[d.status];
    return { text: `Pull request ${d.pr.number}${state}`, ...(d.status === "closed" ? {} : { tone: "ok" }) };
  }
  if (d.status !== "draft") return { text: "Sent", tone: "ok" };
  if (d.changes) return { text: `${count(d.changes, "change")}, not sent`, tone: "sel" };
  if (d.prototypes) return { text: count(d.prototypes, "prototype"), tone: "component" };
  return { text: "No changes yet" };
}

/** The canvas's address, on `target`'s page when it names one (editor2/EditorHost.tsx reads it). */
export function canvasUrl(editorUrl: string, target: Target): string {
  if (target.design === LIBRARY) return libraryUrl(editorUrl);
  if (!target.page) return editorUrl;
  const url = new URL(editorUrl);
  url.searchParams.set("page", target.page);
  if (target.alone) url.searchParams.set("alone", "1");
  return url.toString();
}
