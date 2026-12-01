/** What to ask before a folder is deleted: nothing for an empty one, else the confirm's words. Only the grouping goes. */
export function deleteFolderAsk(name: string, count: number): { title: string; body: string } | null {
  if (count <= 0) return null;
  return {
    title: "Delete folder?",
    body: `Its ${count} ${count === 1 ? "project moves" : "projects move"} back to Home. "${name}" is only a grouping: nothing on disk is deleted.`,
  };
}

/** The name the + beside Folders gives a new folder before it goes into rename (C02): "New folder", then "New folder 2". */
export function nextFolderName(names: readonly string[], base = "New folder"): string {
  const taken = new Set(names.map((n) => n.trim().toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let i = 2; ; i++) {
    const name = `${base} ${i}`;
    if (!taken.has(name.toLowerCase())) return name;
  }
}
