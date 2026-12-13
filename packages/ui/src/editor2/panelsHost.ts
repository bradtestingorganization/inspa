/**
 * The rail's Library, Checks and Comments panels, host side (#741, #548; master doc › E08 Panels, PN-4 to PN-9): the
 * daemon's own routes through the API client the classic editor uses, in the shapes `@inspa/editor`'s PanelsApi names.
 * A route the client lacks leaves its command out, and the panel shows that part disabled.
 */
import type { CheckRow, EditorCommands } from "@inspa/editor";
import type { InspaApi } from "../api.js";
import { screenSelection } from "./hostComposer.js";
import { PROMPT_EVENT, type PromptDetail } from "./hostRuns.js";
import { contrastMatrix } from "../contrastMatrix.js";
import { auditPage, fixesFor, isAuditElements } from "../pageAuditModel.js";
import type { FontCategory } from "../FontLibrary.js";
import { ASSET_TYPES, MAX_ASSET_BYTES, type AssetType } from "../assets.js";

/** The file's bytes as base64 with no prefix. */
function base64Of(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ""));
    r.onerror = () => reject(new Error(`Couldn't read ${file.name}`));
    r.readAsDataURL(file);
  });
}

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
      ...(api.planTokenRename ? { planTokenRename: (from, to) => api.planTokenRename!(from, to) } : {}),
      ...(api.renameToken ? { renameToken: async (from, to) => void (await api.renameToken!(from, to)) } : {}),
      ...(api.addToken ? { addToken: async (token) => void (await api.addToken!(token)) } : {}),
      ...(api.listImages && api.imageUrl
        ? {
            loadAssets: async () => {
              const list = await api.listImages!();
              return { folder: list.folder, assets: list.assets.map((a) => ({ name: a.name, path: a.path, url: api.imageUrl!(a.path) })) };
            },
          }
        : {}),
      ...(api.addAsset
        ? {
            addAsset: async (file) => {
              if (!(ASSET_TYPES as readonly string[]).includes(file.type)) throw new Error(`${file.name}: only SVG, PNG, JPEG or WebP files can be added.`);
              if (file.size > MAX_ASSET_BYTES) throw new Error(`${file.name}: assets can be at most ${MAX_ASSET_BYTES / (1024 * 1024)} MB.`);
              return api.addAsset!({ name: file.name, mediaType: file.type as AssetType, data: await base64Of(file) });
            },
          }
        : {}),
      ...(api.replaceImage ? { replaceImage: async (target, asset) => ({ message: (await api.replaceImage!({ target, asset })).message }) } : {}),
      ...(api.searchFonts ? { searchFonts: (q) => api.searchFonts!(q) } : {}),
      ...(api.addFont
        ? {
            addFont: async (family, category) => ({
              token: (await api.addFont!({ source: "google", family, category: category as FontCategory })).token,
            }),
          }
        : {}),
      ...(api.getSystemAudit ? { loadAudit: () => api.getSystemAudit!() } : {}),
      ...(api.getTokens
        ? {
            contrastMatrix: async () => {
              const { tokens } = await api.getTokens!();
              const m = contrastMatrix(tokens);
              return { names: m.colors.map((c) => c.name), values: m.colors.map((c) => c.resolved), ratios: m.cells.map((row) => row.map((c) => c.ratio)) };
            },
          }
        : {}),
      ...(api.getTokens
        ? {
            // The page audit's own model (#351): the off-token values and the text below AA, each with its nearest token.
            auditPage: async (elements) => {
              if (!isAuditElements(elements)) return [];
              const { tokens } = await api.getTokens!();
              const report = auditPage(elements, tokens);
              const rows: CheckRow[] = [];
              for (const g of report.groups) {
                for (const f of g.findings) {
                  const base = { id: f.id, src: f.src, component: f.component, tag: f.tag, where: f.where, count: f.count };
                  if (f.kind === "contrast") {
                    const fix = fixesFor(f, tokens)[0];
                    rows.push({
                      ...base,
                      kind: "contrast",
                      prop: "color",
                      from: f.contrast?.foreground ?? "",
                      ...(fix ? { token: fix.token } : {}),
                      ...(f.contrast ? { ratio: f.contrast.ratio, required: f.contrast.required } : {}),
                    });
                    continue;
                  }
                  const fixes = fixesFor(f, tokens);
                  for (const v of f.values) {
                    const fix = fixes.find((x) => x.prop === v.prop);
                    rows.push({
                      ...base,
                      id: `${f.id}|${v.prop}`,
                      kind: "off-token",
                      prop: v.prop,
                      from: v.value,
                      ...(fix ? { token: fix.token, far: fix.far } : {}),
                      ...(v.nearest ? { distance: v.nearest.distance } : {}),
                    });
                  }
                }
              }
              return rows;
            },
          }
        : {}),
      ...(api.listNotes ? { loadNotes: () => api.listNotes!() } : {}),
      ...(api.addNote ? { addNote: (req) => api.addNote!(req) } : {}),
      ...(api.resolveNote ? { resolveNote: (id, resolved) => api.resolveNote!(id, resolved) } : {}),
      ...(api.deleteNote ? { deleteNote: (id) => api.deleteNote!(id) } : {}),
    },
  };
}
