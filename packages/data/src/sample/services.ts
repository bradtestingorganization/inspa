/**
 * Answers for services many apps use as they are: their own libraries read these answers, so the app's code says nothing
 * about their shape. Only what a page shows is here (a plan's price, who is signed in).
 */
import { clerkBackend } from "./clerk.js";
import { plaid } from "./plaid.js";
import { SAMPLE_PERSON, sampleToken } from "./person.js";

type Obj = Record<string, unknown>;

const PLANS = [
  { id: "starter", name: "Base", amount: 800, text: "For a small team getting started." },
  { id: "plus", name: "Plus", amount: 1200, text: "For a growing team that needs more." },
  { id: "business", name: "Business", amount: 4900, text: "For a company with many teams." },
];

function stripe(method: string, path: string, query: URLSearchParams, now: number): unknown {
  const created = Math.floor(now / 1000);
  const base = (object: string, id: string): Obj => ({ id, object, created, livemode: false, metadata: {} });
  const product = (p: (typeof PLANS)[number], i: number): Obj => ({
    ...base("product", `prod_${p.id}`),
    active: true,
    name: p.name,
    description: p.text,
    images: [],
    features: [],
    marketing_features: [],
    default_price: `price_${p.id}`,
    metadata: { index: String(i) },
  });
  const price = (p: (typeof PLANS)[number], id = `price_${p.id}`): Obj => ({
    ...base("price", id),
    active: true,
    currency: "usd",
    unit_amount: p.amount,
    unit_amount_decimal: String(p.amount),
    type: "recurring",
    recurring: { interval: "month", interval_count: 1, trial_period_days: 7, usage_type: "licensed" },
    nickname: p.name,
    product: query
      .getAll("expand[]")
      .concat(query.getAll("expand[0]"))
      .some((e) => e.endsWith("product"))
      ? product(p, 0)
      : `prod_${p.id}`,
  });
  const list = (data: unknown[]) => ({ object: "list", data, has_more: false, url: path });
  const [, kind = "", id] = path.replace(/^\/v1/, "").split("/");
  const plan = (text = "") => PLANS.find((p) => text.endsWith(p.id)) ?? PLANS[0]!;
  if (kind === "products") return id ? product(plan(id), 0) : list(PLANS.map(product));
  if (kind === "prices") return id ? price(plan(id), id) : list(PLANS.map((p) => price(p)));
  if (method === "GET" && !id) return list([]);
  const object = kind.replace(/s$/, "").replace(/ie$/, "y");
  const one = { ...base(object, id ?? `${object}_sample`), url: "#", status: "active", email: "maya.chen@example.com" };
  if (kind !== "subscriptions") return one;
  const end = created + 14 * 86_400;
  return {
    ...one,
    customer: "cus_sample",
    cancel_at_period_end: false,
    current_period_end: end,
    current_period_start: created,
    items: list([{ ...base("subscription_item", "si_sample"), current_period_end: end, price: price(PLANS[1]!) }]),
  };
}

/** A Supabase session, as its library keeps it. */
export function supabaseSession(now: number): Obj {
  return {
    access_token: sampleToken(now),
    token_type: "bearer",
    expires_in: 30 * 86_400,
    expires_at: Math.floor(now / 1000) + 30 * 86_400,
    refresh_token: "sample",
    user: supabaseUser(now),
  };
}
function supabaseUser(now: number): Obj {
  const at = new Date(now).toISOString();
  return {
    id: SAMPLE_PERSON.id,
    aud: "authenticated",
    role: "authenticated",
    email: SAMPLE_PERSON.email,
    email_confirmed_at: at,
    phone: "",
    app_metadata: { provider: "email", providers: ["email"] },
    user_metadata: { name: SAMPLE_PERSON.name, full_name: SAMPLE_PERSON.name },
    identities: [],
    created_at: at,
    updated_at: at,
  };
}
function supabaseAuth(path: string, now: number): unknown {
  if (/\/user$/.test(path)) return supabaseUser(now);
  if (/\/settings$/.test(path)) return { external: { email: true }, disable_signup: false };
  return supabaseSession(now);
}

/** The answer of a service known by its address, or undefined for any other. */
export function serviceAnswer(method: string, url: URL, now: number, said = ""): { status: number; body: unknown } | undefined {
  if (url.hostname === "api.stripe.com") return { status: 200, body: stripe(method, url.pathname, url.searchParams, now) };
  if (/^(?:sandbox|development|production)\.plaid\.com$/.test(url.hostname)) return { status: 200, body: plaid(url.pathname, said, now) };
  if (/^api\.clerk\.(?:com|dev)$/.test(url.hostname)) return clerkBackend(url.pathname, now);
  if (/\/auth\/v1\//.test(url.pathname)) return { status: 200, body: supabaseAuth(url.pathname, now) };
  return undefined;
}
