/**
 * Theme control (#249 with #218; master doc > DS-Dark > Rules > 'System by default'): System, Light or Dark for
 * inspa's own UI, in Settings > Appearance. The store is the kit's `kit/appearance.ts` (per viewer, localStorage,
 * `<html data-theme>`); this is only its React face, kept out of Settings.tsx so the new editor shell (E00) can mount
 * the same control. System is the default and follows the OS live (tokens.css), with no reload. Boot applies the
 * stored theme before the first frame (public/appearance-boot.js, then applyStoredAppearance() in main.tsx), so a
 * pinned theme never flashes the other one. The user's app in a frame is never recoloured.
 */
import { useCallback, useState } from "react";
import { getTheme, setTheme, ToggleGroup, type Theme, type ToggleOption } from "../kit/index.js";

const OPTIONS: ReadonlyArray<ToggleOption<Theme>> = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

/** The viewer's theme and a setter that shows it at once and remembers it. */
export function useTheme(): [Theme, (theme: Theme) => void] {
  const [theme, setState] = useState<Theme>(getTheme);
  const choose = useCallback((next: Theme) => {
    setTheme(next);
    setState(getTheme());
  }, []);
  return [theme, choose];
}

/** The System / Light / Dark segmented control. */
export function ThemeControl({ className }: { className?: string }) {
  const [theme, choose] = useTheme();
  return (
    <ToggleGroup<Theme>
      aria-label="Theme"
      value={theme}
      onValueChange={choose}
      options={OPTIONS}
      {...(className ? { className } : {})}
    />
  );
}
