/**
 * The theme chip (FR-6; master doc › E04 Frames, anatomy callout 4 and the "Every part, specified" row): a sun or moon
 * and the word, with Light, Dark and System in its menu. It shows only when the app has a dark mode
 * (`app.viewports.darkMode.has`, a dark class, attribute or prefers-color-scheme in its CSS). Picking asks the host
 * through `FrameCommands.setTheme`; the host forces it in that one frame with the overlay's `inspa:force-theme`. The
 * frame's theme is the app's, never inspa's own (SY-4): nothing here touches the editor's theme.
 *
 * It joins every header through `registerFrameChip` at order 30, after the size chip (20). This module also loads the
 * size chip, so the index's one export line brings both.
 */
import type { Frame } from "../doc.js";
import { useView } from "../stores.js";
import type { FrameTheme } from "./facts.js";
import { useAppViewports, useFrameCommands, useFrameFacts } from "./facts.js";
import { registerFrameChip, useChipTone, type FrameChip } from "./FrameHeader.js";
import { ChipAction, ChipMenu, ChipRow, Chevron, SizeChip, useChipMenu } from "./SizeChip.js";
import { hasThemeChip, themeLabel, THEMES } from "./sizes.js";

export { SizeChip };

/** Sun for Light, moon for Dark, a half-filled disc for System. 16-unit grid, in currentColor. */
export function ThemeIcon({ theme }: { theme: FrameTheme }) {
  const common = {
    viewBox: "0 0 16 16",
    width: 12,
    height: 12,
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.5,
    strokeLinecap: "round" as const,
    "aria-hidden": true,
  };
  if (theme === "dark") {
    return (
      <svg {...common} strokeLinejoin="round">
        <path d="M13 9.6A5.5 5.5 0 0 1 6.4 3a5.5 5.5 0 1 0 6.6 6.6Z" />
      </svg>
    );
  }
  if (theme === "system") {
    return (
      <svg {...common}>
        <circle cx="8" cy="8" r="5.5" />
        <path d="M8 2.5a5.5 5.5 0 0 1 0 11Z" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <circle cx="8" cy="8" r="2.8" />
      <path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1" />
    </svg>
  );
}

export function ThemeChip({ frame }: { frame: Frame }) {
  const tone = useChipTone();
  const facts = useFrameFacts(frame.id);
  const viewports = useAppViewports();
  const { chip, at, toggle, close } = useChipMenu();
  // A draft (FR-9) renders through inspa's harness, not the app, so it has no app theme to force.
  if (!hasThemeChip(viewports) || frame.draft) return null;
  const theme = facts?.theme ?? "system";
  const label = themeLabel(theme);
  return (
    <>
      <button
        ref={chip}
        type="button"
        className="v-chip ed-chipbtn"
        aria-label={`Theme: ${label}`}
        aria-haspopup="menu"
        aria-expanded={at ? true : undefined}
        data-open={at ? "" : undefined}
        data-theme-value={theme}
        data-testid="editor-frame-theme"
        data-tone={tone}
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onClick={toggle}
      >
        <ThemeIcon theme={theme} />
        {label}
        <Chevron />
      </button>
      {at && (
        <ChipMenu label={`${frame.name} theme`} at={at} opener={chip.current} onClose={close} testId="editor-frame-theme-menu">
          <ThemeRows frame={frame} close={close} />
        </ChipMenu>
      )}
    </>
  );
}

/** The theme menu's rows; the theme chip's menu and the frame menu's Theme (when the header has no room for the chip, #1412). */
export function ThemeRows({ frame, close }: { frame: Frame; close: (refocus: boolean) => void }) {
  const facts = useFrameFacts(frame.id);
  const commands = useFrameCommands();
  const simple = useView((s) => s.depth === "draft");
  const theme = facts?.theme ?? "system";
  return (
    <>
      {THEMES.map((t) => (
        <ChipRow
          key={t.id}
          id={t.id}
          on={t.id === theme}
          label={t.label}
          icon={<ThemeIcon theme={t.id} />}
          pick={() => {
            close(true);
            commands.setTheme?.(frame.id, t.id);
          }}
        />
      ))}
      {commands.spreadThemes && !frame.stateOf && (
        <>
          <div className="v-sep" role="separator" />
          <ChipAction
            id="spread-themes"
            label={simple ? "Show light and dark" : "Spread themes"}
            run={() => {
              close(true);
              commands.spreadThemes?.(frame.id);
            }}
          />
        </>
      )}
    </>
  );
}

export const THEME_CHIP: FrameChip = { id: "theme", order: 30, kind: "other", collapses: true, Chip: ThemeChip };

registerFrameChip(THEME_CHIP);
