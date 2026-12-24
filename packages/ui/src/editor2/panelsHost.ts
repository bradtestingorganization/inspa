/**
 * The rail's Library, Checks and Comments panels, host side (#741, #548; master doc › E08 Panels, PN-4 to PN-9): the
 * daemon's own routes through the API client the classic editor uses, in the shapes `@inspa/editor`'s PanelsApi names.
 * A route the client lacks leaves its command out, and the panel shows that part disabled.
 */
import type { EditorCommands } from "@inspa/editor";
import type { AddFontRequest } from "@inspa/core";
import type { InspaApi } from "../api.js";
import { screenSelection } from "./hostComposer.js";
import { inTurn } from "./hostInspector.js";
import { PROMPT_EVENT, type PromptDetail } from "./hostRuns.js";

export function panelsCommands(api: InspaApi): Pick<EditorCommands, "panels"> {
  return {
    panels: {
      ...(api.moveElement ? { moveElement: async (req) => ({ message: (await api.moveElement!(req)).message }) } : {}),
      ...(api.getComponentLibrary ? { loadComponents: async () => api.getComponentLibrary!() } : {}),
      ...(api.insert
        ? {
            insertComponent: async (req) => {
              const r = await api.insert!(req);
              return { message: r.message, src: r.src };
            },
          }
        : {}),
      ...(api.addVariantPlan
        ? {
            // The classic Add variant: a structured prompt on the component's own definition, run as one agent edit.
            addVariant: async (req) => {
              const plan = await api.addVariantPlan!(req);
              const detail: PromptDetail = {
                prompt: plan.prompt,
                selection: screenSelection(plan.src, { name: plan.component, w: 0, h: 0 }),
                context: `Component: ${plan.component} (${plan.file})`,
              };
              window.dispatchEvent(new CustomEvent(PROMPT_EVENT, { detail }));
              return { message: `Adding ${req.value} to ${plan.component}` };
            },
          }
        : {}),
      ...(api.getTokens ? { loadTokens: async () => api.getTokens!() } : {}),
      ...(api.getTokenRefs ? { tokenRefs: (name) => api.getTokenRefs!(name) } : {}),
      ...(api.setTokenValue
        ? {
            setTokenValue: async (name, value, mode) => {
              const r = await api.setTokenValue!(name, value, mode);
              return r.notice ? { notice: r.notice } : undefined;
            },
          }
        : {}),
      ...(api.getTokenModel ? { loadTokenModel: () => api.getTokenModel!() } : {}),
      ...(api.addToken ? { addToken: async (token) => void (await api.addToken!(token)) } : {}),
      ...(api.listImages && api.imageUrl
        ? {
            loadAssets: async () => {
              const list = await api.listImages!();
              return { folder: list.folder, assets: list.assets.map((a) => ({ name: a.name, path: a.path, url: api.imageUrl!(a.path) })) };
            },
          }
        : {}),
      ...(api.imageSource ? { imageSource: (target) => api.imageSource!(target) } : {}),
      ...(api.replaceImage
        ? {
            replaceImage: async (target, image) => {
              const { message, src } = await inTurn(() => api.replaceImage!({ target, ...(typeof image === "string" ? { asset: image } : { upload: image }) }));
              return { message, src };
            },
          }
        : {}),
      ...(api.searchFonts ? { searchFonts: (query) => api.searchFonts!(query) } : {}),
      ...(api.addFont ? { addFont: (font) => inTurn(() => api.addFont!(font as AddFontRequest)) } : {}),
      ...(api.getSystemAudit ? { loadAudit: () => api.getSystemAudit!() } : {}),
      ...(api.listNotes ? { loadNotes: () => api.listNotes!() } : {}),
      ...(api.addNote ? { addNote: (req) => api.addNote!(req) } : {}),
      ...(api.resolveNote ? { resolveNote: (id, resolved) => api.resolveNote!(id, resolved) } : {}),
      ...(api.deleteNote ? { deleteNote: (id) => api.deleteNote!(id) } : {}),
    },
  };
}
