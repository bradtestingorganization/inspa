"use server";

// A Server Action: the form in app/(desk)/page.tsx posts to it. It only reads the form, so the
// page stays the same on every load.
export async function requestRestock(formData: FormData): Promise<void> {
  const sku = String(formData.get("sku") ?? "").trim();
  if (!sku) return;
  console.log(`[compat-app-rsc] restock requested for ${sku}`);
}
