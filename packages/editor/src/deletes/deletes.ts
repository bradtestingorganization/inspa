/**
 * Deleting what the person made, the same from every place: say what goes; an Undo where there is one, a question first
 * where there isn't. "Remove from canvas" is not this: it only takes a frame out of view.
 */
import { useMemo } from "react";
import { ORIGINAL_APP } from "@inspa/protocol";
import { startsDesign } from "../designs/model.js";
import type { Frame } from "../doc.js";
import type { Prototype } from "../drafts/prototypes.js";
import { prototypes } from "../drafts/prototypes.js";
import type { ChatSummary } from "../runs/chats.js";
import { useCommands, useDocApi, useSessionApi } from "../stores.js";
import { confirm } from "../surfaces/Confirm.js";
import { toast } from "../surfaces/toasts.js";
import type { LibraryPart } from "../system/commands.js";

export interface DeleteCommands {
  /** The other pages that link to the page at `route`, and whether a shared part (a menu) does. Rejects with why it can't go. */
  pagePlan: (route: string) => Promise<{ links: string[]; menu: boolean }>;
  /** One step in History; `step` is its number. Rejects with a sentence. */
  remove: (what: { page: string } | { prototype: string } | { component: string }, name: string) => Promise<{ step?: number }>;
  /** Deletes a chat; `stop` ends the message that is still going first. */
  chat: (id: string, stop: boolean) => Promise<void>;
}

/** A page of the app: not a drawing, a state of one, or a version. */
export const isPage = (f: Pick<Frame, "id" | "route" | "draft" | "stateOf">) =>
  f.route.startsWith("/") && !f.route.startsWith("/__inspa") && !f.draft && !f.stateOf && !/^option-|~/.test(f.id);

const why = (e: unknown, or: string) => (e instanceof Error && e.message ? e.message : or);

/** "Dashboard", "Dashboard and the menu", "Dashboard, Team and 3 more". */
export function linkWords(names: readonly string[], menu: boolean): string {
  const shown = names.slice(0, 2);
  const more = names.length - shown.length;
  const all = [...shown, ...(more ? [`${more} more`] : []), ...(menu ? ["a part your pages share"] : [])];
  return all.length < 2 ? (all[0] ?? "") : `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`;
}

/** What a page's question says. */
export function pageWords(plan: { links: string[]; menu: boolean }, names: (route: string) => string, on: "original" | "project" | "design"): string {
  const links = plan.links.length + (plan.menu ? 1 : 0);
  const where = {
    original: "This starts a new design without the page. Your original app keeps it.",
    project: "It goes from your project.",
    design: "It goes from this design only. Your original app stays as it is.",
  }[on];
  const to = links
    ? ` ${linkWords(plan.links.map(names), plan.menu).replace(/^a part/, "A part")} still ${links === 1 ? "links" : "link"} to it, and ${links === 1 ? "that link" : "those links"} will lead nowhere.`
    : "";
  return `${where}${to} You can undo this.`;
}

/** Back from the step that deleted it: plain Undo while it is the last one, else that step alone. */
const undoStep = (session: ReturnType<typeof useSessionApi>, cmd: ReturnType<typeof useCommands>, step: number | undefined) => {
  if (step === undefined || !cmd.revertSteps) return {};
  return {
    undo: () => {
      if (session.getState().cur === step && cmd.undo) return cmd.undo();
      cmd.revertSteps!([step]).catch((e: unknown) => toast(why(e, "It couldn't be brought back. Try Undo in History.")));
    },
  };
};

export function useDeletes() {
  const cmd = useCommands();
  const session = useSessionApi();
  const doc = useDocApi();
  return useMemo(() => {
    const { deletes } = cmd;
    if (!deletes) return null;
    const go = async (what: Parameters<DeleteCommands["remove"]>[0], name: string): Promise<boolean> => {
      try {
        const first = startsDesign(session.getState().designs);
        const { step } = await deletes.remove(what, name);
        // On the original app this made a design, which says so itself: that first, so the Undo stays in front.
        for (let i = 0; i < 20 && first && startsDesign(session.getState().designs); i++) await new Promise((r) => setTimeout(r, 100));
        toast(`Deleted ${name}`, undoStep(session, cmd, step));
        return true;
      } catch (e) {
        toast(why(e, "It wasn't deleted"));
        return false;
      }
    };
    return {
      page: async (frame: Pick<Frame, "name" | "route">, opener?: HTMLElement | null) => {
        let plan: Awaited<ReturnType<DeleteCommands["pagePlan"]>>;
        try {
          plan = await deletes.pagePlan(frame.route);
        } catch (e) {
          return void toast(why(e, "This page can't be deleted"));
        }
        const names = (route: string) => doc.getState().frames.find((f) => f.route === route)?.name ?? route;
        const list = session.getState().designs;
        const ok = await confirm({
          title: `Delete the page ${frame.name}?`,
          body: pageWords(plan, names, startsDesign(list) ? "original" : list?.open === ORIGINAL_APP ? "project" : "design"),
          action: "Delete page",
          danger: true,
          ...(opener ? { opener } : {}),
        });
        if (ok) await go({ page: frame.route }, frame.name);
      },
      prototype: async (p: Pick<Prototype, "slug" | "doc">) => {
        if (await go({ prototype: p.slug }, p.doc.title)) prototypes.setState({ open: null, playing: null, adding: null, link: null });
      },
      component: (part: Pick<LibraryPart, "id" | "name">) => go({ component: part.id }, part.name),
      chat: async (c: Pick<ChatSummary, "id" | "title" | "status">, opener?: HTMLElement | null) => {
        const going = c.status === "running" || c.status === "waiting";
        const ok = await confirm({
          title: `Delete the chat ${c.title}?`,
          body: `${going ? "Claude is still working in it and stops first. " : ""}Its messages can't be brought back. The changes made in it stay in your design.`,
          action: going ? "Stop and delete" : "Delete chat",
          danger: true,
          ...(opener ? { opener } : {}),
        });
        if (ok)
          await deletes.chat(c.id, going).then(
            () => toast(`Deleted the chat ${c.title}`),
            (e: unknown) => toast(why(e, "The chat wasn't deleted")),
          );
      },
    };
  }, [cmd, session, doc]);
}
