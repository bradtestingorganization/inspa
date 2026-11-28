/**
 * Icon picker (#473): swap the selected icon for another icon the repo actually has, as one JSX
 * edit, no agent. The repo's icons come from `GET /api/icons` (lucide-react, @heroicons/react,
 * @radix-ui/react-icons in package.json, local icon components, SVGR files); local ones show a
 * live preview, library ones their name. Choosing one changes the tag at the call site, keeps
 * every prop and fixes the imports (`POST /api/icons/swap`), as one History step that Undo reverts.
 *
 * `useIconSwap` asks `GET /api/icons/at` whenever the selection changes: when the element is an
 * icon (or directly wraps one) the Inspector gets **Swap icon…** and the palette's "Swap icon"
 * is enabled; otherwise the command says why.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { IconAtInfo, IconCatalogInfo, IconSwapRequest, IconSwapResponse, InspaApi, RepoIconInfo } from "./api.js";
import type { Command } from "./commands.js";

export interface IconPickerProps {
  /** The selected element's call site (`file:line:col`). */
  target: string;
  /** The icon at the target. */
  current: IconAtInfo;
  listIcons: () => Promise<IconCatalogInfo>;
  previewUrl?: (icon: { name: string; from: string }) => string;
  swapIcon: (req: IconSwapRequest) => Promise<IconSwapResponse>;
  route?: () => { route?: string };
  busy?: boolean;
  onApplied: (res: IconSwapResponse) => void;
  onClose: () => void;
}

type Load<T> = { kind: "loading" } | { kind: "ok"; value: T } | { kind: "error"; message: string };
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** `./components/icons/HelpIcon.js` imported from `src/layout/Sidebar.tsx` → `src/layout/components/icons/HelpIcon` (no extension). */
function resolveSpec(fromFile: string, spec: string): string {
  const parts = fromFile.split("/").slice(0, -1);
  for (const seg of spec.replace(/\?.*$/, "").split("/")) {
    if (seg === "..") parts.pop();
    else if (seg && seg !== ".") parts.push(seg);
  }
  return parts.join("/").replace(/\.(?:[cm]?[jt]sx?)$/, "");
}

/** Is this catalog icon the one at the target? */
export function isCurrentIcon(icon: RepoIconInfo, current: IconAtInfo, file: string): boolean {
  if (icon.name !== current.name) return false;
  if (!current.from.startsWith(".")) return icon.from === current.from;
  const at = resolveSpec(file, current.from);
  const own = icon.from.replace(/\.(?:[cm]?[jt]sx?)$/, "");
  return own === at || icon.from.replace(/\/[^/]+$/, "") === at;
}

/** Filter by name or source, case-insensitively; `arrow down` matches `ArrowDownTrayIcon`. */
export function filterIcons(icons: RepoIconInfo[], query: string): RepoIconInfo[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return icons;
  return icons.filter((i) => {
    const hay = `${i.name} ${i.from}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

const MAX_SHOWN = 300;

export function IconPicker({ target, current, listIcons, previewUrl, swapIcon, route, busy, onApplied, onClose }: IconPickerProps) {
  const [icons, setIcons] = useState<Load<IconCatalogInfo>>({ kind: "loading" });
  const [query, setQuery] = useState("");
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const file = target.replace(/:\d+(:\d+)?$/, "");

  useEffect(() => searchRef.current?.focus(), []);
  useEffect(() => {
    let live = true;
    listIcons().then(
      (value) => live && setIcons({ kind: "ok", value }),
      (e: unknown) => live && setIcons({ kind: "error", message: message(e) }),
    );
    return () => {
      live = false;
    };
  }, [listIcons]);

  const filtered = useMemo(() => (icons.kind === "ok" ? filterIcons(icons.value.icons, query) : []), [icons, query]);
  const disabled = applying || !!busy;

  const apply = async (icon: RepoIconInfo) => {
    if (disabled) return;
    setApplying(true);
    setError(null);
    try {
      onApplied(await swapIcon({ target, icon: { name: icon.name, from: icon.from }, ...(route?.() ?? {}) }));
    } catch (e) {
      setError(`Couldn't swap the icon: ${message(e)}`);
    } finally {
      setApplying(false);
    }
  };

  return (
    <section className="ip-audit ip-swap ip-icon-picker" aria-label="Swap icon" data-testid="icon-picker" onKeyDown={(e) => e.key === "Escape" && onClose()}>
      <header className="ip-audit-head">
        <strong>Swap icon</strong>
        <span className="ip-audit-summary" data-testid="icon-picker-current">
          <code>{`<${current.name}>`}</code> from <code>{current.from}</code>
        </span>
        <button type="button" className="ip-audit-close" aria-label="Close swap icon" title="Close" onClick={onClose}>
          ×
        </button>
      </header>
      <div className="ip-replace-form">
        <input
          ref={searchRef}
          type="search"
          className="ip-comps-search"
          placeholder="Search the repo's icons"
          aria-label="Search icons"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      {icons.kind === "loading" && <p className="ip-replace-done">Loading icons…</p>}
      {icons.kind === "error" && <p className="ip-audit-note">Couldn't list icons: {icons.message}</p>}
      {icons.kind === "ok" && icons.value.sources.length > 0 && (
        <p className="ip-replace-done" data-testid="icon-picker-sources">
          {icons.value.sources.map((s) => `${s.label} (${s.count}${s.partial ? ", common subset: not installed" : ""})`).join(" · ")}
        </p>
      )}
      {icons.kind === "ok" && filtered.length === 0 && (
        <p className="ip-replace-done">{query ? `No icons match “${query}”.` : "This repo has no icon library or icon components to choose from."}</p>
      )}
      {filtered.length > 0 && (
        <ul className="ip-image-grid" aria-label="Icons in the repo">
          {filtered.slice(0, MAX_SHOWN).map((icon) => {
            const same = isCurrentIcon(icon, current, file);
            return (
              <li key={`${icon.from}#${icon.name}`}>
                <button
                  type="button"
                  className="ip-image-choice"
                  data-testid="icon-picker-choice"
                  disabled={disabled || same}
                  title={same ? "This is the current icon" : `${icon.name} from ${icon.from}`}
                  onClick={() => void apply(icon)}
                >
                  {icon.preview && previewUrl ? (
                    <img src={previewUrl(icon)} alt="" loading="lazy" />
                  ) : (
                    <span className="ip-icon-glyph" aria-hidden="true">
                      {icon.name.replace(/Icon$/, "").slice(0, 2)}
                    </span>
                  )}
                  <span className="ip-swap-file">{same ? "current" : icon.name}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {filtered.length > MAX_SHOWN && <p className="ip-replace-done">Showing the first {MAX_SHOWN} of {filtered.length}; search to find more.</p>}
      {applying && (
        <p className="ip-replace-done" role="status">
          Swapping…
        </p>
      )}
      {error && (
        <p className="ip-audit-note" role="alert" data-testid="icon-picker-error">
          {error}
        </p>
      )}
    </section>
  );
}

export interface IconSwapOptions {
  /** The single selected element's call site, or null. */
  target: string | null;
  api: Pick<InspaApi, "listIcons" | "iconAt" | "iconPreviewUrl" | "swapIcon">;
  /** Changes whenever the session does, so the check is redone after an edit. */
  stamp: string;
  busy: boolean;
  route: () => { route?: string };
  onApplied: (res: IconSwapResponse) => void;
}

export interface IconSwapUi {
  command: Command;
  /** The Inspector's **Swap icon…** button, or null when the selection isn't an icon. */
  action: ReactNode;
  /** The open picker, or null. */
  picker: ReactNode;
}

export function useIconSwap(opts: IconSwapOptions): IconSwapUi {
  const { target, api, stamp, busy } = opts;
  const [found, setFound] = useState<{ target: string; icon: IconAtInfo | null; error?: string } | null>(null);
  const [open, setOpen] = useState(false);
  const iconAtRef = useRef(api.iconAt);
  iconAtRef.current = api.iconAt;
  const available = !!api.iconAt && !!api.listIcons && !!api.swapIcon;

  useEffect(() => {
    const ask = iconAtRef.current;
    if (!target || !ask || !available) return;
    let live = true;
    ask(target).then(
      (icon) => live && setFound({ target, icon }),
      (e: unknown) => live && setFound({ target, icon: null, error: message(e) }),
    );
    return () => {
      live = false;
    };
  }, [target, available, stamp]);

  const current = found && found.target === target ? found.icon : null;
  useEffect(() => {
    if (!current) setOpen(false);
  }, [current]);

  const enabled = available && !!current && !busy;
  const reason = !available
    ? "This server can't swap icons"
    : !target
      ? "Select an icon first"
      : !found || found.target !== target
        ? "Checking whether it's an icon…"
        : !current
          ? (found.error ?? "The selection isn't an icon")
          : undefined;

  const command: Command = {
    id: "swap-icon",
    title: "Swap icon",
    group: "Selection",
    keywords: "icon replace change glyph symbol lucide heroicons radix svg picker",
    disabled: !enabled,
    ...(reason ? { reason } : {}),
    run: () => enabled && setOpen(true),
  };

  const action = current ? (
    <button
      type="button"
      className="ip-link-btn ip-insp-swap"
      data-testid="inspector-swap-icon"
      disabled={busy}
      title={`Show another of the repo's icons instead of ${current.name}, written into the code`}
      onClick={() => setOpen(true)}
    >
      Swap icon…
    </button>
  ) : null;

  const picker =
    open && current && target && api.listIcons && api.swapIcon ? (
      <IconPicker
        target={target}
        current={current}
        listIcons={api.listIcons}
        {...(api.iconPreviewUrl ? { previewUrl: api.iconPreviewUrl } : {})}
        swapIcon={api.swapIcon}
        route={opts.route}
        busy={busy}
        onApplied={(res) => {
          setOpen(false);
          opts.onApplied(res);
        }}
        onClose={() => setOpen(false)}
      />
    ) : null;

  return { command, action, picker };
}
