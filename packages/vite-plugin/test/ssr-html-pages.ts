/** Pages for the #1631 injection tests (./ssr-html.test.ts, ./ssr-html-parse.test.ts). */
import { CLIENT_URL } from "../src/index.js";

export const TAG = `<script type="module" src="${CLIENT_URL}"></script>`;
export const HEAD = '<!DOCTYPE html><html lang="en"><head data-inspa-src="app/root.tsx:8:7"><meta charSet="utf-8"/><title>App</title>';
export const REST = '</head><body><div id="app">Hi</div><script type="module">import "/app/entry.client.tsx";</script></body></html>';

/** A head with `bytes` of inlined CSS, as React Router's dev server writes an imported stylesheet. */
export function bigHead(bytes: number): string {
  const rules: string[] = [];
  for (let i = 0, n = 0; n < bytes; i++) {
    const rule = `.u${i}{margin:${i % 40}px;color:#${(i % 4096).toString(16).padStart(3, "0")}}\n`;
    rules.push(rule);
    n += rule.length;
  }
  return `${HEAD}<style>${rules.join("")}</style>`;
}

/** Pages that defeated a tokenizer looking for </head> (QA on #1637), and other shapes. */
export const PAGES: Record<string, string> = {
  "comment ended by --!>, then a script with --> and </head>": `<html><head><!-- a --!><script>/* --> */ var s = "</head>"; window.ok = 1;</script></head><body>x</body></html>`,
  "abrupt empty comment <!-->": `<html><head><!--><script>/* --> */ var s = "</head>"; window.ok = 1;</script></head><body>x</body></html>`,
  "abrupt empty comment <!--->": `<html><head><!---><script>/* --> */ var s = "</head>"; window.ok = 1;</script></head><body>x</body></html>`,
  "script double-escape": `<html><head><script><!--\nvar a = '<script></script>';\nvar s = '</head>';\nwindow.ok = 1;\n--></script></head><body>x</body></html>`,
  "template in head": `<html><head><template><p></head></p></template></head><body>x</body></html>`,
  "template with a body tag": `<html><head><template><body>y</template></head><body>x</body></html>`,
  "svg CDATA with no body tag": `<!doctype html><title>t</title><svg><![CDATA[ a > </head> <body ]]></svg><p>x`,
  "quote in an unquoted attribute value": `<html><head><meta content=a"b><script>"x; var s = 1 > 0; var t = '</head>'; window.ok = 1;</script></head><body>x</body></html>`,
  "head script with <body in a string": `<!doctype html><html><head><script>var s = "<body class=x>";</script></head><body>x</body></html>`,
  "no doctype": `<html><head><title>t</title></head><body><p>x</p></body></html>`,
  "no head and no body": `<!doctype html><title>t</title><p>x`,
  "text only": `hello`,
  "split UTF-8 and emoji": `<!doctype html><html><head><title>héllo ✓ 🙂</title></head><body><p>日本語 🙂</p></body></html>`,
  "150 KB head": bigHead(150 * 1024) + REST,
};

