import { describe, expect, it } from "vitest";
import { linkJsxElement, routerLink, validLinkHref } from "./link.js";

const code = [
  `import { Link } from "react-router-dom";`,
  `export default function P() {`,
  `  return (`,
  `    <main>`,
  `      <a href="/old">Old</a>`,
  `      <Link to="/x">X</Link>`,
  `      <button className="b">Go</button>`,
  `    </main>`,
  `  );`,
  `}`,
].join("\n");

describe("linkJsxElement (#437)", () => {
  it("sets href on an <a>", () => {
    const r = linkJsxElement(code, "P.tsx", 5, 7, "/__inspa/proto/other");
    expect(r.how).toBe("href");
    expect(r.code).toContain(`<a href="/__inspa/proto/other">Old</a>`);
  });
  it("sets to on a router Link", () => {
    const r = linkJsxElement(code, "P.tsx", 6, 7, "/__inspa/proto/other");
    expect(r.how).toBe("to");
    expect(r.code).toContain(`<Link to="/__inspa/proto/other">X</Link>`);
  });
  it("makes a button the link, without what it did before", () => {
    const app = [
      `import { Link as Icon } from "lucide-react";`,
      `import { useState } from "react";`,
      `import { Button } from "@/ui/button";`,
      `import { track, log } from "./track";`,
      `export function P() {`,
      `  const [open, setOpen] = useState(false);`,
      `  const start = () => track("x");`,
      `  log(open);`,
      `  return (`,
      `    <main>`,
      `      <button type="button" className="b" onClick={start}><Icon /> Go</button>`,
      `      <Button onClick={() => setOpen(true)}>Add</Button>`,
      `    </main>`,
      `  );`,
      `}`,
    ].join("\n");
    const router = { tag: "Link", prop: "to" as const, from: { module: "@tanstack/react-router", named: true } };
    const native = linkJsxElement(app, "P.tsx", 11, 7, "/x", { link: router });
    expect(native.how).toBe("to");
    expect(native.code).toContain(`<PageLink to="/x" className="b"><Icon /> Go</PageLink>`);
    expect(native.code).toContain(`import { Link as PageLink } from "@tanstack/react-router";`);
    expect(native.code).toContain(`import { log } from "./track";`);
    expect(native.code).not.toContain("start");
    // The icon in it is clicked as the button.
    expect(linkJsxElement(app, "P.tsx", 11, app.split("\n")[10]!.indexOf("<Icon") + 1, "/x", { link: router }).code).toBe(native.code);

    const child = linkJsxElement(app, "P.tsx", 12, 7, "/x", { slotOf: () => "asChild" });
    expect(child.code).toContain(`<Button asChild><a href="/x">Add</a></Button>`);
    expect(child.code).toContain("const [open] = useState(false);");
    expect(child.code).toContain(`const start = () => track("x");`);
    const click = linkJsxElement(app, "P.tsx", 12, 7, "/x");
    expect(click.how).toBe("click");
    expect(click.code).toContain(`<Button onClick={() => window.location.assign("/x")}>Add</Button>`);
  });
  it("wraps anything else, and never a table cell or row", () => {
    const wrapped = (line: string) => linkJsxElement(`const x = (\n${line}\n);`, "P.tsx", 2, 1, "/x").code.split("\n")[1];
    expect(wrapped(`<h2>Go</h2>`)).toBe(`<a href="/x"><h2>Go</h2></a>`);
    expect(wrapped(`<td>Go</td>`)).toBe(`<td><a href="/x">Go</a></td>`);
    expect(wrapped(`<TableRow><TableCell>Go</TableCell><TableCell /></TableRow>`)).toBe(
      `<TableRow><TableCell><a href="/x">Go</a></TableCell><TableCell /></TableRow>`,
    );
  });
  it("uses the router the file already imports when the app's package.json doesn't list one", () => {
    expect(routerLink("/nowhere", `import { Link } from 'react-router';`)).toEqual({ tag: "Link", prop: "to", from: { module: "react-router", named: true } });
    expect(routerLink("/nowhere", `import x from "x";`).tag).toBe("a");
  });
  it("refuses bad hrefs and missing elements", () => {
    expect(validLinkHref("javascript:alert(1)")).toBe(false);
    expect(validLinkHref("//evil.com")).toBe(false);
    expect(() => linkJsxElement(code, "P.tsx", 7, 7, `/x" onClick="y`)).toThrow();
    expect(() => linkJsxElement(code, "P.tsx", 1, 3, "/x")).toThrow();
  });
});
