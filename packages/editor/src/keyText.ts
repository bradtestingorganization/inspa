const MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** Key names as this computer's keyboard has them: `⌘⇧Z` is Ctrl+Shift+Z off the Mac. Text without keys is unchanged. */
export function keyText(text: string, mac = MAC): string {
  return mac
    ? text
    : text
        .replace(/[⌘⌃] ?/g, "Ctrl+")
        .replace(/⌥ ?/g, "Alt+")
        .replace(/⇧ ?/g, "Shift+");
}
