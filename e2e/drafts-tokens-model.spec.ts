// Playwright project `drafts-tokens-model` (derived from this file, see e2e/projects.mjs): drafts read tokens from
// TK-1's one model (#1751; master doc › PM-Specs-DX DX-10, PM-Specs-TK). On each TK fixture (tokens-tailwind4,
// tokens-cssvars, tokens-json), under the fake agent:
//   1. A drawn screen whose take carries a near-token colour, a dark-mode colour near the token's dark value, the exact
//      value of an alias and near-token lengths is made real: `POST /api/explore-drafts/<id>/make-real` snaps each one
//      (the dark value onto the token's dark value, the alias's value onto the alias the repo uses, not its target),
//      and the hand-off's design check over that Make it real finds 0 off-token values.
//   2. A far value is listed with its file and line, and the check pass finds only that one.
import type { ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type APIRequestContext, test } from "@playwright/test";
import { checkBranch, defaultRunner, type Finding } from "@inspa/core";
import { designDir, git, killTree, makeDemoCopy, product, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = { schemaVersion: 2, screens: [], flows: [] };
const OFF_TOKEN = new Set<Finding["kind"]>(["color", "spacing", "font-size", "radius"]);
const hex = (s: string) => `#${s}`;
/** One step off --color-brand-500 (#3b5bdb), and off its dark value (#748ffc): ΔE < 2 in their own mode only. */
const NEAR_500 = hex("3c5cdb");
const NEAR_500_DARK = hex("758ffc");
/** --color-brand-600's dark value: what --color-accent resolves to in dark mode. */
const BRAND_600_DARK = hex("91a7ff");
/** Far (ΔE > 2) from every fixture token in every mode. */
const FAR = hex("e01e5a");
const MARKS = [
  { kind: "box", x: 0, y: 0, w: 640, h: 80 },
  { kind: "box", x: 0, y: 120, w: 640, h: 320 },
];

type OffToken = {
  snapped: Array<{ file: string; line: number; kind: string; value: string; token: string; distance: number }>;
  left: Array<{ file: string; line: number; kind: string; value: string }>;
};

for (const fixture of ["tokens-tailwind4", "tokens-cssvars", "tokens-json"]) {
  test.describe(fixture, () => {
    test.describe.configure({ mode: "serial" });
    let app = "";
    let inspa: ChildProcess | undefined;
    let baseUrl = "";

    test.beforeAll(async () => {
      test.setTimeout(120_000);
      app = makeDemoCopy(`.e2e-drafts-${fixture}-`, join(product, "e2e", "fixtures", fixture));
      seedWorkspace(app, WORKSPACE);
      const started = await startInspa(app);
      inspa = started.child;
      baseUrl = started.url;
    });

    test.afterAll(async () => {
      if (inspa) await killTree(inspa);
      if (app) await removeDir(app);
    });

    const api = (p: string) => new URL(p, baseUrl).toString();
    const headers = () => ({ origin: new URL(baseUrl).origin });

    async function post<T>(request: APIRequestContext, p: string, data: unknown): Promise<T> {
      const res = await request.post(api(p), { headers: headers(), data });
      expect(res.status(), `${p}: ${await res.text()}`).toBe(200);
      return (await res.json()) as T;
    }

    const sessionRefs = (): Map<string, string> =>
      new Map(
        git(app, "for-each-ref", "--format=%(refname) %(objectname)", "refs/inspa/sessions")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((l) => l.split(" ") as [string, string]),
      );

    /** The hand-off's design check over what one Make it real added: only off-token values. */
    async function handOffOffToken(before: Map<string, string>): Promise<Finding[]> {
      const moved = [...sessionRefs()].filter(([ref, tip]) => before.get(ref) !== tip).map(([ref]) => ref);
      expect(moved, "Make it real is one step on the design's history").toHaveLength(1);
      const ref = moved[0]!;
      const base = before.get(ref) ?? git(app, "rev-parse", "HEAD").trim();
      const check = await checkBranch({ root: app, branch: ref, baseRef: base, base, remote: "origin", run: defaultRunner });
      if ("error" in check) throw new Error(`the hand-off's design check failed: ${check.error}`);
      return check.findings.filter((f) => OFF_TOKEN.has(f.kind));
    }

    /** Draw a one-take draft, style its root element and give it a stylesheet with a dark block; returns its id. */
    async function drawWith(request: APIRequestContext, name: string, style: string, css: string): Promise<{ id: string; take: string }> {
      const made = await post<{ explore: Array<{ id: string }> }>(request, "/api/sketch-drafts", { marks: MARKS, takes: 1, name });
      const id = made.explore[0]!.id;
      const res = await request.get(api(`/api/explore-drafts/${encodeURIComponent(id)}`));
      const { files } = (await res.json()) as { files: Record<string, string> };
      const take = Object.keys(files).find((f) => /^[A-Z]\.tsx$/.test(f))!;
      expect(take, `a take in ${Object.keys(files).join(", ")}`).toBeTruthy();
      const code = files[take]!.replace(/<(main|div)\b([^>]*)>/, `<$1$2 style={{ ${style} }}>`);
      expect(code, "the take has a root element to style").not.toBe(files[take]);
      await post(request, `/api/explore-drafts/${encodeURIComponent(id)}/files`, { files: { [take]: code, "A.css": css } });
      return { id, take };
    }

    test(`${fixture}: a drawn screen made real snaps base, dark and alias values onto TK-1's tokens: 0 off-token values`, async ({ request }) => {
      test.setTimeout(120_000);
      const css = `.plans a {\n  color: ${NEAR_500};\n}\n.dark .plans {\n  color: ${NEAR_500_DARK};\n  border-color: ${BRAND_600_DARK};\n}\n`;
      const { id, take } = await drawWith(request, "plans", `color: "${NEAR_500}", padding: "23px", borderRadius: 13`, css);
      const before = sessionRefs();
      const r = await post<{ made: { offToken: OffToken } }>(request, `/api/explore-drafts/${encodeURIComponent(id)}/make-real`, {
        to: "draft",
        name: "plans",
      });
      const { snapped, left } = r.made.offToken;
      expect(left, "nothing left off-token").toEqual([]);
      const byValue = (file: string, value: string) => snapped.filter((s) => s.file === file && s.value === value).map((s) => s.token);
      expect(byValue(take, NEAR_500)).toEqual(["--color-brand-500"]);
      expect(byValue(take, "23px")).toEqual([fixture === "tokens-tailwind4" ? "--spacing-gutter" : "--space-gutter"]);
      expect(byValue(take, "13")).toEqual(["--radius-card"]);
      expect(byValue("A.css", NEAR_500)).toEqual(["--color-brand-500"]);
      // The dark block: matched against the tokens' dark values.
      expect(byValue("A.css", NEAR_500_DARK)).toEqual(["--color-brand-500"]);
      // --color-brand-600's dark value is --color-accent's too: the alias the repo uses, not its target.
      expect(byValue("A.css", BRAND_600_DARK)).toEqual(["--color-accent"]);
      const written = readFileSync(join(designDir(app), "inspa/drafts/plans/A.css"), "utf8");
      expect(written).toContain("color: var(--color-brand-500);\n  border-color: var(--color-accent);");
      const found = await handOffOffToken(before);
      expect(
        found.map((f) => `${f.file}:${f.line} ${f.kind} ${f.value}`),
        "0 off-token values in the check pass",
      ).toEqual([]);
    });

    test(`${fixture}: a value it could not snap is listed, file and line, and is the only one the check pass finds`, async ({ request }) => {
      test.setTimeout(120_000);
      const { id } = await drawWith(request, "terms", `color: "${NEAR_500}"`, `.dark .terms {\n  background: ${FAR};\n}\n`);
      const before = sessionRefs();
      const r = await post<{ made: { offToken: OffToken } }>(request, `/api/explore-drafts/${encodeURIComponent(id)}/make-real`, {
        to: "draft",
        name: "terms",
      });
      expect(r.made.offToken.left.map((f) => `${f.file}:${f.line} ${f.kind} ${f.value}`)).toEqual([`A.css:2 color ${FAR}`]);
      const found = await handOffOffToken(before);
      expect(found.map((f) => f.value)).toEqual([FAR]);
    });
  });
}
