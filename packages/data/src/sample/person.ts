/** The person every stand-in says is signed in, and where they work. */
export const SAMPLE_PERSON = { id: "5f2c1f0a-3b7d-4c55-9a51-0c1d8f1f7a10", name: "Maya Chen", email: "maya.chen@example.com" };
export const SAMPLE_TEAM = { name: "Northwind", slug: "northwind" };

/** A token of the usual form (a JWT) for that person: good to be read and passed on, signed by nobody. */
export function sampleToken(now: number, claims: Record<string, unknown> = {}): string {
  const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const s = Math.floor(now / 1000);
  const { id, name, email } = SAMPLE_PERSON;
  return [
    part({ alg: "HS256", typ: "JWT" }),
    part({ sub: id, id, name, email, aud: "authenticated", role: "authenticated", iat: s - 60, exp: s + 30 * 86_400, ...claims }),
    Buffer.from("sample").toString("base64url"),
  ].join(".");
}
