#!/bin/sh
# Entrypoint des Runner-Containers (Container des Agents). Bewusst minimales POSIX-sh: Er macht nur drei Dinge und ist
# deshalb kein Anlass für eine eigene Build-Kette.
#   1. Die read-only gemounteten CLI-Logins des Hosts (/orca/host-login: nur Claude und Codex) in ein beschreibbares $HOME
#      kopieren. Von Codex nur auth.json und config.toml, nicht den übrigen Zustand von ~/.codex.
#   2. Alle Repositories aus $ORCA_REPOSITORIES (JSON-Liste aus {alias, defaultBranch}) aus dem Mirror /orca/mirror/<alias>.git
#      (read-only, vom Git-Sidecar `orca-git` mit den Zugangsdaten des Hosts angelegt) nach /project/<alias> klonen.
#   3. /tmp/orca-ready anlegen (der Host wertet das per Healthcheck als «running») und auf Jobs warten.
# Dieser Container hat keine Git-, SSH- oder GitHub-Zugangsdaten und braucht keine: Alles, was ein Netzwerk-Login braucht
# (Klonen, Fetch, Push, gh), läuft im Sidecar. Jobs laufen per `docker exec` vom Host (Worktrees unter /work).
set -eu

LOGIN_DIR=/orca/host-login
MIRROR_DIR=/orca/mirror
HOME="${HOME:-/home/runner}"
export HOME

# docker run --user <uid>:<gid> kann eine uid ohne passwd-Eintrag erzeugen. /etc/passwd ist nicht beschreibbar; der Host
# mountet in diesem Fall eine ergänzte passwd-Datei read-only darüber. Der Agent braucht hier ohnehin kein ssh.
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

# --- 2. Repositories aus dem Mirror klonen ----------------------------------------------------------------------------
# JSON wird mit node (im Image vorhanden) geprüft und in Tab-getrennte Zeilen umgewandelt; sh sieht nur validierte Werte.
node -e '
const repos = JSON.parse(process.env.ORCA_REPOSITORIES || "[]");
if (!Array.isArray(repos)) { console.error("ORCA_REPOSITORIES muss eine Liste sein"); process.exit(2); }
for (const r of repos) {
  const ok = r !== null && typeof r === "object"
    && typeof r.alias === "string" && /^[a-z0-9][a-z0-9-]{0,62}$/.test(r.alias)
    && typeof r.defaultBranch === "string" && r.defaultBranch !== "" && !r.defaultBranch.startsWith("-");
  if (!ok) { console.error("Ungültiger Repository-Eintrag: " + JSON.stringify(r)); process.exit(2); }
  console.log([r.alias, r.defaultBranch].join("\t"));
}' >/tmp/orca-repositories.tsv

TAB="$(printf '\t')"
while IFS="$TAB" read -r alias branch; do
  if [ -d "/project/$alias/.git" ]; then
    echo "orca-runner: /project/$alias existiert bereits, wird übersprungen."
  else
    echo "orca-runner: klone «$alias» ($branch) aus dem Mirror nach /project/$alias"
    # Kein Hardlink (anderes Volume, Mirror read-only); die Zugangsdaten des Hosts sind hier nicht nötig.
    git clone --no-hardlinks --branch "$branch" -- "$MIRROR_DIR/$alias.git" "/project/$alias"
  fi
done </tmp/orca-repositories.tsv

# --- 3. Bereit melden und auf Jobs warten ------------------------------------------------------------------------------
touch /tmp/orca-ready
echo "orca-runner: bereit."
exec sleep infinity
