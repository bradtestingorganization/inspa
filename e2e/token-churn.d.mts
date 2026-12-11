// Types for e2e/token-churn.mjs (TK-fx, #1529), so TK-1's TypeScript tests (#1505) can import the checker.
export type ChurnKind = "same" | "reformat" | "reorder" | "rename" | "changed";
export interface LineDiff {
  line: number;
  before: string | null;
  after: string | null;
}
export interface ChurnResult {
  ok: boolean;
  kind: ChurnKind | "unchanged" | "value";
  diff: LineDiff[];
  /** editOnly: the value the edit replaced. */
  from?: string;
}
/** A token writer: the file's text in, the text to write out. */
export type TokenWriter = (text: string, file: string) => string | Promise<string>;
export interface TokenGoldenMode {
  value: string;
  alias: string | null;
  resolved: string;
  /** `<file>:<line>`, relative to the fixture. */
  source: string;
}
export interface TokenGolden {
  about: string;
  fixture: string;
  format: "tailwind-v4" | "css-variables" | "w3c-design-tokens";
  modes: string[];
  modeConvention?: string;
  files: string[];
  built?: string;
  tokens: Array<{ name: string; type?: string; css?: string; modes: Record<string, TokenGoldenMode> }>;
}
export const TOKEN_FIXTURES: string[];
export const FIXTURES_DIR: string;
export function declaredNames(text: string): string[];
export function lineDiff(before: string, after: string): LineDiff[];
export function classify(before: string, after: string): ChurnKind;
export function checkRoundTrip(before: string, after: string): ChurnResult;
export function roundTrip(text: string, writer: TokenWriter, file?: string): Promise<ChurnResult>;
export function editOnly(before: string, after: string, edit: { name?: string; from?: string; to: string }): ChurnResult;
export function readGolden(fixture: string): TokenGolden;
export function checkFixtures(writer?: TokenWriter, fixtures?: string[]): Promise<Array<ChurnResult & { fixture: string; file: string }>>;
