/**
 * The CLI routes that have no command schema yet (#10 lands them area by area). `commands.test.ts` fails on a
 * route that is neither described nor listed here, and on an entry here that is described now or is no longer a
 * route, so this list only shrinks. `/api/x/*` stands for every route under `/api/x/`.
 */
export const NOT_YET_DESCRIBED: readonly string[] = [
  "/api/proposals",
  "/api/proposals/*",
  "/api/proposals/discard",
  "/api/proposals/matches",
  "/api/proposals/promote",
  "/api/proposals/rename",
  "/api/scratch/images",
  "/api/scratch/images/*",
];
