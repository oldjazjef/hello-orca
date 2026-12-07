#!/bin/sh
# Entrypoint des Runner-Containers. Bewusst minimales POSIX-sh: Er macht nur drei Dinge und ist deshalb kein Anlass
# für eine eigene Build-Kette.
#   1. Die read-only gemounteten Logins des Hosts (/orca/host-login, u. a. gh) in ein beschreibbares $HOME kopieren.
#      Von Codex nur auth.json und config.toml, nicht den übrigen Zustand von ~/.codex.
#   2. Alle Repositories aus $ORCA_REPOSITORIES (JSON-Liste aus {alias, url, defaultBranch}) nach /project/<alias> klonen.
#   3. /tmp/orca-ready anlegen (der Host wertet das per Healthcheck als «running») und auf Jobs warten.
# Jobs laufen per `docker exec` vom Host (Worktrees unter /work).
set -eu

LOGIN_DIR=/orca/host-login
HOME="${HOME:-/home/runner}"
export HOME

# docker run --user <uid>:<gid> kann eine uid ohne passwd-Eintrag erzeugen; ssh bricht dann ab.
if ! getent passwd "$(id -u)" >/dev/null 2>&1; then
  echo "runner:x:$(id -u):$(id -g):runner:$HOME:/bin/sh" >>/etc/passwd
fi
mkdir -p "$HOME"

# --- 1. Logins übernehmen (nur Kopien im Container; das Original bleibt unverändert und read-only) ---------------------
# Claude: Zugangsdaten und Einstellungen, bewusst nicht der Verlauf (projects/, todos/ usw.).
if [ -d "$LOGIN_DIR/claude" ]; then
  mkdir -p "$HOME/.claude"
  for item in .credentials.json settings.json settings.local.json CLAUDE.md commands agents; do
    if [ -e "$LOGIN_DIR/claude/$item" ]; then
      cp -R "$LOGIN_DIR/claude/$item" "$HOME/.claude/$item"
    fi
  done
fi
[ -f "$LOGIN_DIR/claude.json" ] && cp "$LOGIN_DIR/claude.json" "$HOME/.claude.json"
# Codex: nur Login (auth.json) und Einstellungen (config.toml); CODEX_HOME bleibt der Standard ~/.codex.
if [ -d "$LOGIN_DIR/codex" ]; then
  mkdir -p "$HOME/.codex"
  for item in auth.json config.toml; do
    if [ -f "$LOGIN_DIR/codex/$item" ]; then
      cp "$LOGIN_DIR/codex/$item" "$HOME/.codex/$item"
      chmod 600 "$HOME/.codex/$item"
    fi
  done
fi
[ -f "$LOGIN_DIR/gitconfig" ] && cp "$LOGIN_DIR/gitconfig" "$HOME/.gitconfig"
if [ -f "$LOGIN_DIR/git-credentials" ]; then
  cp "$LOGIN_DIR/git-credentials" "$HOME/.git-credentials"
  chmod 600 "$HOME/.git-credentials"
fi
# GitHub CLI: Login für Pull Requests (gh pr create); das Original bleibt unverändert.
if [ -d "$LOGIN_DIR/gh" ]; then
  mkdir -p "$HOME/.config/gh"
  cp -R "$LOGIN_DIR/gh/." "$HOME/.config/gh/"
  chmod 700 "$HOME/.config/gh"
  find "$HOME/.config/gh" -type f -exec chmod 600 {} +
fi
if [ -d "$LOGIN_DIR/ssh" ]; then
  mkdir -p "$HOME/.ssh"
  cp -R "$LOGIN_DIR/ssh/." "$HOME/.ssh/"
  chmod 700 "$HOME/.ssh"
  find "$HOME/.ssh" -type f -exec chmod 600 {} +
fi
# Unbekannte Host-Schlüssel beim ersten Kontakt übernehmen, da im Container kein interaktives Nachfragen möglich ist.
GIT_SSH_COMMAND="${GIT_SSH_COMMAND:-ssh -o StrictHostKeyChecking=accept-new -o BatchMode=yes}"
export GIT_SSH_COMMAND
# Ist gh angemeldet, dient es auch als Git-Credential-Helper für github.com (Klonen privater Repositories und Push per
# HTTPS), z. B. unter Windows, wo ~/.git-credentials meist fehlt und der Credential Manager nicht mitkommt.
if [ -f "$HOME/.config/gh/hosts.yml" ] && gh auth status >/dev/null 2>&1; then
  gh auth setup-git >/dev/null 2>&1 || echo "orca-runner: Hinweis, gh auth setup-git ist fehlgeschlagen."
fi
git lfs install --skip-repo >/dev/null 2>&1 || echo "orca-runner: Hinweis, git-lfs ist nicht verfügbar (LFS-Dateien werden nicht geladen)."

# --- 2. Repositories klonen --------------------------------------------------------------------------------------------
# JSON wird mit node (im Image vorhanden) geprüft und in Tab-getrennte Zeilen umgewandelt; sh sieht nur validierte Werte.
node -e '
const repos = JSON.parse(process.env.ORCA_REPOSITORIES || "[]");
if (!Array.isArray(repos)) { console.error("ORCA_REPOSITORIES muss eine Liste sein"); process.exit(2); }
for (const r of repos) {
  const ok = r !== null && typeof r === "object"
    && typeof r.alias === "string" && /^[a-z0-9][a-z0-9-]{0,62}$/.test(r.alias)
    && typeof r.url === "string" && r.url !== "" && !r.url.startsWith("-") && !/\s/.test(r.url)
    && typeof r.defaultBranch === "string" && r.defaultBranch !== "" && !r.defaultBranch.startsWith("-");
  if (!ok) { console.error("Ungültiger Repository-Eintrag: " + JSON.stringify(r)); process.exit(2); }
  console.log([r.alias, r.url, r.defaultBranch].join("\t"));
}' >/tmp/orca-repositories.tsv

TAB="$(printf '\t')"
while IFS="$TAB" read -r alias url branch; do
  if [ -d "/project/$alias/.git" ]; then
    echo "orca-runner: /project/$alias existiert bereits, wird übersprungen."
  else
    echo "orca-runner: klone $url ($branch) nach /project/$alias"
    git clone --branch "$branch" -- "$url" "/project/$alias"
  fi
done </tmp/orca-repositories.tsv

# --- 3. Bereit melden und auf Jobs warten ------------------------------------------------------------------------------
touch /tmp/orca-ready
echo "orca-runner: bereit."
exec sleep infinity
