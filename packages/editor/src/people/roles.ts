/**
 * Roles and what each can do (master doc › E13 People, PP-10). A small, separate model: inspa Cloud feeds the role of
 * each person (`Person.role`, "Editor", "Reviewer"...); the editor only asks `can(role, ability)`. With no one signed in
 * (a local session) you are the host. Prices and seats are Cloud's, not here.
 *
 *   Host        the designer whose app it is: everything.
 *   Editor      comment, edit (applied by the host's daemon), prompt (sandboxed on the host), vote, pick, create a pull request.
 *   Contributor comment, prompt (sandboxed, the host approves each run), vote. No direct edits, no picking.
 *   Reviewer    comment, @agent proposals, vote. Read-only otherwise.
 *   Viewer      see and follow. Nothing else.
 */
export type Role = "host" | "editor" | "contributor" | "reviewer" | "viewer";

export type Ability = "see" | "comment" | "edit" | "prompt" | "propose" | "vote" | "pick" | "handoff" | "rules";

const ALL: readonly Ability[] = ["see", "comment", "edit", "prompt", "propose", "vote", "pick", "handoff", "rules"];

const ABILITIES: Readonly<Record<Role, readonly Ability[]>> = {
  host: ALL,
  editor: ["see", "comment", "edit", "prompt", "propose", "vote", "pick", "handoff"],
  contributor: ["see", "comment", "prompt", "propose", "vote"],
  reviewer: ["see", "comment", "propose", "vote"],
  viewer: ["see"],
};

/** Role words as Cloud writes them ("Editor", "Developer"...). Anything unknown is the least a person can be. */
export function roleOf(word: string | undefined | null): Role {
  const w = (word ?? "").trim().toLowerCase();
  if (!w) return "host";
  if (w === "host" || w === "owner") return "host";
  if (w === "editor" || w === "developer") return "editor";
  if (w === "contributor") return "contributor";
  if (w === "reviewer") return "reviewer";
  return "viewer";
}

export const can = (role: Role, ability: Ability): boolean => ABILITIES[role].includes(ability);

/** A prompt from this role runs on the host's machine in the guest sandbox (edit tools only). */
export const runsAsGuest = (role: Role): boolean => role === "editor" || role === "contributor";

/** Whether the host approves each of this role's runs (PP-8, on by default). */
export const needsHostApproval = (role: Role): boolean => role === "contributor";

/** Why a role can't do something, in a short line for a tooltip. */
export function why(role: Role, ability: Ability): string {
  const who = role === "viewer" ? "Viewers" : role === "reviewer" ? "Reviewers" : "Contributors";
  if (ability === "edit") return `${who} can't edit directly`;
  if (ability === "pick") return `${who} can't pick an option`;
  if (ability === "prompt") return `${who} can't prompt an agent`;
  if (ability === "handoff") return `${who} can't create a pull request`;
  if (ability === "comment") return `${who} can't comment`;
  return `${who} can't do that`;
}

export const ROLE_LABEL: Readonly<Record<Role, string>> = {
  host: "Host",
  editor: "Editor",
  contributor: "Contributor",
  reviewer: "Reviewer",
  viewer: "Viewer",
};
