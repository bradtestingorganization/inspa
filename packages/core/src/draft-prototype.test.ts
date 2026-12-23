import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrototypeDocSchema } from "@inspa/protocol";
import { afterEach, beforeEach, expect, it } from "vitest";
import { addPrototype, planPrototype } from "./draft-prototype.js";

let root: string;
const write = (file: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
};
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-proto-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const doc = PrototypeDocSchema.parse({
  title: "Invite",
  steps: [
    { id: "tasks", name: "Tasks", route: "/tasks" },
    { id: "invite", name: "Write an invite", screen: "invite" },
  ],
  links: [{ from: "tasks", to: "invite", src: "src/tasks.tsx:5", text: "Invite", when: "click" }],
});

it("adds a screen inside the layout of the page it opens from, and makes the button a router link", async () => {
  write("package.json", JSON.stringify({ dependencies: { "@tanstack/react-router": "1" } }));
  write("vite.config.ts", `import { tanstackRouter } from "@tanstack/router-plugin/vite";\n`);
  write("src/routes/__root.tsx", `export const Route = {};\n`);
  const route = (id: string, body = "null") =>
    `import { createFileRoute } from "@tanstack/react-router";\nexport const Route = createFileRoute("${id}")({ component: () => ${body} });\n`;
  write("src/routes/index.tsx", route("/"));
  write("src/routes/_authenticated/route.tsx", route("/_authenticated"));
  write(
    "src/routes/_authenticated/tasks/index.tsx",
    `import { createFileRoute } from "@tanstack/react-router";\nimport { Tasks } from "../../../tasks";\nexport const Route = createFileRoute("/_authenticated/tasks/")({ component: Tasks });\n`,
  );
  write("src/button.tsx", `export const Button = ({ asChild, ...p }) => (asChild ? p.children : <button {...p} />);\n`);
  write(
    "src/tasks.tsx",
    `import { Button } from "./button";\nimport { open } from "./dialog";\nexport function Tasks() {\n  return (\n    <Button onClick={() => open()}>Invite</Button>\n  );\n}\n`,
  );
  write("inspa/drafts/invite/A.tsx", `export default function Screen() {\n  return <main>Invite</main>;\n}\n`);

  const made = await addPrototype(root, "invite", doc);
  expect(made.pages).toEqual([{ route: "/write-an-invite", name: "Write an invite" }]);
  expect(made.parts.filter((p) => p.problem)).toEqual([]);
  expect(read("src/routes/_authenticated/write-an-invite.tsx")).toContain(`createFileRoute("/_authenticated/write-an-invite")`);
  expect(read("src/tasks.tsx")).toBe(
    `import { Button } from "./button";\nimport { Link } from "@tanstack/react-router";\nexport function Tasks() {\n  return (\n    <Button asChild><Link to="/write-an-invite">Invite</Link></Button>\n  );\n}\n`,
  );

  // A screen that draws the app's own menu is not put inside it again.
  write("inspa/drafts/menu/A.tsx", `import { AppSidebar } from "@/components/layout/app-sidebar";\nexport default () => <AppSidebar />;\n`);
  const other = { ...doc, steps: [doc.steps[0]!, { id: "invite", name: "Menu", screen: "menu" }] };
  expect(planPrototype(root, other)[0]!.file).toBe("src/routes/menu.tsx");
});

it("keeps a Next page in its group, and adds a next/link", async () => {
  write("package.json", JSON.stringify({ dependencies: { next: "15" } }));
  write("app/layout.tsx", `export default ({ children }) => children;\n`);
  write("app/(shop)/layout.tsx", `export default ({ children }) => children;\n`);
  write(
    "app/(shop)/tasks/page.tsx",
    `export default function Page() {\n  return (\n    <main>\n      <h1>Tasks</h1>\n      <button className="b">Invite</button>\n    </main>\n  );\n}\n`,
  );
  write("inspa/drafts/invite/A.tsx", `export default function Screen() {\n  return <main>Invite</main>;\n}\n`);
  await addPrototype(root, "invite", { ...doc, links: [{ ...doc.links[0]!, src: "app/(shop)/tasks/page.tsx:5" }] });
  expect(read("app/(shop)/write-an-invite/page.tsx")).toContain("Invite");
  const page = read("app/(shop)/tasks/page.tsx");
  expect(page).toContain(`<Link href="/write-an-invite" className="b">Invite</Link>`);
  expect(page).toContain(`import Link from "next/link";`);
});
