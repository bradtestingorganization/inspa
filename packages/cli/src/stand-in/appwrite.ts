/** Appwrite's stand-in, as the rest of Inspa sees it: which settings are about it, and what they are given. See `appwrite-server.ts`. */
import { collectionOf, collectionWord, type MongoField, type MongoModel } from "./mongo-models.js";

export const APPWRITE_FILE = "appwrite.json";
/** Where its stand-in answers; anything under `/__inspa/` is left alone by sample data. */
export const APPWRITE_PATH = "/__inspa/v1";
/** The people who can sign in, apart from the app's own collections. */
export const APPWRITE_PEOPLE = "app_users";
export const APPWRITE_SESSION = "sample";

/** What a setting of Appwrite's is for, or null. `about`: the code beside it uses Appwrite. */
export function appwriteSetting(name: string, about: boolean): "endpoint" | "project" | "collection" | "id" | "key" | null {
  if (!about && !/APPWRITE/.test(name)) return null;
  if (/COLLECTION|TABLE/.test(name)) return "collection";
  if (/ENDPOINT|URL|URI|HOST/.test(name)) return /APPWRITE|ENDPOINT/.test(name) && !/SITE|BASE_URL|APP_URL/.test(name) ? "endpoint" : null;
  if (/PROJECT(?:_ID)?$/.test(name)) return "project";
  if (/DATABASE|(?:^|_)DB(?:_|$)|BUCKET|STORAGE/.test(name)) return "id";
  return /(?:^|_)(?:API_)?(?:KEY|SECRET)$/.test(name) && /APPWRITE|^(?:NEXT_)?API_(?:KEY|SECRET)$/.test(name) ? "key" : null;
}

export const appwriteValue = (name: string, kind: ReturnType<typeof appwriteSetting>, address: string): string =>
  kind === "endpoint"
    ? address
    : kind === "collection"
      ? collectionWord(name) || "items"
      : kind === "project"
        ? "stand-in"
        : kind === "key"
          ? "stand-in-key"
          : "app";

/** The app's collections as Appwrite keeps them: ids and times of their own, and links where another thing is meant. */
export function appwriteModels(described: readonly MongoModel[], prefs: readonly MongoField[]): MongoModel[] {
  const field = (name: string, kind = "text"): MongoField => ({ name, kind, required: true, hasDefault: false, unique: false });
  const own = [field("$id"), field("$createdAt", "time")];
  const people: MongoModel = { model: "AppwriteUser", collection: APPWRITE_PEOPLE, fields: [...own, field("name"), field("email"), field("phone"), ...prefs] };
  const linked = (m: MongoModel, f: MongoField): MongoField => {
    const whole = f.of && described.find((x) => x !== m && x.model === f.of);
    if (whole) return { ...f, kind: "text", to: whole.collection, whole: true };
    if (f.kind !== "text" || !/id$|by$|^(?:author|owner|creator)$/i.test(f.name)) return f;
    const word = f.name.replace(/_?ids?$/i, "").toLowerCase();
    const other =
      described.find((x) => x !== m && (x.collection === collectionOf(word) || x.model.toLowerCase() === word)) ??
      described.find((x) => x !== m && x.collection.length > 4 && collectionOf(word).endsWith(x.collection));
    if (
      /^(?:user|account|author|owner|creator|created_?by|sender|receiver|customer|seller|voted_?by\w*|appwrite_?user)$/.test(word) ||
      /^(?:author|owner|creator|created_?by)$/i.test(f.name)
    )
      return { ...f, to: APPWRITE_PEOPLE };
    return other ? { ...f, to: other.collection } : f;
  };
  return [
    people,
    ...described.map((m) => ({ ...m, fields: [...own, ...m.fields.filter((f) => !f.name.startsWith("$") && f.name !== "_id").map((f) => linked(m, f))] })),
  ];
}
