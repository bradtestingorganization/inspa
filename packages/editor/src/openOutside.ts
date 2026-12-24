/** The desktop app hands an address to the browser when its window is sent there; a browser opens a tab. False: it was blocked. */
export function openOutside(url: string): boolean {
  if ("__TAURI__" in window) {
    window.location.assign(url);
    return true;
  }
  const tab = window.open(url, "_blank");
  if (tab) tab.opener = null;
  return tab !== null;
}
