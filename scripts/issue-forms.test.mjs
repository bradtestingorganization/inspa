/**
 * inspa's issue forms and the link that fills them (#1531, FB-3): every field inspa sends lands in a field of the form
 * it names, a long report keeps its fields and moves the diagnostics to the clipboard, nothing secret-shaped survives
 * redaction into the link, and triage picks the lane from the submitted form.
 */
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AREAS, FORM_FIELDS, ISSUE_REPO, MAX_ISSUE_URL, PASTE_HERE, TEMPLATES, issueFormUrl } from "./issue-form-url.mjs";
import { AREA_LANES, LANES, labelsToAdd, laneFor, parseFormBody } from "./triage-from-app.mjs";

const DIR = new URL("../.github/ISSUE_TEMPLATE/", import.meta.url);

/** The fields of an issue form, read from its YAML (no YAML dependency: the forms keep `type`, `id`, `label` in order). */
function formFields(file) {
  const text = readFileSync(new URL(file, DIR), "utf8");
  const fields = [];
  const re = /- type: (\w+)\n {4}id: ([\w-]+)\n {4}attributes:\n {6}label: (.+)\n([\s\S]*?)(?=\n {2}- type:|$)/g;
  for (const m of text.matchAll(re)) {
    const options = m[1] === "dropdown" ? [...m[4].matchAll(/^ {8}- (.+)$/gm)].map((o) => o[1].trim()) : undefined;
    fields.push({ type: m[1], id: m[2], label: m[3].trim(), options, rest: m[4] });
  }
  const labels = /^labels: \[(.*)\]$/m
    .exec(text)?.[1]
    .split(",")
    .map((s) => s.trim());
  return { text, fields, labels };
}

/** What GitHub does with the link: fills each field whose id is a query parameter. Returns { label: value }. */
function openForm(url) {
  const u = new URL(url);
  expect(`${u.origin}${u.pathname}`).toBe(`${ISSUE_REPO}/issues/new`);
  const template = u.searchParams.get("template");
  expect(readdirSync(DIR)).toContain(template);
  const { fields } = formFields(template);
  const ids = new Set(fields.map((f) => f.id));
  for (const key of u.searchParams.keys()) if (key !== "template" && key !== "title") expect(ids, `param ${key}`).toContain(key);
  const filled = { title: u.searchParams.get("title") };
  for (const f of fields) filled[f.label] = u.searchParams.get(f.id) ?? "";
  return { template, fields, filled };
}

/** The body GitHub writes when the form is submitted: `### <label>\n\n<value>`, `_No response_` when empty. */
const submitted = (fields, filled) => fields.map((f) => `### ${f.label}\n\n${filled[f.label] || "_No response_"}`).join("\n\n");

/**
 * A recorded `inspa doctor` run on a Next app, as FB-1 returns it: the dev server printed an API key, a token in the git
 * remote, a database password, an AWS key id and an env value, and the doctor's redaction (packages/cli/src/diagnose,
 * run with the project's env) took them out. Recorded from `createRedactor` on 11 Dec 2026.
 */
const RECORDED_DOCTOR = [
  "inspa doctor",
  "  ok   node 22.11.0",
  "  ok   project: next 15 (app router), npm",
  "  ok   dev server: next dev on :3000",
  "  warn dev server said: Using OPENAI_API_KEY=***",
  "  warn git remote: https://***:***@github.com/acme/ledgerly.git",
  "  fail start: Error: connect ECONNREFUSED postgres://***:***@db.internal:5432/ledger",
  "  info aws: ***",
  "  info webhook: <STRIPE_WEBHOOK_SECRET>",
].join("\n");

/** Secret shapes no link may carry (the doctor redaction's own patterns, plus a home folder path). */
const SECRET_SHAPES = [
  /\bsk-[A-Za-z0-9_-]{16,}/,
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bxox[abeprs]-[A-Za-z0-9-]{10,}/,
  /\bnpm_[A-Za-z0-9]{30,}/,
  /:\/\/[^\s/@:*]+:[^\s/@*]+@/,
  /\b(?:api[_-]?key|token|secret|passw(?:or)?d)\w*\s*[=:]\s*(?!\*\*\*|<)[^\s"']{6,}/i,
  /(?:\/Users\/|\/home\/|C:\\Users\\)[^\s~/]+/,
];
const secretsIn = (url) => {
  const text = [...new URL(url).searchParams.values()].join("\n");
  return SECRET_SHAPES.filter((re) => re.test(text)).map(String);
};

function recordedReport(kind = "crash") {
  return {
    kind,
    title: "Crash (daemon): TypeError: Cannot read properties of undefined (reading 'route')",
    body: "I opened the Invoices frame and the canvas went blank.",
    area: "Starting inspa or connecting to my app",
    version: "0.9.0",
    os: "Darwin 24.1.0 arm64",
    framework: "next 15 (app router)",
    doctor: RECORDED_DOCTOR,
  };
}

describe("issue forms", () => {
  it("both forms carry every field inspa fills, apply from-app, and offer the same areas", () => {
    for (const file of new Set(Object.values(TEMPLATES))) {
      const { fields, labels, text } = formFields(file);
      expect(fields.map((f) => f.id).sort(), file).toEqual([...FORM_FIELDS].sort());
      expect(labels, file).toContain("from-app");
      expect(fields.find((f) => f.id === "area").options, file).toEqual(AREAS);
      expect(fields.find((f) => f.id === "doctor").rest, file).toMatch(/clipboard\. Paste it here/);
      expect(text, file).toMatch(/^name: .+\ndescription: .+$/m);
    }
    expect(formFields("bug-from-app.yml").text).toMatch(/^name: Bug or crash from inspa$/m);
    expect(formFields("feedback.yml").text).toMatch(/^name: Feedback$/m);
  });

  it("every area maps to a lane or to product triage", () => {
    for (const area of AREAS) if (area !== "Not sure") expect(LANES).toContain(AREA_LANES[area]);
  });
});

describe("the link from a recorded report", () => {
  it("fills every field of the bug form and nothing secret-shaped survives", () => {
    const report = recordedReport("crash");
    const { url, clipboard } = issueFormUrl(report);
    expect(clipboard).toBeNull();
    const { template, filled } = openForm(url);
    expect(template).toBe("bug-from-app.yml");
    expect(filled).toMatchObject({
      title: report.title,
      "What happened": report.body,
      Area: report.area,
      "inspa version": "0.9.0",
      "Operating system": "Darwin 24.1.0 arm64",
      Framework: "next 15 (app router)",
    });
    expect(filled["Diagnostics (inspa doctor)"]).toContain("next dev on :3000");
    expect(secretsIn(url)).toEqual([]);
  });

  it("the secret check bites: the same report before redaction is caught", () => {
    const j = (...parts) => parts.join(""); // made up at run time, so no scanner takes them for real keys
    const raw = RECORDED_DOCTOR.replace("OPENAI_API_KEY=***", `OPENAI_API_KEY=${j("sk-", "proj", "AbCdEf0123456789XyZ")}`)
      .replace("https://***:***@", `https://x-access-token:${j("ghp_", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4")}@`)
      .replace("aws: ***", `aws: ${j("AK", "IA", "ABCDEFGH12345678")}`)
      .concat("\n  info cwd: /Users/ana/work/ledgerly");
    const caught = secretsIn(issueFormUrl({ ...recordedReport(), doctor: raw }).url);
    for (const i of [0, 1, 2, 7]) expect(caught).toContain(String(SECRET_SHAPES[i]));
  });

  it("feedback opens the feedback form; an unknown area and empty fields are not sent", () => {
    const { url } = issueFormUrl({
      kind: "feedback",
      title: "Feedback: love it",
      body: "More frames please",
      area: "Elsewhere",
      framework: null,
      version: "0.9.0",
    });
    const u = new URL(url);
    expect(u.searchParams.get("template")).toBe("feedback.yml");
    expect([...u.searchParams.keys()].sort()).toEqual(["body", "template", "title", "version"]);
    expect(u.searchParams.has("labels")).toBe(false);
    expect(openForm(url).filled["Your feedback"]).toBe("More frames please");
  });

  it("a report too long for a link keeps every field, says paste here, and hands the diagnostics to the clipboard", () => {
    const report = { ...recordedReport("crash"), doctor: `${recordedReport().doctor}\n${"  info module graph: ./app/invoices/page.tsx\n".repeat(400)}` };
    expect(issueFormUrl({ ...report, doctor: undefined }).url.length).toBeLessThan(MAX_ISSUE_URL);
    const { url, clipboard } = issueFormUrl(report);
    expect(url.length).toBeLessThanOrEqual(MAX_ISSUE_URL);
    expect(clipboard).toBe(report.doctor);
    const { filled } = openForm(url);
    expect(filled["Diagnostics (inspa doctor)"]).toBe(PASTE_HERE);
    expect(filled).toMatchObject({ "What happened": report.body, "inspa version": "0.9.0", Framework: "next 15 (app router)", Area: report.area });
  });

  it("cuts the person's own text only when even that does not fit, and says so", () => {
    const { url, clipboard } = issueFormUrl({ ...recordedReport(), body: "blank canvas. ".repeat(1000) }, { maxLength: 2000 });
    expect(url.length).toBeLessThanOrEqual(2000);
    expect(clipboard).toContain("inspa doctor");
    expect(openForm(url).filled["What happened"]).toMatch(/\(cut to fit a link\)$/);
  });
});

describe("triage", () => {
  it("adds the lane from the submitted form's area, else from its framework", () => {
    const { fields, filled } = openForm(issueFormUrl(recordedReport()).url);
    const body = submitted(fields, filled);
    expect(parseFormBody(body)["inspa version"]).toBe("0.9.0");
    expect(laneFor(body)).toBe("lane:engine");
    expect(labelsToAdd({ body, labels: [{ name: "from-app" }, { name: "bug" }] })).toEqual(["lane:engine"]);

    const canvas = submitted(fields, { ...filled, Area: "Canvas and editor" });
    expect(laneFor(canvas)).toBe("lane:editor");
    const notSure = submitted(fields, { ...filled, Area: "Not sure" });
    expect(laneFor(notSure)).toBe("lane:engine"); // from "next 15 (app router)"
    expect(laneFor(submitted(fields, { ...filled, Area: "Not sure", Framework: "" }))).toBeNull();
    expect(laneFor(submitted(fields, { ...filled, Area: "Not sure", Framework: "none found" }))).toBeNull();
  });

  it("leaves issues not from the app, or already in a lane, alone, and never adds a label from the issue's text", () => {
    const body = "### Area\n\nlane:secret-ops\n\n### Framework\n\n_No response_";
    expect(labelsToAdd({ body, labels: [{ name: "from-app" }] })).toEqual([]);
    expect(labelsToAdd({ body: "### Area\n\nDrafts", labels: [{ name: "bug" }] })).toEqual([]);
    expect(labelsToAdd({ body: "### Area\n\nDrafts", labels: ["from-app", "lane:kit"] })).toEqual([]);
    expect(labelsToAdd({ body: "### Area\n\nDrafts", labels: ["from-app"] })).toEqual(["lane:drafts"]);
  });
});
