/**
 * Module code the plugin generates at run time (the client, harness and prototype modules), written as
 * `moduleCode` tagged templates (#1734).
 *
 * In this source the templates are readable. The package build (scripts/build-dist.mjs) minifies the text of
 * every `moduleCode` template in `dist/` with the same minifier as the rest of the file, so the published
 * plugin carries no readable code, not even inside strings. Each `${…}` keeps its place: the build swaps it
 * for a placeholder, minifies, and puts the expression back.
 *
 * Rules for a template, so that minifying it cannot change what it does:
 * - a `${…}` stands where an expression can stand, or right after `from` / `import` (a module specifier);
 *   its value is code we build: data from `JSON.stringify`, never text that refers to a name the template
 *   declares (those names are shortened by the minifier);
 * - names the template uses but does not declare (globals, or bindings that other generated lines declare,
 *   such as `Mod` and `Wrapper`) are left as they are.
 */
export function moduleCode(strings: TemplateStringsArray, ...values: (string | number | boolean)[]): string {
  let out = strings[0]!;
  for (let i = 0; i < values.length; i++) out += String(values[i]) + strings[i + 1]!;
  return out;
}

/** The imports every rendering module starts with: `React` and `createRoot`. */
export const IMPORT_REACT = `import*as React from"react";import{createRoot}from"react-dom/client";`;

/** `import "<spec>";` (a stylesheet, or a module run for its side effects). */
export const importBare = (spec: string) => `import${JSON.stringify(spec)};`;

/** `import * as Mod from "<file>";`, or an empty `Mod` when the file is unknown. */
export const importModOrEmpty = (file: string | undefined) => (file ? `import*as Mod from${JSON.stringify(file)};` : "const Mod={};");

/** `import Wrapper from "<file>";`, or a wrapper that renders its children as they are. */
export const importWrapperOrNone = (file: string | undefined) =>
  file ? `import Wrapper from${JSON.stringify(file)};` : "const Wrapper=({children:e})=>e;";
