/** The name the + beside Folders gives a new folder before it goes into rename (C02): "New folder", then "New folder 2". */
export function nextFolderName(names: readonly string[], base = "New folder"): string {
  const taken = new Set(names.map((n) => n.trim().toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let i = 2; ; i++) {
    const name = `${base} ${i}`;
    if (!taken.has(name.toLowerCase())) return name;
  }
}
