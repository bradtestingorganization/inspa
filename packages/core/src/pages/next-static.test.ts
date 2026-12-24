import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { actionsStandIn, dropRoutes, failedRoutes, makeStatic, paramsIn } from "./next-static.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "inspa-next-static-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const put = (files: Record<string, string>) => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), text);
  }
};
const has = (name: string) => existsSync(path.join(dir, name));
const text = (name: string) => readFileSync(path.join(dir, name), "utf8");

it("knows a page's parameters from a shared route", () => {
  expect(paramsIn(["invoices", "[id]"], "/invoices/a%20b?x=1")).toEqual({ id: "a b" });
  expect(paramsIn(["invoices", "[id]"], "/invoices")).toBeNull();
  expect(paramsIn(["invoices", "[id]"], "/invoices/1/edit")).toBeNull();
  expect(paramsIn(["docs", "[...slug]"], "/docs/a/b")).toEqual({ slug: ["a", "b"] });
  expect(paramsIn(["docs", "[...slug]"], "/docs")).toBeNull();
  expect(paramsIn(["docs", "[[...slug]]"], "/docs")).toEqual({ slug: [] });
  expect(paramsIn([], "/")).toEqual({});
});

it("takes out what only a server can answer, and leaves the pages", () => {
  put({
    "src/app/page.tsx": "export default () => null",
    "src/app/icon.png": "x",
    "src/app/sitemap.ts": "export default () => []",
    "src/app/api/og/route.tsx": "export const GET = () => new Response()",
    "src/app/feed/route.ts": 'export const dynamic = "force-static";',
    "src/app/@modal/(.)photo/page.tsx": "export default () => null",
    "src/proxy.ts": "export function proxy() {}",
    "pages/api/x.ts": "export default () => {}",
    "pages/old.tsx": "export async function getServerSideProps() {}",
    "lib/route.ts": "export const x = 1",
  });
  makeStatic(dir, ["/"]);
  for (const gone of ["src/app/sitemap.ts", "src/app/api/og/route.tsx", "src/app/@modal/(.)photo", "src/proxy.ts", "pages/api", "pages/old.tsx"])
    expect(has(gone), gone).toBe(false);
  for (const kept of ["src/app/page.tsx", "src/app/icon.png", "src/app/feed/route.ts", "lib/route.ts"]) expect(has(kept), kept).toBe(true);
});

it("makes a page with a parameter for the shared routes, and drops it when there are none", () => {
  put({
    "app/(shop)/invoices/[id]/page.tsx": '"use client";\nexport default function Page() {}',
    "app/posts/[slug]/page.tsx": "export async function generateMetadata() {}\nexport default function Page() {}",
    "app/own/[id]/page.tsx": "export const generateStaticParams = () => [{ id: '1' }];\nexport default function Page() {}",
    "app/none/[id]/page.tsx": "export default function Page() {}",
  });
  makeStatic(dir, ["/invoices/42", "/invoices/43", "/posts/hi"]);
  expect(text("app/(shop)/invoices/[id]/page.js")).toBe(
    'export { default } from "./inspa-page";\nexport function generateStaticParams() {\n  return [{"id":"42"},{"id":"43"}];\n}\n',
  );
  expect(has("app/(shop)/invoices/[id]/inspa-page.tsx")).toBe(true);
  expect(text("app/posts/[slug]/page.js")).toContain("export { default, generateMetadata }");
  expect(has("app/own/[id]/page.tsx")).toBe(true);
  expect(has("app/none/[id]/page.tsx")).toBe(false);
});

it("stands in for server actions under the same names", () => {
  const made = actionsStandIn(
    '"use server";\nimport { db } from "./db";\nexport async function save(x: string) { await db(x); }\nexport const remove = async () => {};\nexport default save;\n',
  );
  expect(made).toContain("export async function save() {");
  expect(made).toContain("export async function remove() {");
  expect(made).toContain("export default async function");
  expect(made).not.toContain("db");
  put({
    "app/actions.ts": '"use server";\nexport async function save() { secret(); }',
    "app/form.tsx": 'const s = "use server";\nexport const Form = () => s;',
  });
  put({ "app/now.tsx": 'import { connection } from "next/server";\nexport default async () => { await connection(); };' });
  makeStatic(dir, []);
  expect(text("app/now.tsx")).toContain("await undefined;");
  expect(text("app/actions.ts")).not.toContain("secret");
  expect(text("app/form.tsx")).toContain("Form");
});

it("reads which pages a build couldn't make, and takes those out", () => {
  const log = `Error occurred prerendering page "/account". Read more: https://nextjs.org
Error: Route /team/[id] couldn't be rendered statically because it used \`cookies\`
Export encountered errors on 2 paths:
\t/(shop)/cart/page: /cart
Error: Failed to collect page data for /api/og`;
  expect(failedRoutes(log)).toEqual(["/account", "/api/og", "/team/[id]", "/(shop)/cart"]);
  put({ "app/account/page.tsx": "", "app/team/[id]/page.tsx": "", "app/page.tsx": "" });
  expect(dropRoutes(dir, failedRoutes(log))).toBe(2);
  expect([has("app/account/page.tsx"), has("app/page.tsx")]).toEqual([false, true]);
  expect(dropRoutes(dir, ["/nothing"])).toBe(0);
});
