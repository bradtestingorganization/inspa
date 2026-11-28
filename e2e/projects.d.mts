// Types for e2e/projects.mjs (#544), so playwright.config.ts type-checks.
import type { Project } from "@playwright/test";

export interface Ports {
  devPort?: number;
  prodPort?: number;
  env?: Record<string, string | undefined>;
  /** #977: put every spec without its own `use` into one project, `e2e`. */
  oneProject?: boolean;
}
export const OVERRIDES: Record<string, { name?: string; use?: Project["use"] | ((ports: Required<Ports>) => Project["use"]) }>;
export function specProjects(files?: string[]): { name: string; spec: string; base: string }[];
export function playwrightProjects(ports?: Ports): Project[];
export function oneProjectRun(argv: string[]): boolean;
