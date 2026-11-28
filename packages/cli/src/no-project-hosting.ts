/**
 * Inspa no longer hosts whole projects (https://inspa.app/docs/no-project-hosting.html). `inspa share <folder>` (a folder uploaded as a
 * hosted project in Inspa Cloud) and `inspa pull` (a hosted project's files written back) stay for one version to
 * say so, then go. Everything else about Cloud stays: sign-in, review files and packets, comments, presence.
 */

// `inspa open` takes a pull request address only (launcher/open-pr.ts).
export const NO_PROJECT_HOSTING_MESSAGE = `Inspa doesn't host whole projects: push to GitHub and run \`npx inspa open <pull request url>\`.

  - Put the project in a GitHub repository; hand changes off as pull requests.
  - Anyone opens a pull request's branch on their own computer:
      npx inspa open https://github.com/<owner>/<repo>/pull/<number>
  - Sharing a design session for review still works: npx inspa share
See https://inspa.app/docs/no-project-hosting.html.
`;

/** Print the notice for a removed whole-project hosting command; exit 1. Nothing is sent anywhere. */
export function runRemovedProjectHosting(command: string, io: { err: (t: string) => void }): number {
  io.err(`\`inspa ${command}\` was removed. ${NO_PROJECT_HOSTING_MESSAGE}`);
  return 1;
}
