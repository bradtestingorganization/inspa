/**
 * Clerk without an account: what its two services answer about the one made-up person. The backend one is asked by the
 * app's server (`api.clerk.com`), the frontend one by Clerk's own script in the page, which draws its forms and menus
 * from it.
 */
import { SAMPLE_PERSON, SAMPLE_TEAM } from "./person.js";

type Obj = Record<string, unknown>;
export const CLERK_USER = "user_sample";
export const CLERK_ORG = "org_sample";
export const CLERK_SESSION = "sess_sample";
const [FIRST, LAST] = SAMPLE_PERSON.name.split(" ") as [string, string];
const DAY = 86_400_000;

const user = (now: number): Obj => ({
  object: "user",
  id: CLERK_USER,
  username: null,
  first_name: FIRST,
  last_name: LAST,
  locale: null,
  image_url: "",
  has_image: false,
  primary_email_address_id: "idn_sample",
  primary_phone_number_id: null,
  primary_web3_wallet_id: null,
  password_enabled: true,
  two_factor_enabled: false,
  totp_enabled: false,
  backup_code_enabled: false,
  email_addresses: [
    {
      object: "email_address",
      id: "idn_sample",
      email_address: SAMPLE_PERSON.email,
      reserved: false,
      verification: { status: "verified", strategy: "email_code", attempts: null, expire_at: null },
      linked_to: [],
      created_at: now - 90 * DAY,
      updated_at: now - DAY,
    },
  ],
  phone_numbers: [],
  web3_wallets: [],
  passkeys: [],
  external_accounts: [],
  enterprise_accounts: [],
  saml_accounts: [],
  organization_memberships: [],
  public_metadata: {},
  private_metadata: {},
  unsafe_metadata: {},
  external_id: null,
  last_sign_in_at: now - DAY,
  last_active_at: now,
  banned: false,
  locked: false,
  create_organization_enabled: true,
  delete_self_enabled: true,
  legal_accepted_at: null,
  created_at: now - 90 * DAY,
  updated_at: now - DAY,
});
const org = (now: number): Obj => ({
  object: "organization",
  id: CLERK_ORG,
  name: SAMPLE_TEAM.name,
  slug: SAMPLE_TEAM.slug,
  image_url: "",
  has_image: false,
  members_count: 1,
  pending_invitations_count: 0,
  max_allowed_memberships: 25,
  admin_delete_enabled: true,
  public_metadata: {},
  private_metadata: {},
  created_at: now - 90 * DAY,
  updated_at: now - DAY,
});
const membership = (now: number): Obj => ({
  object: "organization_membership",
  id: "orgmem_sample",
  role: "org:admin",
  role_name: "Admin",
  permissions: [
    "org:sys_profile:manage",
    "org:sys_profile:delete",
    "org:sys_memberships:read",
    "org:sys_memberships:manage",
    "org:sys_domains:read",
    "org:sys_domains:manage",
    "org:sys_billing:read",
    "org:sys_billing:manage",
  ],
  public_metadata: {},
  private_metadata: {},
  organization: org(now),
  public_user_data: { user_id: CLERK_USER, first_name: FIRST, last_name: LAST, image_url: "", has_image: false, identifier: SAMPLE_PERSON.email },
  created_at: now - 90 * DAY,
  updated_at: now - DAY,
});
const session = (now: number): Obj => ({
  object: "session",
  id: CLERK_SESSION,
  status: "active",
  expire_at: now + 7 * DAY,
  abandon_at: now + 30 * DAY,
  last_active_at: now,
  last_active_organization_id: CLERK_ORG,
  actor: null,
  factor_verification_age: [0, -1],
  user_id: CLERK_USER,
  client_id: "client_sample",
  tasks: null,
  created_at: now - DAY,
  updated_at: now,
});

/** `api.clerk.com`, asked by the app's server. */
export function clerkBackend(path: string, now: number): { status: number; body: unknown } {
  const [kind, id, more] = path.replace(/^\/v\d+\//, "").split("/");
  const list = (data: unknown[]) => ({ status: 200, body: { data, total_count: data.length } });
  if (kind === "users") {
    if (more === "organization_memberships") return list([membership(now)]);
    if (more) return list([]);
    if (id === "count") return { status: 200, body: { object: "total_count", total_count: 1 } };
    return { status: 200, body: id ? user(now) : [user(now)] };
  }
  if (kind === "organizations")
    return more === "memberships" ? list([membership(now)]) : more ? list([]) : id ? { status: 200, body: org(now) } : list([org(now)]);
  if (kind === "sessions") return { status: 200, body: id ? session(now) : [session(now)] };
  if (kind === "clients")
    return {
      status: 200,
      body: {
        object: "client",
        id: "client_sample",
        session_ids: [CLERK_SESSION],
        sessions: [session(now)],
        sign_in_id: null,
        sign_up_id: null,
        last_active_session_id: CLERK_SESSION,
        created_at: now,
        updated_at: now,
      },
    };
  return list([]);
}

const attribute = (used: boolean, required = false): Obj => ({
  enabled: used,
  required,
  used_for_first_factor: used,
  first_factors: used ? ["email_code"] : [],
  used_for_second_factor: false,
  second_factors: [],
  verifications: used ? ["email_code"] : [],
  verify_at_sign_up: used,
  immutable: false,
});
const social = (name: string): [string, Obj] => [
  `oauth_${name}`,
  {
    enabled: true,
    required: false,
    authenticatable: true,
    block_email_subaddresses: false,
    strategy: `oauth_${name}`,
    not_selectable: false,
    deprecated: false,
    name: name === "github" ? "GitHub" : "Google",
    logo_url: `https://img.clerk.com/static/${name}.png`,
  },
];

const environment = (now: number): Obj => ({
  object: "environment",
  id: "env_sample",
  auth_config: { object: "auth_config", id: "aconf_sample", single_session_mode: true, claimed_at: now, reverification: true, preferred_channels: null },
  maintenance_mode: false,
  client_debug_mode: false,
  display_config: {
    object: "display_config",
    id: "display_sample",
    instance_environment_type: "development",
    application_name: "Sample app",
    theme: {
      buttons: { font_color: "#ffffff", font_family: "inherit", font_weight: "600" }, // allow-raw-hex: an answer of Clerk's, not a style
      general: {
        color: "#2F3037", // allow-raw-hex: an answer of Clerk's, not a style
        padding: "1em",
        box_shadow: "0 2px 8px rgba(0, 0, 0, 0.2)", // allow-raw-hex: an answer of Clerk's, not a style
        font_color: "#151515", // allow-raw-hex: an answer of Clerk's, not a style
        font_family: "inherit",
        border_radius: "0.5em",
        background_color: "#ffffff", // allow-raw-hex: an answer of Clerk's, not a style
        label_font_weight: "600",
      },
      accounts: { background_color: "#ffffff" }, // allow-raw-hex: an answer of Clerk's, not a style
    },
    preferred_sign_in_strategy: "password",
    logo_image_url: "",
    favicon_image_url: "",
    home_url: "/",
    sign_in_url: "/sign-in",
    sign_up_url: "/sign-up",
    user_profile_url: "/user",
    after_sign_in_url: "/",
    after_sign_up_url: "/",
    after_sign_out_one_url: "/",
    after_sign_out_all_url: "/",
    after_switch_session_url: "/",
    after_join_waitlist_url: "/",
    after_leave_organization_url: "/",
    after_create_organization_url: "/",
    organization_profile_url: "/organization",
    create_organization_url: "/create-organization",
    waitlist_url: "/waitlist",
    support_email: "",
    branded: true,
    clerk_js_version: "6",
    show_devmode_warning: false,
    captcha_public_key: null,
    captcha_widget_type: null,
    captcha_provider: "turnstile",
    captcha_oauth_bypass: [],
    google_one_tap_client_id: null,
    help_url: null,
    privacy_policy_url: null,
    terms_url: null,
    logo_link_url: null,
  },
  user_settings: {
    attributes: {
      email_address: attribute(true, true),
      phone_number: attribute(false),
      username: attribute(false),
      web3_wallet: attribute(false),
      first_name: attribute(false),
      last_name: attribute(false),
      password: { ...attribute(false), enabled: true, required: true },
      authenticator_app: attribute(false),
      ticket: { ...attribute(false), enabled: true },
      backup_code: attribute(false),
      passkey: attribute(false),
    },
    sign_in: { second_factor: { required: false } },
    sign_up: {
      captcha_enabled: false,
      captcha_widget_type: null,
      custom_action_required: false,
      progressive: true,
      mode: "public",
      legal_consent_enabled: false,
    },
    restrictions: { allowlist: { enabled: false }, blocklist: { enabled: false } },
    username_settings: { min_length: 4, max_length: 64 },
    actions: { delete_self: true, create_organization: true, create_organizations_limit: null },
    attack_protection: {
      user_lockout: { enabled: true, max_attempts: 100, duration_in_minutes: 60 },
      email_link: { require_same_client: false },
      enumeration_protection: { enabled: false },
    },
    passkey_settings: { allow_autofill: false, show_sign_in_button: false },
    social: Object.fromEntries([social("google"), social("github")]),
    password_settings: {
      disable_hibp: false,
      min_length: 8,
      max_length: 72,
      require_special_char: false,
      require_numbers: false,
      require_uppercase: false,
      require_lowercase: false,
      show_zxcvbn: false,
      min_zxcvbn_strength: 0,
      enforce_hibp_on_sign_in: false,
      allowed_special_characters: "",
    },
    enterprise_sso: { enabled: false },
    saml: { enabled: false },
  },
  organization_settings: {
    enabled: true,
    max_allowed_memberships: 25,
    force_organization_selection: false,
    actions: { admin_delete: true },
    domains: { enabled: false, enrollment_modes: [], default_role: "org:member" },
    slug: { disabled: false },
    creator_role: "org:admin",
  },
  commerce_settings: {
    billing: {
      enabled: true,
      stripe_publishable_key: null,
      has_paid_user_plans: true,
      has_paid_org_plans: true,
      free_trial_requires_payment_method: false,
      organization: { enabled: true, has_paid_plans: true },
      user: { enabled: true, has_paid_plans: true },
    },
  },
  api_keys_settings: { enabled: false, user_api_keys_enabled: false, orgs_api_keys_enabled: false },
});

const fee = (cents: number): Obj => ({ amount: cents, amount_formatted: (cents / 100).toFixed(2), currency: "USD", currency_symbol: "$" });
const plan = (id: string, name: string, cents: number, description: string, payer: string): Obj => ({
  object: "commerce_plan",
  id: `cplan_${id}`,
  name,
  slug: id,
  description,
  fee: fee(cents),
  annual_monthly_fee: fee(Math.round(cents * 0.8)),
  annual_fee: fee(Math.round(cents * 0.8) * 12),
  amount: cents,
  currency: "USD",
  currency_symbol: "$",
  is_default: cents === 0,
  is_recurring: true,
  has_base_fee: cents > 0,
  for_payer_type: payer,
  publicly_visible: true,
  avatar_url: "",
  free_trial_days: null,
  free_trial_enabled: false,
  features: [],
});

/** Clerk's frontend service, asked by its script in the page. `token` is the session's, or null for a page with nobody signed in. */
export function clerkFrontend(method: string, path: string, token: string | null, now: number, payer = "user"): { status: number; body: unknown } {
  const ok = (body: unknown) => ({ status: 200, body });
  const one = {
    ...session(now),
    user: { ...user(now), organization_memberships: [membership(now)] },
    public_user_data: membership(now).public_user_data,
    last_active_token: { object: "token", jwt: token },
  };
  const client = {
    object: "client",
    id: "client_sample",
    sessions: token ? [one] : [],
    sign_in: null,
    sign_up: null,
    last_active_session_id: token ? CLERK_SESSION : null,
    cookie_expires_at: null,
    captcha_bypass: false,
    last_authentication_strategy: null,
    created_at: now - DAY,
    updated_at: now,
  };
  const p = path.replace(/^\/v\d+/, "");
  if (p === "/environment") return ok(environment(now));
  if (p === "/dev_browser") return ok({ id: "dvb_sample", token: "dvb_sample" });
  if (/\/tokens(?:\/|$)/.test(p)) return ok({ object: "token", jwt: token });
  const wrapped = (response: unknown) => ok({ response, client });
  if (/^\/client\/sessions\//.test(p)) return wrapped(one);
  if (/^\/client\/sign_(?:ins|ups)/.test(p))
    return {
      status: 422,
      body: {
        errors: [{ code: "sample", message: "Sign-in isn't connected here", long_message: "This is a stand-in: Inspa shows this app without its Clerk keys." }],
      },
    };
  if (/^\/client\/?$/.test(p)) return ok({ response: client, client: null });
  if (/organization_memberships/.test(p) || /\/memberships$/.test(p)) return wrapped({ data: [membership(now)], total_count: 1 });
  if (/^\/organizations\/[^/]+$/.test(p)) return wrapped(org(now));
  if (/\/(?:commerce|billing)\/plans$/.test(p))
    return ok({
      data: [plan("free", "Free", 0, "For trying it out.", payer), plan("pro", "Pro", 1200, "For a growing team that needs more.", payer)],
      total_count: 2,
    });
  if (p === "/me") return wrapped(one.user);
  return wrapped(method === "GET" ? { data: [], total_count: 0 } : {});
}
