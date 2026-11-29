// Fake credentials for tests, put together at run time (#1578).
//
// A literal shaped like a real credential (a provider prefix followed by key material, a password inside a URL,
// a private-key header) fails the repository's secret scanner even when it is fake, and a scanner that is red
// for fakes hides the day a real secret is committed. So tests never write one down: they ask for it here, and
// the value only exists while the test runs. The code under test still sees the real shape.
//
// Every package that needs these keeps its own copy of this file (`test-secrets.ts`); the copies are identical,
// and `scripts/credential-literals.test.mjs` fails when one drifts or when a literal slips into a test.

const SHAPES = {
  "stripe-live": ["sk", "live"],
  "stripe-test": ["sk", "test"],
  "stripe-restricted-live": ["rk", "live"],
  "stripe-restricted-test": ["rk", "test"],
  "stripe-webhook": ["whsec"],
  "github-pat": ["ghp"],
  "github-oauth": ["gho"],
  "github-app": ["ghs"],
} as const;

export type FakeSecretKind = keyof typeof SHAPES;

/** A value with the provider's real prefix and a fixed tail: `fakeSecret("stripe-live")` starts like a live
 * Stripe secret key and ends in `do_not_show`. Pass a tail to tell two values apart. */
export function fakeSecret(kind: FakeSecretKind, tail = "do_not_show"): string {
  return [...SHAPES[kind], tail].join("_");
}

/** A URL that carries a user and a password: `fakeCredentialUrl("https", "dana", "pw", "github.com/acme/shop.git")`. */
export function fakeCredentialUrl(scheme: string, user: string, password: string, rest: string): string {
  return [scheme, "://", user, ":", password, "@", rest].join("");
}

/** A Slack incoming-webhook URL whose last path part is `secret`. */
export function fakeSlackWebhookUrl(secret = "secretXYZabcd"): string {
  return ["https://hooks.slack.com", "services", "T000", "B000", secret].join("/");
}

/** The first line of a PEM private key, e.g. for "RSA PRIVATE KEY" (the default). */
export function fakePemHeader(label = "RSA PRIVATE KEY", edge: "BEGIN" | "END" = "BEGIN"): string {
  const dashes = "-".repeat(5);
  return [dashes, edge, " ", label, dashes].join("");
}

/** A PEM private key block around `body`. `newline` is what joins its three lines. */
export function fakePrivateKey(body = "MIIEfake", newline = "\n", label = "RSA PRIVATE KEY"): string {
  return [fakePemHeader(label), body, fakePemHeader(label, "END")].join(newline);
}
