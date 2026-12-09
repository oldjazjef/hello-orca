# Harness und Plugins

Das Harness ist alles, was hello-orca um den Agent legt: Werkzeuge im Runner, Umgebung, Prüfungen, Grenzen. Es besteht aus Plugins. Sie werden je Projekt unter **Einstellungen → Harness** (nur Owner und Admins) ein- und ausgeschaltet und eingestellt. Ohne gespeicherte Einstellung gilt der Standard des Plugins. Der Server löst die Plugins beim Start eines Jobs zu einem `JobHarness` auf; der Host kennt nur dieses, nicht die Plugins.

| Plugin | Standard | Wirkung |
| --- | --- | --- |
| Ablage (`scratchpad`) | an | Reiter «Ablage», MCP-Werkzeuge `file_*`. Aus: Reiter weg, Werkzeuge weg, Zugriff über den Host wird mit 403 abgewiesen. Die Daten bleiben erhalten. |
| Board (`board`) | an | Reiter «Board», Werkzeuge `board_*`. Verhalten wie bei der Ablage. |
| Runner-Browser (`browser`) | an | Playwright-MCP im Runner. |
| Eigene MCP-Server (`mcp-servers`) | aus | Zusätzliche MCP-Server je Projekt; `${NAME}` wird durch Projektvariablen ersetzt. |
| Variablen und Geheimnisse (`environment`) | aus | Umgebungsvariablen für alle Jobs. Geheimnisse sind in der Oberfläche nur schreibbar, der Host maskiert sie in der Ausgabe. |
| Prüfbefehl (`verify`) | aus | Läuft vor dem PR in jedem geänderten Repository. Bei Rot bis zu N Reparaturrunden; danach scheitert der Job oder der PR trägt eine Warnung. |
| Sitzung fortsetzen (`session`) | an | Nachfragen und erneute Versuche setzen die Claude-Sitzung fort. |
| Geplante Jobs (`schedule`) | aus | Stündlich, täglich oder wöchentlich, in der gewählten Zeitzone. Ein neuer Eintrag startet nicht sofort. |
| Projektgedächtnis (`memory`) | aus | Notizen, die in jeden Prompt kommen; der Koordinator pflegt sie mit `memory_write`. |
| Verbrauch und Kosten (`usage`) | an | Tokens und Kosten je Job im Thread; optional eine Obergrenze je Job (Claude). |
| Netzwerk (`network`) | an | Allowlist für den Netzwerkzugang der Runner: eingebaute Liste (Anthropic, OpenAI, Paketquellen, GitHub lesend) plus eigene Hosts (`api.example.com` oder `*.example.com`). Erzwungen vom Host über ein internes Docker-Netzwerk und einen Egress-Proxy; WebFetch und Browser erreichen nur erlaubte Hosts, die Websuche (serverseitig bei Anthropic) funktioniert weiter. Blockierte Hosts stehen am Ende der Jobausgabe. Gilt ab dem nächsten Start des Runners. Aus: offenes Netz. |
| Sandbox-Grenzen (`sandbox`) | aus | CPU, Arbeitsspeicher, Prozesse je Runner; wirken auch auf laufende Runner. |

## Grenzen und offene Punkte

- **Geheimnisse sind in der Datenbank mit AES-256-GCM verschlüsselt.** Den Schlüssel liefert `ORCA_SECRET_KEY` (32 Byte, base64, z. B. `openssl rand -base64 32`); ohne Angabe legt der Server `secret.key` im Datenordner an. Der Schlüssel gehört in dieselbe Sicherung wie die Datenbank: ohne ihn sind die Geheimnisse nicht lesbar. Alte Klartextwerte werden beim Start verschlüsselt. Auf dem Host und im Runner liegen die Werte weiterhin im Klartext (Umgebungsvariablen), in der Ausgabe werden sie maskiert.
- **Sitzung fortsetzen gilt nur für Claude.** Codex startet immer neu. Fehlt die Sitzungsdatei auf dem Host, startet der Job ebenfalls neu.
- **Die Sandbox begrenzt keine Netzwerkzugriffe;** das übernimmt das Plugin «Netzwerk». Dessen Allowlist schützt nicht vor Abfluss an erlaubte Hosts (z. B. Anthropic, GitHub oder ein freigegebener Host), und der Tunnel wird nicht entschlüsselt.
- **Kosten meldet nur Claude.** Codex liefert nur Tokens.
- **Hosts müssen aktualisiert werden.** Das Host-Protokoll steht jetzt auf Version 12 (Netzwerkrichtlinie im `startRunner`).
