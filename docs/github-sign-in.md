# GitHub sign-in

Inspa signs in to GitHub with a code typed on github.com (GitHub's device flow), with no terminal and no `gh`.
Cloning, opening a pull request's branch, creating a pull request and putting a new project on GitHub use it. Someone whose own `git` and `gh` already
work keeps using those: Inspa's sign-in is only used when they aren't there or aren't let in
(`packages/cli/src/github-runner.ts`).

A build has the sign-in when it is given the client id of a GitHub OAuth app. Without one the build works as before:
"Clone from GitHub" says sign-in isn't set up, and pull requests need `gh`.

## Set it up once

1. Register an OAuth app in the organization that owns Inspa: Settings › Developer settings › OAuth apps › New OAuth app.
   Homepage and callback address can both be the product's page; the device flow never calls the callback.
2. On that page, tick **Enable Device Flow**.
3. Copy the **Client ID** (it starts with `Ov23li`). It is public. Do not generate a client secret: the device flow has
   no use for one, and nothing secret may ship in an installer.
4. In this repository: Settings › Secrets and variables › Actions › **Variables** › `INSPA_GITHUB_CLIENT_ID`.

`release.yml` puts it in the installers (`packages/cli/scripts/write-github-client.mjs`). To try it from a checkout,
set the same name in the environment when starting Inspa.

## What it asks for, and where it is kept

- It asks for `repo`, the narrowest scope that reaches private repositories. It also covers making one.
- The token is in `github.json` in Inspa's config folder, readable only by the person. It is never in a remote address,
  a git config, a command's arguments, a log or a reply to the page. The chat's agents
  can't read it, except Codex on Windows, whose sandbox has no way to leave a file out.
- An organization can require that its owners approve an app first. Until then GitHub refuses, and Create PR says so.
