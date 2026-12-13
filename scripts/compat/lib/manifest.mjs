// The fixture manifest, `compat.json`: its schema, validation and per-mode defaults.
// The schema is documented in https://inspa.app/docs/testing.html ("Compat harness"); keep the two in step.

export const SCHEMA_VERSION = 1;
export const MODES = ["plugin", "zero-config"];
/** How Inspa gets into the app: the build plugin of today, or the local proxy that injects the script. */
export const VIAS = ["plugin", "proxy"];
export const DEFAULT_VIA = { plugin: "plugin", "zero-config": "proxy" };
export const INSTALLS = ["lockfile", "workspace"];
/** The browsers a run can drive (Playwright's). The desktop app's window is WebKit, so WebKit is not optional there (#1688). */
export const BROWSERS = ["chromium", "firefox", "webkit"];
/** Where a fixture's outcome is required when its compat.json names no `browsers`. */
export const DEFAULT_BROWSERS = ["chromium"];
/** `file:line:column`, both 1-based, the file relative to the fixture root with forward slashes. */
export const SOURCE_RE = /^(?!\/)(?!.*\\)([^:]+):([1-9]\d*):([1-9]\d*)$/;

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const isString = (v) => typeof v === "string" && v.length > 0;
/** A path inside the fixture: relative, forward slashes, no `..`. */
const isInsidePath = (v) => isString(v) && !v.startsWith("/") && !v.includes("\\") && !v.split("/").includes("..");

function unknownKeys(obj, allowed, where, errors) {
  for (const key of Object.keys(obj)) if (!allowed.includes(key)) errors.push(`${where}: unknown key "${key}"`);
}

/** Every problem with a parsed `compat.json`, as readable lines; empty when it is valid. */
export function validateManifest(m) {
  const errors = [];
  if (!isObject(m)) return ["compat.json must be a JSON object"];
  unknownKeys(
    m,
    ["$comment", "schemaVersion", "name", "labels", "app", "route", "screens", "install", "browsers", "modes", "elements", "edit"],
    "compat.json",
    errors,
  );
  if (m.schemaVersion !== SCHEMA_VERSION) errors.push(`schemaVersion must be ${SCHEMA_VERSION}`);
  if (!isString(m.name) || !/^[a-z0-9][a-z0-9-]*$/.test(m.name))
    errors.push('name must be lower-case letters, digits and "-" (it names the cache and result folders)');
  if (m.labels !== undefined && (!isObject(m.labels) || Object.values(m.labels).some((v) => typeof v !== "string")))
    errors.push("labels must be an object of strings (e.g. framework, bundler, react)");
  // A monorepo fixture (#1611): the folder of the app inside the fixture, where `inspa` is started. Element sources are relative to it.
  if (m.app !== undefined && !isInsidePath(m.app))
    errors.push("app must be a relative path inside the fixture (the folder `inspa` is started in, e.g. apps/web)");
  if (m.route !== undefined && (!isString(m.route) || !m.route.startsWith("/"))) errors.push('route must start with "/"');
  // The screens the render-diff check (#225) shoots in Chromium and WebKit; the `route` alone when it has none.
  if (m.screens !== undefined) {
    if (!Array.isArray(m.screens) || m.screens.length === 0 || !m.screens.every((r) => isString(r) && r.startsWith("/")))
      errors.push('screens must be a list of routes, each starting with "/" (the pages the render-diff check shoots)');
    else {
      const names = new Map();
      for (const route of m.screens) {
        const name = screenName(route);
        if (names.has(name))
          errors.push(
            `screens: "${route}" and "${names.get(name)}" ${names.get(name) === route ? "are the same route" : `both name their screenshots "${name}"`}`,
          );
        else names.set(name, route);
      }
    }
  }
  if (m.install !== undefined && !INSTALLS.includes(m.install)) errors.push(`install must be one of ${INSTALLS.join(", ")}`);
  // The browsers in which the fixture's expected outcomes are required (#1688); a run in another one is reported, not required.
  if (
    m.browsers !== undefined &&
    (!Array.isArray(m.browsers) || m.browsers.length === 0 || new Set(m.browsers).size !== m.browsers.length || !m.browsers.every((b) => BROWSERS.includes(b)))
  )
    errors.push(`browsers must be a list, without repeats, of ${BROWSERS.join(", ")}`);

  if (!isObject(m.modes) || Object.keys(m.modes).length === 0) errors.push(`modes must declare at least one of ${MODES.join(", ")}`);
  else
    for (const [mode, spec] of Object.entries(m.modes)) {
      const where = `modes.${mode}`;
      if (!MODES.includes(mode)) {
        errors.push(`${where}: unknown mode (use ${MODES.join(" or ")})`);
        continue;
      }
      if (!isObject(spec)) {
        errors.push(`${where} must be an object`);
        continue;
      }
      unknownKeys(spec, ["via", "link", "copy", "files", "args", "env", "expected", "ticket", "reason"], where, errors);
      if (spec.via !== undefined && !VIAS.includes(spec.via)) errors.push(`${where}.via must be one of ${VIAS.join(", ")}`);
      if (spec.link !== undefined && (!Array.isArray(spec.link) || !spec.link.every(isString)))
        errors.push(`${where}.link must be a list of workspace package names`);
      if (spec.copy !== undefined && (!Array.isArray(spec.copy) || !spec.copy.every(isString)))
        errors.push(`${where}.copy must be a list of workspace package names`);
      if ((spec.via ?? DEFAULT_VIA[mode]) === "proxy" && (spec.link?.length || spec.copy?.length))
        errors.push(`${where}: a mode that goes via the proxy links no Inspa package into the app`);
      if (spec.files !== undefined) {
        if (!isObject(spec.files)) errors.push(`${where}.files must map a path in the app to a file in the fixture`);
        else
          for (const [to, from] of Object.entries(spec.files))
            if (!isInsidePath(to) || !isInsidePath(from)) errors.push(`${where}.files: "${to}" and its source must be relative paths inside the fixture`);
      }
      if (spec.args !== undefined && (!Array.isArray(spec.args) || !spec.args.every((a) => typeof a === "string")))
        errors.push(`${where}.args must be a list of strings`);
      if (spec.env !== undefined && (!isObject(spec.env) || Object.values(spec.env).some((v) => typeof v !== "string")))
        errors.push(`${where}.env must be an object of strings`);
      if (spec.expected !== undefined && spec.expected !== "pass" && spec.expected !== "fail") errors.push(`${where}.expected must be "pass" or "fail"`);
      if (spec.expected === "fail" && !(Number.isInteger(spec.ticket) && spec.ticket > 0))
        errors.push(`${where}: expected "fail" needs the ticket id that tracks it (ticket: <issue number>)`);
      if (spec.expected !== "fail" && spec.ticket !== undefined) errors.push(`${where}.ticket only goes with expected "fail"`);
      if (spec.reason !== undefined && typeof spec.reason !== "string") errors.push(`${where}.reason must be a string`);
    }

  const ids = new Set();
  if (!Array.isArray(m.elements) || m.elements.length === 0) errors.push("elements must list at least one element to click");
  else
    m.elements.forEach((el, i) => {
      const where = `elements[${i}]`;
      if (!isObject(el)) return void errors.push(`${where} must be an object`);
      unknownKeys(el, ["id", "selector", "source", "optional", "server"], where, errors);
      if (!isString(el.id)) errors.push(`${where}.id is required`);
      else if (ids.has(el.id)) errors.push(`${where}.id "${el.id}" is used twice`);
      else ids.add(el.id);
      if (!isString(el.selector)) errors.push(`${where}.selector is required (a Playwright selector in the app's page)`);
      if (!isString(el.source) || !SOURCE_RE.test(el.source)) errors.push(`${where}.source must be "file:line:column" (1-based, relative to the fixture)`);
      if (el.optional !== undefined && typeof el.optional !== "boolean") errors.push(`${where}.optional must be true or false`);
      if (el.server !== undefined && typeof el.server !== "boolean") errors.push(`${where}.server must be true or false`);
    });

  if (!isObject(m.edit)) errors.push("edit is required: the one direct text edit to try");
  else {
    unknownKeys(m.edit, ["element", "text", "file"], "edit", errors);
    if (!isString(m.edit.element) || (ids.size > 0 && !ids.has(m.edit.element))) errors.push("edit.element must be the id of one of the elements");
    if (!isString(m.edit.text)) errors.push("edit.text is required (what to type)");
    if (m.edit.file !== undefined && !isInsidePath(m.edit.file)) errors.push("edit.file must be a relative path inside the fixture");
  }
  return errors;
}

/** Split "file:line:column". Null when it isn't one. */
export function parseSource(src) {
  const m = typeof src === "string" ? SOURCE_RE.exec(src) : null;
  return m ? { file: m[1], line: Number(m[2]), column: Number(m[3]) } : null;
}

/**
 * The settings of one mode with defaults filled in. Throws when the fixture doesn't declare the mode:
 * a fixture says which modes it supports, the harness doesn't guess.
 */
export function resolveMode(manifest, mode) {
  if (!MODES.includes(mode)) throw new Error(`unknown mode "${mode}" (use ${MODES.join(" or ")})`);
  const spec = manifest.modes?.[mode];
  if (!spec)
    throw new Error(
      `fixture "${manifest.name}" declares no "${mode}" mode in its compat.json (it has: ${Object.keys(manifest.modes ?? {}).join(", ") || "none"})`,
    );
  return {
    mode,
    via: spec.via ?? DEFAULT_VIA[mode],
    link: spec.link ?? [],
    copy: spec.copy ?? [],
    files: spec.files ?? {},
    args: spec.args ?? [],
    env: spec.env ?? {},
    expected: spec.expected ?? "pass",
    ticket: spec.ticket ?? null,
    reason: spec.reason ?? null,
  };
}

/** The file name of a screen's screenshots: its route in lower case, "-" between words, `start` for "/". */
export function screenName(route) {
  return (
    route
      .split(/[?#]/)[0]
      .replace(/[^a-z0-9]+/gi, "-")
      .replace(/^-+|-+$/g, "")
      .toLowerCase() || "start"
  );
}

/**
 * The screens of a fixture, what the render-diff check shoots: its `screens`, else its `route`, else
 * the app's start page. Each is `{ name, route }`, the name for its screenshots' files.
 */
export function screensOf(manifest) {
  const routes = Array.isArray(manifest.screens) && manifest.screens.length ? manifest.screens : [manifest.route ?? "/"];
  return routes.map((route) => ({ name: screenName(route), route }));
}

/** True when the fixture's outcome in `browser` is one that must hold (its `browsers`, default Chromium only). */
export function isRequiredIn(manifest, browser) {
  return (manifest.browsers ?? DEFAULT_BROWSERS).includes(browser);
}
