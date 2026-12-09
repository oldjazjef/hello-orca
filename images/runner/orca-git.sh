#!/bin/sh
# orca-git: Git-Sidecar des Runners. Läuft NICHT im Container des Agents, sondern in einem eigenen, kurzlebigen Container
# (`docker run --rm --entrypoint /usr/local/bin/orca-git <image> <befehl> …`), den der Host startet. Nur dieser Container
# bekommt die Zugangsdaten des Host-Besitzers (~/.ssh, ~/.git-credentials, gh-Login); der Container des Agents sieht sie nie.
#
# Volumes (je Runner):
#   /orca/mirror  Bare-Mirror je Repository (`<alias>.git`), hier schreibend; der Agent sieht ihn nur lesend.
#   /project      Klone des Agents (nur lesend): der Worktree eines Jobs verweist per `.git`-Datei auf `/project/<alias>/.git`.
#   /work         Worktrees der Jobs (nur lesend).
#
# Befehle (alle Argumente liefert der Host, nie der Agent; sie werden trotzdem geprüft):
#   mirror-sync <alias> <url> <standard-branch>   Mirror anlegen/aktualisieren (clone/fetch mit Zugangsdaten)
#   push <jobnr> <alias> <url> <branch>           Commit des Worktrees /work/job-<jobnr>/<alias> in den Mirror holen und von dort
#                                                 gehärtet nach <url> pushen. Nie ein Git-Befehl mit Zugangsdaten in einem Repository,
#                                                 das der Agent beeinflusst (Repo-Config, Hooks, insteadOf, pushurl, sshCommand).
#   gh <auth status|pr list|pr view|pr create|pr merge> …   GitHub-CLI ohne Checkout (der Host übergibt --repo)
set -eu

MIRROR_DIR=/orca/mirror
WORK_DIR=/work
LOGIN_DIR=/orca/host-login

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

# --- Umgebung: eigenes, flüchtiges Home mit Kopien der Zugangsdaten -------------------------------------------------------
umask 077
# Das Home des Images (für jede uid beschreibbar). ssh nimmt das Home aus dem passwd-Eintrag der uid; der Host sorgt dafür,
# dass es dort `/home/runner` heisst (bei fremder uid mountet er eine ergänzte passwd-Datei read-only über /etc/passwd).
HOME=/home/runner
export HOME
mkdir -p "$HOME"
trap 'rm -rf "$HOME/.ssh" "$HOME/.git-credentials" "$HOME/.config/gh"' EXIT
# Kein Benutzer-, System- oder Repository-übergreifender Git-Zustand ausser dem hier erzeugten.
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
  # hello-orca-Login: Der Host liefert die hosts.yml per Standardeingabe (nie als Argument oder Umgebungsvariable).
  if [ "${ORCA_GH_HOSTS_STDIN:-}" = 1 ]; then
    cat >"$HOME/.config/gh/hosts.yml"
  fi
  chmod 700 "$HOME/.config/gh"
  find "$HOME/.config/gh" -type f -exec chmod 600 {} +
  if [ -s "$HOME/.config/gh/hosts.yml" ]; then
    HAVE_GH=1
  fi
}

# Git mit Netzwerk und Zugangsdaten. Optionen auf der Befehlszeile statt in einer Datei; der Mirror ist ein Repository,
# dessen Konfiguration nur dieses Skript schreibt. Credential-Helper: zuerst zurücksetzen, dann der `store`-Helper mit der
# Kopie von ~/.git-credentials und, falls gh angemeldet ist, gh für github.com.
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
  [ "$#" -eq 3 ] || die "mirror-sync <alias> <url> <standard-branch>"
  safe_alias "$1" || die "ungültiger Alias"
  safe_url "$2" || die "ungültige URL"
  safe_ref "$3" || die "ungültiger Branch"
  dir="$MIRROR_DIR/$1.git"
  prepare_credentials
  if [ ! -d "$dir" ]; then
    git init --bare --quiet --template= "$dir"
  fi
  # Explizite URL statt eines Remotes: Der Mirror trägt keine Zugangsdaten und keine URL in seiner Konfiguration.
  net_git --git-dir="$dir" fetch --quiet --prune --no-tags --no-recurse-submodules -- "$2" '+refs/heads/*:refs/heads/*' '+refs/tags/*:refs/tags/*'
  git --git-dir="$dir" symbolic-ref HEAD "refs/heads/$3"
}

cmd_push() {
  [ "$#" -eq 4 ] || die "push <jobnr> <alias> <url> <branch>"
  safe_num "$1" || die "ungültige Jobnummer"
  safe_alias "$2" || die "ungültiger Alias"
  safe_url "$3" || die "ungültige URL"
  safe_ref "$4" || die "ungültiger Branch"
  dir="$MIRROR_DIR/$2.git"
  worktree="$WORK_DIR/job-$1/$2"
  ref="refs/orca/push/job-$1"
  [ -d "$dir" ] || die "kein Mirror für «$2»"
  [ -e "$worktree/.git" ] || die "kein Worktree für Job $1 und «$2»"
  prepare_credentials
  # 1. Den Commit aus dem Worktree des Agents in den eigenen Mirror holen: nur lokales Dateiprotokoll, keine Zugangsdaten,
  #    keine Hooks. Der Worktree gehört dem Agent; seine Konfiguration wird hier nie für einen Netzwerkzugriff genutzt.
  git --git-dir="$dir" \
    -c protocol.allow=never -c protocol.file.allow=always \
    -c core.hooksPath=/dev/null -c core.fsmonitor=false -c safe.directory='*' \
    fetch --quiet --no-tags --no-recurse-submodules -- "$worktree" "+HEAD:$ref"
  # 2. Aus dem Mirror an die ausdrückliche URL pushen (kein Remote-Name, also auch kein `pushurl`/`insteadOf` des Agents).
  rc=0
  net_git --git-dir="$dir" push --quiet -- "$3" "$ref:refs/heads/$4" || rc=$?
  git --git-dir="$dir" update-ref -d "$ref" 2>/dev/null || true
  exit "$rc"
}

cmd_gh() {
  case "${1:-} ${2:-}" in
    "auth status" | "pr list" | "pr view" | "pr create" | "pr merge") ;;
    *) die "gh-Befehl nicht erlaubt" ;;
  esac
  prepare_credentials
  rc=0
  gh "$@" || rc=$?
  exit "$rc"
}

[ "$#" -ge 1 ] || die "Befehl fehlt (mirror-sync, push, gh)"
command="$1"
shift
case "$command" in
  mirror-sync) cmd_mirror_sync "$@" ;;
  push) cmd_push "$@" ;;
  gh) cmd_gh "$@" ;;
  *) die "unbekannter Befehl «$command»" ;;
esac
