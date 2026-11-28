// Component proposals (`/api/proposals`, Ink's Scratch rule): Make component writes `.inspa/proposals/<Name>.tsx`,
// not the repo; Promote is the one way it becomes code.
import { ApiError, readJson, type Http } from "./http.js";

export interface ProposalInfo {
  name: string;
  /** The source file the selection was in, and the element it was made from (`file:line:col`). */
  file: string;
  from: string;
  tag: string;
  /** Where Promote writes the component. */
  target: string;
  proposalFile: string;
  /** Its sheet: `/__inspa/proposal/<Name>` on the app's dev server. */
  route: string;
  props: string[];
  variants: string[];
  /** The proposal's root element: what an agent edit of it selects. */
  rootSrc?: string;
}

export interface ProposalSpot {
  src: string;
  file: string;
  line: number;
  column: number;
  preview: string;
}

/** What a proposal write answers: the step it made, as the other direct edits do. */
export interface ProposalStep {
  files: string[];
  message: string;
  step?: number;
  diffs?: unknown;
}

export interface PromoteResult extends ProposalStep {
  name: string;
  componentFile: string;
  file: string;
  /** Where `<Name … />` now starts in the original file. */
  src: string;
  spots: number;
}

export interface ProposalsApi {
  listProposals?(): Promise<ProposalInfo[]>;
  /** Make component, as a proposal: nothing in `src` changes. */
  createProposal?(req: { src: string; name: string; route?: string }): Promise<ProposalStep & { proposal: ProposalInfo }>;
  renameProposal?(req: { name: string; to: string }): Promise<ProposalStep & { proposal: ProposalInfo }>;
  discardProposal?(name: string): Promise<ProposalStep>;
  /** Other spots in the app with the same markup, which Promote can swap too (after the designer confirms them). */
  proposalMatches?(name: string): Promise<ProposalSpot[]>;
  promoteProposal?(req: { name: string; also?: string[]; route?: string }): Promise<PromoteResult>;
}

export function proposalsApi({ base, fetchImpl }: Http): ProposalsApi {
  /** A JSON request whose refusal keeps the server's `reason` (422 `exists`, `moved`, …). */
  async function send<T>(path: string, payload?: unknown): Promise<T> {
    const res = await fetchImpl(base + path, payload === undefined ? { headers: { accept: "application/json" } } : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
    const body = (await readJson(res)) as Record<string, unknown>;
    if (!res.ok || body.ok === false) {
      throw new ApiError(typeof body.error === "string" ? body.error : `${res.status} ${res.statusText}`.trim(), res.ok ? 500 : res.status, typeof body.reason === "string" ? body.reason : undefined);
    }
    return body as T;
  }
  const step = (b: Record<string, unknown>): ProposalStep => ({
    files: Array.isArray(b.files) ? b.files.filter((f): f is string => typeof f === "string") : [],
    message: typeof b.message === "string" ? b.message : "",
    ...(typeof b.step === "number" ? { step: b.step } : {}),
    ...(b.diffs !== undefined ? { diffs: b.diffs } : {}),
  });
  return {
    async listProposals() {
      const b = await send<{ proposals?: ProposalInfo[] }>("/api/proposals");
      return Array.isArray(b.proposals) ? b.proposals : [];
    },
    async createProposal(req) {
      const b = await send<Record<string, unknown> & { proposal: ProposalInfo }>("/api/proposals", req);
      return { ...step(b), proposal: b.proposal };
    },
    async renameProposal(req) {
      const b = await send<Record<string, unknown> & { proposal: ProposalInfo }>("/api/proposals/rename", req);
      return { ...step(b), proposal: b.proposal };
    },
    async discardProposal(name) {
      return step(await send<Record<string, unknown>>("/api/proposals/discard", { name }));
    },
    async proposalMatches(name) {
      const b = await send<{ matches?: ProposalSpot[] }>(`/api/proposals/matches?name=${encodeURIComponent(name)}`);
      return Array.isArray(b.matches) ? b.matches : [];
    },
    async promoteProposal(req) {
      const b = await send<Record<string, unknown>>("/api/proposals/promote", req);
      return {
        ...step(b),
        name: String(b.name ?? req.name),
        componentFile: String(b.componentFile ?? ""),
        file: String(b.file ?? ""),
        src: String(b.src ?? ""),
        spots: typeof b.spots === "number" ? b.spots : 1,
      };
    },
  };
}
