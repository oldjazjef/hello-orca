# Security

## Reporting a vulnerability

Please do **not** report security vulnerabilities as a public issue, pull request, or discussion.

Use GitHub's confidential reporting instead: **Security → Report a vulnerability** in this repository. Briefly describe what is affected, how it shows up, and which version (release tag or commit) you use. You will get a reply as soon as the report has been read.

## Supported versions

Security fixes are provided only for the current state of `main` and the latest release.

## Operational notes

- The server belongs behind HTTPS (Caddy in the release bundle, or Coolify). Protect a freshly installed, publicly reachable instance with `ORCA_SETUP_TOKEN` until setup is complete.
- Agents run in runner containers on the members' hosts. The "Network" plugin limits their network access to an allowlist by default; details and limits are in [apps/host/README.md](apps/host/README.md).
- Never check in credentials (admin notes, `.env`); `.gitignore` excludes `.env` and `*.local.txt`.
