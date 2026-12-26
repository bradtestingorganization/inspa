/** The desktop app hands an address to the browser when its window is sent there; a browser opens a tab. False: it was blocked. */
export function openOutside(url: string): boolean {
  // In a tab of Inspa the address would open in the tab itself; a new window is what the desktop app hands on from there.
  if ("__TAURI__" in window && window.parent === window) {
    window.location.assign(url);
    return true;
  }
  const tab = window.open(url, "_blank");
  if (tab) tab.opener = null;
  return tab !== null;
}
