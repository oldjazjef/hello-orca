#!/bin/sh
# orca-git: git sidecar of the runner. Does NOT run in the agent's container but in a separate, short-lived container
# (`docker run --rm --entrypoint /usr/local/bin/orca-git <image> <command> …`) that the host starts. Only this container
# gets the host owner's credentials (~/.ssh, ~/.git-credentials, gh login); the agent's container never sees them.
#
# Volumes (per runner):
#   /orca/mirror  Bare mirror per repository (`<alias>.git`), writable here; the agent sees it read-only.
#   /project      The agent's clones (read-only): a job's worktree points to `/project/<alias>/.git` via its `.git` file.
#   /work         Worktrees of the jobs (read-only).
#
# Commands (the host supplies all arguments, never the agent; they are checked anyway):
#   mirror-sync <alias> <url> <default-branch>    Create/update the mirror (clone/fetch with credentials)
#   push <job-number> <alias> <url> <branch>      Fetch the commit of the worktree /work/job-<job-number>/<alias> into the mirror and from there
#                                                 push it hardened to <url>. Never a git command with credentials in a repository
#                                                 that the agent can influence (repo config, hooks, insteadOf, pushurl, sshCommand).
#   rescue <alias> <url> <project-key>            Before a runner's volumes are removed: push every job's work that is not on
#                                                 <url> yet (commits, and uncommitted changes of a worktree) to
#                                                 orca/rescue/<project-key>/job-<n>; prints "saved <branch>" per branch
#   gh <auth status|pr list|pr view|pr create|pr merge> …   GitHub CLI without a checkout (the host passes --repo)
set -eu

# The folders are fixed in the image; only the end-to-end tests (apps/e2e), which run this script outside a container,
# point them elsewhere. The host never sets these variables for the sidecar.
MIRROR_DIR="${ORCA_GIT_MIRROR_DIR:-/orca/mirror}"
WORK_DIR="${ORCA_GIT_WORK_DIR:-/work}"
PROJECT_DIR="${ORCA_GIT_PROJECT_DIR:-/project}"
LOGIN_DIR="${ORCA_GIT_LOGIN_DIR:-/orca/host-login}"

die() {
  echo "orca-git: $*" >&2
  exit 2
}

safe_alias() {
  case "$1" in '' | -* | *[!a-z0-9-]*) return 1 ;; esac
  [ "${#1}" -le 63 ]
}

safe_ref() {
  case "$1" in '' | -* | *..* | */ | *.lock | *[!A-Za-z0-9._/-]*) return 1 ;; esac
}

safe_url() {
  case "$1" in '' | -* | *[[:space:]]*) return 1 ;; esac
  case "$1" in https://* | ssh://* | *@*:*) return 0 ;; esac
  return 1
}

safe_num() {
  case "$1" in '' | *[!0-9]*) return 1 ;; esac
}

# --- Environment: own, ephemeral home with copies of the credentials -----------------------------------------------------
umask 077
# The image's home (writable for every uid). ssh takes the home from the uid's passwd entry; the host makes sure
# it is called `/home/runner` there (for a foreign uid it mounts an extended passwd file read-only over /etc/passwd).
HOME="${ORCA_GIT_HOME:-/home/runner}"
export HOME
mkdir -p "$HOME"
trap 'rm -rf "$HOME/.ssh" "$HOME/.git-credentials" "$HOME/.config/gh"' EXIT
# No user-, system- or repository-wide git state except what is created here.
export GIT_CONFIG_NOSYSTEM=1
export GIT_CONFIG_GLOBAL=/dev/null
export GIT_TERMINAL_PROMPT=0
export GH_PROMPT_DISABLED=1
export GH_NO_UPDATE_NOTIFIER=1
unset GIT_DIR GIT_WORK_TREE GIT_CONFIG_COUNT GIT_CONFIG_PARAMETERS GIT_SSH GIT_ASKPASS SSH_ASKPASS GIT_EXEC_PATH

HAVE_STORE=""
HAVE_GH=""
prepare_credentials() {
  if [ -d "$LOGIN_DIR/ssh" ]; then
    mkdir -p "$HOME/.ssh"
    cp -R "$LOGIN_DIR/ssh/." "$HOME/.ssh/"
    chmod 700 "$HOME/.ssh"
    find "$HOME/.ssh" -type f -exec chmod 600 {} +
  fi
  if [ -f "$LOGIN_DIR/git-credentials" ]; then
    cp "$LOGIN_DIR/git-credentials" "$HOME/.git-credentials"
    chmod 600 "$HOME/.git-credentials"
    HAVE_STORE=1
  fi
  mkdir -p "$HOME/.config/gh"
  if [ -d "$LOGIN_DIR/gh" ]; then
    cp -R "$LOGIN_DIR/gh/." "$HOME/.config/gh/"
  fi
  # hello-orca login: the host supplies hosts.yml via standard input (never as an argument or environment variable).
  if [ "${ORCA_GH_HOSTS_STDIN:-}" = 1 ]; then
    cat >"$HOME/.config/gh/hosts.yml"
  fi
  chmod 700 "$HOME/.config/gh"
  find "$HOME/.config/gh" -type f -exec chmod 600 {} +
  if [ -s "$HOME/.config/gh/hosts.yml" ]; then
    HAVE_GH=1
  fi
}

# Git with network and credentials. Options on the command line instead of in a file; the mirror is a repository
# whose configuration only this script writes. Credential helper: reset first, then the `store` helper with the
# copy of ~/.git-credentials and, if gh is signed in, gh for github.com.
net_git() {
  n=0
  GIT_CONFIG_KEY_0=credential.helper
  GIT_CONFIG_VALUE_0=
  n=1
  if [ -n "$HAVE_STORE" ]; then
    export "GIT_CONFIG_KEY_$n=credential.helper" "GIT_CONFIG_VALUE_$n=store --file=$HOME/.git-credentials"
    n=$((n + 1))
  fi
  if [ -n "$HAVE_GH" ]; then
    export "GIT_CONFIG_KEY_$n=credential.https://github.com.helper" "GIT_CONFIG_VALUE_$n=!gh auth git-credential"
    n=$((n + 1))
  fi
  export GIT_CONFIG_KEY_0 GIT_CONFIG_VALUE_0 GIT_CONFIG_COUNT="$n"
  GIT_SSH_COMMAND="ssh -o StrictHostKeyChecking=accept-new -o BatchMode=yes" \
    git \
    -c core.hooksPath=/dev/null \
    -c core.fsmonitor=false \
    -c protocol.allow=never \
    -c protocol.https.allow=always \
    -c protocol.ssh.allow=always \
    -c push.gpgSign=false \
    -c push.recurseSubmodules=no \
    -c fetch.recurseSubmodules=no \
    -c transfer.fsckObjects=false \
    "$@"
}

cmd_mirror_sync() {
  [ "$#" -eq 3 ] || die "mirror-sync <alias> <url> <default-branch>"
  safe_alias "$1" || die "invalid alias"
  safe_url "$2" || die "invalid URL"
  safe_ref "$3" || die "invalid branch"
  dir="$MIRROR_DIR/$1.git"
  prepare_credentials
  if [ ! -d "$dir" ]; then
    git init --bare --quiet --template= "$dir"
  fi
  # Explicit URL instead of a remote: the mirror carries no credentials and no URL in its configuration.
  net_git --git-dir="$dir" fetch --quiet --prune --no-tags --no-recurse-submodules -- "$2" '+refs/heads/*:refs/heads/*' '+refs/tags/*:refs/tags/*'
  git --git-dir="$dir" symbolic-ref HEAD "refs/heads/$3"
}

cmd_push() {
  [ "$#" -eq 4 ] || die "push <job-number> <alias> <url> <branch>"
  safe_num "$1" || die "invalid job number"
  safe_alias "$2" || die "invalid alias"
  safe_url "$3" || die "invalid URL"
  safe_ref "$4" || die "invalid branch"
  dir="$MIRROR_DIR/$2.git"
  worktree="$WORK_DIR/job-$1/$2"
  ref="refs/orca/push/job-$1"
  [ -d "$dir" ] || die "no mirror for \"$2\""
  [ -e "$worktree/.git" ] || die "no worktree for job $1 and \"$2\""
  prepare_credentials
  # 1. Fetch the commit from the agent's worktree into the own mirror: local file protocol only, no credentials,
  #    no hooks. The worktree belongs to the agent; its configuration is never used here for network access.
  git --git-dir="$dir" \
    -c protocol.allow=never -c protocol.file.allow=always \
    -c core.hooksPath=/dev/null -c core.fsmonitor=false -c safe.directory='*' \
    fetch --quiet --no-tags --no-recurse-submodules -- "$worktree" "+HEAD:$ref"
  # 2. Push from the mirror to the explicit URL (no remote name, hence no `pushurl`/`insteadOf` of the agent either).
  rc=0
  net_git --git-dir="$dir" push --quiet -- "$3" "$ref:refs/heads/$4" || rc=$?
  git --git-dir="$dir" update-ref -d "$ref" 2>/dev/null || true
  exit "$rc"
}

# Git on local files only (the agent's clone and worktrees): no network, no credentials, no hooks.
local_git() {
  git --git-dir="$dir" -c core.bare=false -c core.hooksPath=/dev/null -c core.fsmonitor=false -c safe.directory='*' \
    -c protocol.allow=never -c protocol.file.allow=always "$@"
}

# Commits what is not committed in the worktree $1 on top of $2 into the mirror, with a temporary index (the worktree
# itself is mounted read-only and stays untouched). Prints the commit to publish.
snapshot() {
  index="$HOME/rescue-index"
  rm -f "$index"
  GIT_INDEX_FILE="$index" local_git --work-tree="$1" read-tree "$2" || return 1
  GIT_INDEX_FILE="$index" local_git --work-tree="$1" add -A >&2 || return 1
  tree="$(GIT_INDEX_FILE="$index" local_git write-tree)" || return 1
  rm -f "$index"
  if [ "$tree" = "$(local_git rev-parse "$2^{tree}")" ]; then
    local_git rev-parse "$2"
    return 0
  fi
  GIT_AUTHOR_NAME=hello-orca GIT_AUTHOR_EMAIL=noreply@hello-orca.invalid \
    GIT_COMMITTER_NAME=hello-orca GIT_COMMITTER_EMAIL=noreply@hello-orca.invalid \
    local_git commit-tree "$tree" -p "$2" -m "WIP: uncommitted work, saved before the runner was removed"
}

# Pushes the work of job $1 (ref $2, worktree $3 if it still exists) unless it is published already.
rescue_job() {
  commit="$(local_git rev-parse "$2")" || return 1
  if [ -e "$3/.git" ]; then
    commit="$(snapshot "$3" "$commit")" || return 1
  fi
  # Already on a branch of the remote, or published by hello-orca (its branch may have been squash-merged and deleted).
  [ -n "$(local_git rev-list -n 1 "$commit" --not --branches)" ] || return 0
  if local_git merge-base --is-ancestor "$commit" "refs/orca/rescue-published/job-$1" 2>/dev/null; then
    return 0
  fi
  branch="orca/rescue/$key/job-$1"
  # An earlier rescue of this job that the new one does not contain stays: then a second branch.
  if ! net_git --git-dir="$dir" push --quiet -- "$url" "$commit:refs/heads/$branch"; then
    branch="$branch-$(printf %.8s "$commit")"
    net_git --git-dir="$dir" push --quiet -- "$url" "$commit:refs/heads/$branch" || return 1
  fi
  echo "saved $branch"
}

cmd_rescue() {
  [ "$#" -eq 3 ] || die "rescue <alias> <url> <project-key>"
  safe_alias "$1" || die "invalid alias"
  safe_url "$2" || die "invalid URL"
  safe_alias "$3" || die "invalid project key"
  alias="$1"
  url="$2"
  key="$3"
  dir="$MIRROR_DIR/$alias.git"
  clone="$PROJECT_DIR/$alias"
  # Never cloned: there is no work.
  [ -d "$dir" ] && [ -e "$clone/.git" ] || exit 0
  prepare_credentials
  # What the remote has by now; without it, everything unknown to the mirror counts as unpublished.
  net_git --git-dir="$dir" fetch --quiet --prune --no-tags --no-recurse-submodules -- "$url" '+refs/heads/*:refs/heads/*' ||
    echo "orca-git: remote not reachable for \"$alias\"" >&2
  local_git fetch --quiet --prune --no-tags --no-recurse-submodules -- "$clone" \
    '+refs/heads/orca/job-*:refs/orca/rescue-src/job-*' '+refs/orca/published/*:refs/orca/rescue-published/*'
  # A worktree's HEAD counts, even if the agent left its job branch.
  for worktree in "$WORK_DIR"/job-*/"$alias"; do
    [ -e "$worktree/.git" ] || continue
    number="${worktree%/*}"
    number="${number##*/job-}"
    safe_num "$number" || continue
    local_git fetch --quiet --no-tags --no-recurse-submodules -- "$worktree" "+HEAD:refs/orca/rescue-src/job-$number"
  done
  rc=0
  for ref in $(local_git for-each-ref --format='%(refname)' refs/orca/rescue-src); do
    number="${ref##*/job-}"
    safe_num "$number" || continue
    rescue_job "$number" "$ref" "$WORK_DIR/job-$number/$alias" || rc=1
  done
  exit "$rc"
}

cmd_gh() {
  case "${1:-} ${2:-}" in
    "auth status" | "pr list" | "pr view" | "pr create" | "pr merge" | "pr close") ;;
    *) die "gh command not allowed" ;;
  esac
  prepare_credentials
  rc=0
  gh "$@" || rc=$?
  exit "$rc"
}

[ "$#" -ge 1 ] || die "command missing (mirror-sync, push, rescue, gh)"
command="$1"
shift
case "$command" in
  mirror-sync) cmd_mirror_sync "$@" ;;
  push) cmd_push "$@" ;;
  rescue) cmd_rescue "$@" ;;
  gh) cmd_gh "$@" ;;
  *) die "unknown command \"$command\"" ;;
esac
