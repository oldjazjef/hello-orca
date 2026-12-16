#!/bin/sh
# Entrypoint of the runner container (the agent's container). Deliberately minimal POSIX sh: it does only three things and is
# therefore no reason for a build chain of its own.
#   1. Copy the host's read-only mounted CLI logins (/orca/host-login: Claude and Codex only) into a writable $HOME.
#      From Codex only auth.json and config.toml, not the rest of the state in ~/.codex.
#   2. Clone all repositories from $ORCA_REPOSITORIES (JSON list of {alias, defaultBranch}) from the mirror /orca/mirror/<alias>.git
#      (read-only, created by the `orca-git` git sidecar with the host's credentials) to /project/<alias>.
#   3. Create /tmp/orca-ready (the host treats it as "running" via the healthcheck) and wait for jobs.
# This container has no git, SSH or GitHub credentials and needs none: everything that needs a network login
# (clone, fetch, push, gh) runs in the sidecar. Jobs run via `docker exec` from the host (worktrees under /work).
set -eu

LOGIN_DIR=/orca/host-login
MIRROR_DIR=/orca/mirror
HOME="${HOME:-/home/runner}"
export HOME

# docker run --user <uid>:<gid> can produce a uid without a passwd entry. /etc/passwd is not writable; in that case the host
# mounts an extended passwd file read-only over it. The agent does not need ssh here anyway.
mkdir -p "$HOME"

# --- 1. Take over the logins (copies only inside the container; the original stays unchanged and read-only) ---------------
# Claude: credentials and settings, deliberately not the history (projects/, todos/ etc.).
if [ -d "$LOGIN_DIR/claude" ]; then
  mkdir -p "$HOME/.claude"
  for item in .credentials.json settings.json settings.local.json CLAUDE.md commands agents; do
    if [ -e "$LOGIN_DIR/claude/$item" ]; then
      cp -R "$LOGIN_DIR/claude/$item" "$HOME/.claude/$item"
    fi
  done
fi
[ -f "$LOGIN_DIR/claude.json" ] && cp "$LOGIN_DIR/claude.json" "$HOME/.claude.json"
# Codex: only the login (auth.json) and settings (config.toml); CODEX_HOME stays the default ~/.codex.
if [ -d "$LOGIN_DIR/codex" ]; then
  mkdir -p "$HOME/.codex"
  for item in auth.json config.toml; do
    if [ -f "$LOGIN_DIR/codex/$item" ]; then
      cp "$LOGIN_DIR/codex/$item" "$HOME/.codex/$item"
      chmod 600 "$HOME/.codex/$item"
    fi
  done
fi

# --- 2. Clone repositories from the mirror ----------------------------------------------------------------------------
# JSON is checked with node (present in the image) and converted into tab-separated lines; sh sees only validated values.
node -e '
const repos = JSON.parse(process.env.ORCA_REPOSITORIES || "[]");
if (!Array.isArray(repos)) { console.error("ORCA_REPOSITORIES must be a list"); process.exit(2); }
for (const r of repos) {
  const ok = r !== null && typeof r === "object"
    && typeof r.alias === "string" && /^[a-z0-9][a-z0-9-]{0,62}$/.test(r.alias)
    && typeof r.defaultBranch === "string" && r.defaultBranch !== "" && !r.defaultBranch.startsWith("-");
  if (!ok) { console.error("Invalid repository entry: " + JSON.stringify(r)); process.exit(2); }
  console.log([r.alias, r.defaultBranch].join("\t"));
}' >/tmp/orca-repositories.tsv

TAB="$(printf '\t')"
while IFS="$TAB" read -r alias branch; do
  if [ -d "/project/$alias/.git" ]; then
    echo "orca-runner: /project/$alias already exists, skipping."
  else
    echo "orca-runner: cloning "$alias" ($branch) from the mirror to /project/$alias"
    # No hardlink (different volume, mirror read-only); the host's credentials are not needed here.
    git clone --no-hardlinks --branch "$branch" -- "$MIRROR_DIR/$alias.git" "/project/$alias"
  fi
done </tmp/orca-repositories.tsv

# --- 3. Report ready and wait for jobs --------------------------------------------------------------------------------
touch /tmp/orca-ready
echo "orca-runner: ready."
exec sleep infinity
