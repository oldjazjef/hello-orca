# Sicherheit

## Lücke melden

Bitte melde Sicherheitslücken **nicht** als öffentliches Issue, Pull Request oder Diskussion.

Nutze stattdessen die vertrauliche Meldung von GitHub: **Security → Report a vulnerability** in diesem Repository. Beschreibe kurz, was betroffen ist, wie es sich zeigt und welche Version (Release-Tag oder Commit) du verwendest. Du bekommst eine Rückmeldung, sobald die Meldung gelesen wurde.

## Unterstützte Versionen

Sicherheitskorrekturen gibt es nur für den aktuellen Stand von `main` und das neueste Release.

## Hinweise für den Betrieb

- Der Server gehört hinter HTTPS (Caddy im Release-Bundle oder Coolify). Eine frisch installierte, öffentlich erreichbare Instanz mit `ORCA_SETUP_TOKEN` schützen, bis die Einrichtung abgeschlossen ist.
- Agents laufen in Runner-Containern auf den Hosts der Mitglieder. Das Plugin «Netzwerk» begrenzt ihren Netzzugang standardmässig auf eine Allowlist; Details und Grenzen stehen in [apps/host/README.md](apps/host/README.md).
- Zugangsdaten (Admin-Notizen, `.env`) nie einchecken; `.gitignore` schliesst `.env` und `*.local.txt` aus.
