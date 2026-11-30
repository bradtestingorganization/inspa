/**
 * The CLI routes that have no command schema yet (#10 lands them area by area). `commands.test.ts` fails on a
 * route that is neither described nor listed here, and on an entry here that is described now or is no longer a
 * route, so this list only shrinks. `/api/x/*` stands for every route under `/api/x/`.
 *
 * The entries below came with editor 2 as the only editor (#312): app start/restart (app-control-api.ts), Figma
 * (figma-api.ts), sample data (sample-data-api.ts), project import (import-project-api.ts), the run desk's questions
 * (edit-api.ts, runs-desk.ts), the agent's asks (agent-asks-api.ts), branch and catch-up (branch-api.ts) and skills
 * (skills-api.ts). Each gets its command schema in a follow-up of #10.
 */
export const NOT_YET_DESCRIBED: readonly string[] = [
  "/api/app/restart",
  "/api/app/start",
  "/api/figma",
  "/api/figma/*",
  "/api/fixtures/sample",
  "/api/import/project",
  "/api/runs/answer",
  "/api/runs/ask",
  "/api/runs/questions",
  "/api/runs/resolve",
  "/api/session/asks",
  "/api/session/asks/decide",
  "/api/session/branch",
  "/api/session/catch-up",
  "/api/skills",
];
