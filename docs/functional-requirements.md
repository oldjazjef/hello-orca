# hello-orca – Funktionale Anforderungen

Version 0.4 · Stand 2026-12-05 · Status: Entwurf

**Änderungen in 0.4:** Mobile-App (Flutter) als letzte Phase ergänzt (Abschnitt 4.16).

**Änderungen in 0.3:** Offene Fragen entschieden (Abschnitt 7): Runner-Policy, Container-Pflicht, PostgreSQL, Koordinator-Freigabe, Gäste, Agent-Kontext, HA-Fähigkeit, freie Capabilities.

**Änderungen in 0.2:** Self-hosted Betriebsmodell. Der hello-orca-Server läuft als Docker-Container auf einer beliebigen Maschine oder einem VPS, alle anderen Maschinen treten bei (neuer Abschnitt 4.1). Anpassungen an Auth, Repo-Zugriff, Hosts, Einladungen, MVP und offenen Fragen.

## 1. Zweck

hello-orca (kurz **hello-orca**) ist eine Webapplikation, in der Menschen und KI-Agents (Claude Code CLI, Codex CLI) in einem gemeinsamen Chat an Projekten mit gemeinsamen Git-Repositories zusammenarbeiten. Die Agents laufen in **Runnern** auf den Maschinen der Benutzer. Jeder Benutzer bringt seine eigene Maschine und seine eigenen CLI-Logins ein.

hello-orca ist **self-hosted**. Es gibt keinen zentralen Cloud-Dienst. Die **Server-Instanz** (Webapp, Chat, Datenhaltung) läuft als **Docker-Container** und kann damit auf einer beliebigen Maschine betrieben werden: auf dem eigenen Rechner, einem Heimserver oder einem VPS. Alle anderen Maschinen treten dieser Instanz bei. Läuft der Server auf einer Maschine mit CLI-Logins, kann diese zusätzlich als Host Runner betreiben. Auf einem VPS läuft typischerweise nur der Server.

## 2. Begriffe

| Begriff | Bedeutung |
|---|---|
| **Instanz** | Eine laufende hello-orca-Installation (Server). Enthält alle Daten (Benutzer, Workspaces, Chat, Jobs). |
| **Server-Maschine** | Die Maschine bzw. der VPS, auf der der hello-orca-Server-Container läuft. Kann optional zusätzlich ein Host sein. |
| **Instanz-Admin** | Benutzer, der die Instanz eingerichtet hat bzw. betreibt. |
| **Workspace** | Oberste fachliche Einheit innerhalb einer Instanz. Enthält Mitglieder, Hosts, Team-Vorlagen und Projekte. Alle Daten sind auf einen Workspace gescoped. |
| **Projekt** | Arbeitseinheit innerhalb eines Workspaces mit eigenen Repositories, Teams, Chat und Jobs. |
| **Repository** | Git-Repository, das einem Projekt zugeordnet ist (1 Projekt : n Repositories). |
| **Host** | Maschine eines Benutzers, auf der der hello-orca-Host-Daemon läuft. Ein Host gehört genau einem Benutzer. |
| **Runner** | Isolierte Ausführungsumgebung (z. B. Container), die ein Host **pro Projekt** startet. Führt Jobs aus. |
| **Capability** | Fähigkeit eines Hosts/Runners, z. B. `claude`, `codex`, `gpu`. |
| **Team** | Gruppe von Agents mit gemeinsamem Prompt (Aufgabe, Ziel, Beschreibung, Arbeitsweise), z. B. „Code“ oder „Grafiken“. |
| **Team-Vorlage** | Wiederverwendbare Team-Definition auf Workspace-Ebene, die in Projekten instanziiert wird. |
| **Agent** | KI-Rolle innerhalb eines Teams, die ein bestimmtes Tool (CLI) nutzt. |
| **Koordinator** | Spezieller Agent pro Projekt, der Aufgaben zerlegt und an Teams verteilt. |
| **Job** | Konkreter Auftrag an einen Agent, ausgeführt auf einem Runner, mit eigenem Branch. |
| **Change Set** | Zusammengehörige Änderungen eines Jobs über ein oder mehrere Repositories (je ein PR). |

## 3. Rollen

| Rolle | Ebene | Rechte (Kurzfassung) |
|---|---|---|
| **Instanz-Admin** | Instanz | Server betreiben und konfigurieren, Benutzer der Instanz verwalten, Backups, Updates. |
| **Owner** | Workspace | Alles, inkl. Workspace löschen, Rollen vergeben. |
| **Admin** | Workspace | Mitglieder, Projekte, Team-Vorlagen und Repositories verwalten. |
| **Member** | Workspace / Projekt | Chatten, Jobs auslösen, eigene Hosts und Runner bereitstellen, PRs freigeben (sofern erlaubt). |
| **Gast** | Projekt | Chat lesen und schreiben, keine Hosts. Jobs nur auf Runnern, deren Policy `alle im Projekt` (inkl. Gäste) oder `mit Freigabe` erlaubt. |

Jede Anforderung unten hat eine Priorität: **M** = Must (MVP), **S** = Should, **C** = Could.

## 4. Funktionale Anforderungen

### 4.1 Server-Instanz & Beitritt

| ID | Anforderung | Prio |
|---|---|---|
| FR-SRV-01 | hello-orca besteht aus zwei Komponenten: dem **Server** (Docker-Image, z. B. `ghcr.io/…/orca-server`) und dem **Host-Daemon** (`orca-host`, auf den Maschinen der Benutzer). | M |
| FR-SRV-01a | Der Server wird mit einer mitgelieferten `docker-compose.yml` gestartet (`docker compose up -d`). Er läuft identisch auf Linux, macOS, Windows (Docker Desktop) und auf einem VPS. | M |
| FR-SRV-01b | Die Konfiguration erfolgt über Umgebungsvariablen bzw. eine `.env`-Datei (u. a. öffentliche URL, TLS-Modus, Admin-E-Mail). Alle Optionen sind dokumentiert. | M |
| FR-SRV-01c | Alle persistenten Daten liegen in Docker-Volumes (Datenbank, hochgeladene Artefakte, Konfiguration). Ein Neustart oder Update des Containers verliert keine Daten. | M |
| FR-SRV-01e | Als Datenbank dient **PostgreSQL**, als eigener Service in der mitgelieferten Compose-Datei. Optional ist eine externe PostgreSQL-Instanz konfigurierbar. | M |
| FR-SRV-01d | Der Server-Container stellt einen Health-Endpoint bereit (für Docker-Healthcheck bzw. Monitoring). | S |
| FR-SRV-02 | Beim ersten Aufruf der Weboberfläche führt ein Setup-Assistent durch: Instanz-Name, Instanz-Admin-Konto, Bestätigung der öffentlichen Adresse und erster Workspace. | M |
| FR-SRV-03 | Der Server-Container führt **keine** Agents bzw. CLIs aus. Soll die Server-Maschine auch Runner betreiben, wird dort zusätzlich `orca-host` installiert und wie jeder andere Host verbunden. Die Compose-Datei kann diesen Host optional als zweiten Service mitbringen. | M |
| FR-SRV-04 | Alle Daten der Instanz (Benutzer, Workspaces, Chat, Jobs, Audit-Log) werden ausschliesslich auf der Server-Maschine in den Volumes gespeichert. | M |
| FR-SRV-04b | Der Server läuft als Single-Instanz, wird aber **HA-fähig** gebaut: kein fachlicher Zustand nur im Arbeitsspeicher. Chat-Events laufen über einen austauschbaren Pub/Sub-Mechanismus (z. B. PostgreSQL LISTEN/NOTIFY), sodass später mehrere Replikas möglich sind. | S |
| FR-SRV-05 | **Erreichbarkeit:** Die Instanz kann erreichbar gemacht werden über eine eigene Domain (typisch auf dem VPS), nur im lokalen Netz, über ein privates Netzwerk (z. B. Tailscale/WireGuard) oder über einen Tunnel (z. B. Cloudflare Tunnel, für Heimrechner ohne Portfreigabe). Für jede Variante gibt es ein dokumentiertes Compose-Beispiel. | M |
| FR-SRV-06 | Die Instanz ist ausschliesslich über TLS erreichbar. Bei eigener Domain bezieht ein mitgelieferter Reverse-Proxy (z. B. Caddy) automatisch ein Zertifikat. Alternativ kann ein bestehender Reverse-Proxy verwendet werden. Im lokalen bzw. privaten Netz ist ein selbstsigniertes Zertifikat mit Fingerprint-Bestätigung beim Beitritt zulässig. | M |
| FR-SRV-07 | **Beitritt:** Ein Einladungslink enthält die Adresse der Instanz und einen einmaligen Token. Über den Link können Benutzer im Browser ein Konto anlegen bzw. sich anmelden und mit `orca-host join <link>` ihre Maschine als Host verbinden. | M |
| FR-SRV-08 | Hosts verbinden sich **ausgehend** zur Instanz. Ausser auf der Server-Maschine bzw. dem VPS müssen keine Ports geöffnet werden. | M |
| FR-SRV-09 | **Ausfall der Server-Maschine:** Ist die Instanz nicht erreichbar, zeigen Hosts das an und versuchen automatisch, sich neu zu verbinden. Laufende Jobs dürfen lokal zu Ende laufen. Ihr Output wird gepuffert und nach dem Reconnect nachgeliefert. | M |
| FR-SRV-10 | Ein Benutzer bzw. eine Maschine kann gleichzeitig mehreren Instanzen beigetreten sein (z. B. eigene Instanz und Instanz eines Freundes). | S |
| FR-SRV-11 | Der Instanz-Admin kann Backups der Volumes erstellen und wiederherstellen (manuell per Befehl und zeitgesteuert). | S |
| FR-SRV-12 | **Umzug:** Eine Instanz kann per Backup von einer Maschine auf eine andere migriert werden (z. B. vom eigenen Rechner auf einen VPS). Beigetretene Hosts werden auf die neue Adresse umgeleitet, ohne neu registriert werden zu müssen. | S |
| FR-SRV-13 | Updates des Servers erfolgen über ein neues Image-Tag (`docker compose pull && docker compose up -d`). Datenbank-Migrationen laufen beim Start automatisch. Die Weboberfläche zeigt verfügbare Updates an. Hosts mit inkompatibler Version werden mit klarem Hinweis abgewiesen. | S |
| FR-SRV-14 | Der Instanz-Admin kann die Registrierung neuer Benutzer auf „nur mit Einladung“ beschränken (Default). | M |

### 4.2 Benutzer & Authentifizierung

| ID | Anforderung | Prio |
|---|---|---|
| FR-AUTH-01 | Benutzer können sich mit lokalem Konto der Instanz (E-Mail bzw. Benutzername und Passwort oder Passkey) registrieren und anmelden. Funktioniert ohne externe Dienste. | M |
| FR-AUTH-02 | Benutzer haben ein Profil mit Name, Avatar und verknüpftem Git-Account. | M |
| FR-AUTH-03 | Benutzer können sich abmelden und alle aktiven Sessions beenden. | S |
| FR-AUTH-04 | Optional kann der Instanz-Admin GitHub-OAuth (bzw. weitere Provider) als Login konfigurieren, mit eigener OAuth-App der Instanz. | S |
| FR-AUTH-05 | Benutzerkonten gelten pro Instanz. Ein Benutzer, der mehreren Instanzen beitritt, hat dort je ein eigenes Konto. | M |

### 4.3 Workspaces & Mitgliedschaft

| ID | Anforderung | Prio |
|---|---|---|
| FR-WS-01 | Ein Benutzer kann Workspaces erstellen und wird deren Owner. | M |
| FR-WS-02 | Owner/Admins können Benutzer per Einladungslink einladen (siehe FR-SRV-07). Ist der Benutzer noch nicht auf der Instanz, legt er dabei ein Konto an. | M |
| FR-WS-03 | Benutzer können einem Workspace über eine Einladung beitreten. | M |
| FR-WS-04 | Owner/Admins können Rollen ändern und Mitglieder entfernen. Beim Entfernen werden deren Runner im Workspace gestoppt. | M |
| FR-WS-05 | Ein Benutzer kann Mitglied mehrerer Workspaces sein und zwischen ihnen wechseln. | M |
| FR-WS-06 | Benutzer können einen Workspace verlassen. | S |
| FR-WS-07 | Owner können einen Workspace archivieren oder löschen. | S |

### 4.4 Projekte

| ID | Anforderung | Prio |
|---|---|---|
| FR-PRJ-01 | Admins/Members können innerhalb eines Workspaces Projekte erstellen (Name, Beschreibung). | M |
| FR-PRJ-02 | Jedes Projekt hat einen eigenen Chat-Kanal, eigene Teams, Jobs und Runner. | M |
| FR-PRJ-03 | Der Zugriff auf ein Projekt kann auf bestimmte Mitglieder oder Gäste eingeschränkt werden. | S |
| FR-PRJ-04 | Projekte können archiviert werden. Dabei werden alle Runner gestoppt, der Chat bleibt lesbar. | S |

### 4.5 Repositories

| ID | Anforderung | Prio |
|---|---|---|
| FR-REPO-01 | Einem Projekt können ein oder mehrere Git-Repositories zugeordnet werden (URL, Default-Branch). | M |
| FR-REPO-02 | Jedes Repository erhält eine Rolle bzw. einen Alias (z. B. `game-client`, `assets`), der als Ordnername im Runner verwendet wird. | M |
| FR-REPO-03 | Der Repo-Zugriff erfolgt standardmässig über die Git-Credentials des Runner-Besitzers auf seinem Host. Commits sind so dem Besitzer zugeordnet und die Instanz speichert keine Repo-Secrets. Die Zugangsdaten (SSH-Schlüssel, `.git-credentials`, gh-Login) sieht nur ein kurzlebiger Git-Sidecar-Container des Hosts, nie der Container des Agents; Klonen, Fetch, Push und `gh` laufen dort (siehe `apps/host/README.md`). Repositories hinzufügen oder entfernen dürfen nur Owner und Admins. | M |
| FR-REPO-03b | Optional kann ein Workspace eine GitHub App hinterlegen. Die Instanz gibt Runnern dann nur kurzlebige, auf das Repo beschränkte Tokens. | S |
| FR-REPO-04 | Pro Repository kann festgelegt werden, welche Teams schreiben dürfen (Datei- bzw. Repo-Ownership). | S |
| FR-REPO-05 | Pro Repository und Pfad kann Git LFS als erforderlich markiert werden (z. B. für Grafiken). | S |
| FR-REPO-06 | Neben GitHub werden weitere Provider (GitLab, Gitea) unterstützt. | C |

### 4.6 Hosts

| ID | Anforderung | Prio |
|---|---|---|
| FR-HOST-01 | Ein Benutzer kann im Web-UI einen Registrierungs-Token für einen Workspace erzeugen. | M |
| FR-HOST-02 | Der Host registriert sich mit diesem Token bzw. Einladungslink (`orca-host join …`) und baut eine **ausgehende**, dauerhafte Verbindung zur Instanz auf (siehe FR-SRV-08). Auch auf der Server-Maschine ist ein Host ein separater Prozess (FR-SRV-03). | M |
| FR-HOST-03a | Auf jedem Host ist Docker Voraussetzung. `orca-host` prüft das beim Beitritt und meldet fehlende Voraussetzungen verständlich. | M |
| FR-HOST-03 | Der Host meldet beim Verbinden seine Capabilities, Ressourcen und die Versionen der CLIs. `claude` und `codex` erkennt er automatisch. | M |
| FR-HOST-03b | Capabilities sind **frei definierbar**: Der Host-Besitzer kann eigene Capabilities melden (z. B. `gpu`, `comfyui`, `unity`). Agents können beliebige Capabilities als Voraussetzung verlangen; das Scheduling matcht rein über diese Namen. | M |
| FR-HOST-04 | hello-orca zeigt pro Host den Status (online, offline, ausgelastet) und den Besitzer an. | M |
| FR-HOST-05 | Der Besitzer legt das Maximum gleichzeitiger Runner und Jobs auf seinem Host fest. | M |
| FR-HOST-06 | Der Besitzer kann den Host jederzeit pausieren, entfernen oder den Token widerrufen. | M |
| FR-HOST-07 | Ein Host kann für mehrere Workspaces freigegeben werden, mit einem eigenen Token pro Workspace. | S |
| FR-HOST-08 | CLI-Logins (Claude, Codex) bleiben auf dem Host und werden nie an hello-orca übertragen. | M |
| FR-HOST-09 | Anmeldestatus je Host und Anbieter (Claude, Codex, GitHub) im Web-UI: angemeldet, läuft bald ab, abgelaufen, fehlt. Der Besitzer kann sich direkt aus hello-orca anmelden bzw. erneuern (Link und Gerätecode des Anbieters, bei Claude Code zurück einfügen), ohne Terminal; die Zugangsdaten entstehen und bleiben auf dem Host. Logins gehen vor jedem Job frisch in den Runner. Weist der Anbieter eine CLI ab, wartet der Job (gleiche Nummer) auf die neue Anmeldung statt fehlzuschlagen und verbraucht keinen Reparaturversuch. | M |

### 4.7 Runner

| ID | Anforderung | Prio |
|---|---|---|
| FR-RUN-01 | Ein Benutzer kann in einem Projekt einen Runner auf einem seiner Hosts starten („Runner hochfahren“). | M |
| FR-RUN-02 | Der Host startet den Runner **zwingend als eigenen Docker-Container** pro Projekt und klont alle Repositories des Projekts nebeneinander in den Projektordner. | M |
| FR-RUN-03 | Die CLI-Logins des Hosts werden dem Runner read-only zur Verfügung gestellt. | M |
| FR-RUN-04 | Der Runner meldet sich beim Projekt an und übernimmt die Capabilities des Hosts. | M |
| FR-RUN-05 | Der Besitzer legt **pro Runner** eine Nutzungs-Policy fest: `nur eigene Jobs`, `mit Freigabe durch Besitzer` oder `alle im Projekt`. Default: `nur eigene Jobs`. Die Policy ist jederzeit änderbar und im Projekt für alle sichtbar. | M |
| FR-RUN-06 | Runner senden Heartbeats. Fällt ein Runner aus, gilt er als offline und seine laufenden Jobs werden neu eingeplant. | M |
| FR-RUN-07 | Runner können manuell gestoppt werden. Nach einer konfigurierbaren Idle-Zeit stoppt sie der Host automatisch. | S |
| FR-RUN-08 | Pro Projekt können mehrere Runner (auch auf verschiedenen Hosts) gleichzeitig aktiv sein. | S |
| FR-RUN-09 | Erreicht eine CLI ihr Nutzungslimit, meldet der Runner das samt Rücksetzzeit (Claude: `rate_limit_event`, Codex: «try again at …»). Der Job schlägt nicht fehl, sondern wartet mit derselben Nummer in der Queue («Wartet auf Nutzungsvolumen»); die Capability ist auf diesem Host bis zur Rücksetzung gesperrt (ohne Zeitangabe 30 Minuten), andere Capabilities laufen weiter. Danach startet der Server die wartenden Jobs selbst. | S |

### 4.8 Teams & Agents

| ID | Anforderung | Prio |
|---|---|---|
| FR-TEAM-01 | Admins können auf Workspace-Ebene Team-Vorlagen definieren: Name, Prompt (Aufgabe, Ziel, Beschreibung, Arbeitsweise) und Agents. | M |
| FR-TEAM-02 | Pro Agent werden definiert: Name, Rolle bzw. Prompt-Ergänzung, benötigte Capability (`claude` / `codex`), erlaubte Repositories und Pfade, optional das Modell der CLI (leer = Standard der CLI). | M |
| FR-TEAM-03 | Team-Vorlagen können in einem Projekt instanziiert und dort projektspezifisch angepasst werden. | M |
| FR-TEAM-04 | Teams können auch direkt im Projekt ohne Vorlage angelegt werden. | S |
| FR-TEAM-05 | Teams und Agents sind im Chat per @mention ansprechbar (z. B. `@grafik`, `@code-reviewer`). | M |
| FR-TEAM-06 | Änderungen an Vorlagen können optional in bestehende Projekt-Instanzen übernommen werden. | C |

### 4.9 Koordinator

| ID | Anforderung | Prio |
|---|---|---|
| FR-KOOR-01 | Jedes Projekt hat einen Koordinator-Agent. | S |
| FR-KOOR-02 | Der Koordinator nimmt Aufgaben aus dem Chat entgegen, zerlegt sie in Teilaufgaben und erstellt Jobs für die passenden Teams. | S |
| FR-KOOR-03 | Vor der Ausführung zeigt der Koordinator den Plan im Chat. Ob ein Mensch ihn freigeben muss, ist **pro Projekt einstellbar**. Default: Freigabe erforderlich. | S |
| FR-KOOR-04 | Menschen können den Koordinator jederzeit übersteuern: Jobs ändern, stoppen oder umverteilen. | S |
| FR-KOOR-05 | Der Koordinator fasst den Fortschritt im Chat zusammen und meldet, wann ein Change Set bereit zum Review ist. | C |

### 4.10 Jobs

| ID | Anforderung | Prio |
|---|---|---|
| FR-JOB-01 | Ein Job wird erstellt durch einen Menschen (Chat bzw. UI), den Koordinator oder einen Agent (Anfrage an ein anderes Team). | M |
| FR-JOB-02 | Ein Job enthält: Ziel-Agent, Auftrag, betroffene Repositories, Ersteller und Priorität. | M |
| FR-JOB-03 | **Scheduling:** Ein Job wird einem Runner zugewiesen, der online ist, die benötigte Capability hat, freie Kapazität besitzt und dessen Policy den Ersteller zulässt. | M |
| FR-JOB-04 | Ist kein passender Runner verfügbar, bleibt der Job in der Queue und der Chat meldet den Grund (z. B. „Kein Codex-Runner verfügbar“). | M |
| FR-JOB-05 | Der Runner legt pro betroffenem Repository einen Worktree mit einheitlichem Branch-Namen an (z. B. `orca/job-142`) und startet die CLI headless (`claude -p` bzw. `codex exec`) mit Team-Prompt, Agent-Prompt und Auftrag. | M |
| FR-JOB-06 | Der Output der CLI wird live in den Chat bzw. die Job-Ansicht gestreamt. | M |
| FR-JOB-07 | Job-Status: `queued`, `assigned`, `running`, `waiting_for_input`, `succeeded`, `failed`, `cancelled`. | M |
| FR-JOB-08 | Ersteller, Runner-Besitzer und Admins können laufende Jobs abbrechen. | M |
| FR-JOB-09 | Jobs haben ein konfigurierbares Zeit- und Rundenlimit, um Endlosschleifen zu verhindern. | M |
| FR-JOB-10 | Fehlgeschlagene Jobs können erneut gestartet werden. | S |
| FR-JOB-11 | Im Chat und in der Job-Ansicht ist sichtbar, auf wessen Host bzw. Runner ein Job läuft. | M |
| FR-JOB-12 | Jobs können voneinander abhängen. Ein Job startet erst, wenn seine Vorgänger erfolgreich abgeschlossen sind (z. B. Asset vor Code). | S |

### 4.11 Agent-Kommunikation (Runner-MCP)

| ID | Anforderung | Prio |
|---|---|---|
| FR-MCP-01 | Jeder Runner stellt der CLI einen lokalen MCP-Server mit hello-orca-Tools bereit. | M |
| FR-MCP-02 | Tool `post_message`: Der Agent schreibt eine Nachricht in den Projekt-Chat. | M |
| FR-MCP-02b | Tool `post_image`: Der Agent zeigt ein Bild aus einer Datei (PNG, JPEG, GIF, WebP, höchstens 4 MB), z. B. einen Screenshot, mit optionaler Bildunterschrift im Thread. Der Typ wird an den Magic Bytes geprüft. | S |
| FR-MCP-03 | Tool `ask_human`: Der Agent stellt eine Frage und wartet auf eine Antwort (Job-Status `waiting_for_input`). | M |
| FR-MCP-04 | Tool `request_job`: Der Agent beauftragt ein anderes Team (z. B. Code-Agent bestellt ein Sprite bei Team Grafik). | S |
| FR-MCP-04b | **Kontext:** Ein Agent erhält beim Job-Start automatisch nur den eigenen Job-Thread (inkl. Auftrag und Team- bzw. Agent-Prompt), nicht den ganzen Projekt-Chat. | M |
| FR-MCP-05 | Tool `read_messages`: Der Agent kann bei Bedarf weiteren Chat-Verlauf des Projekts abrufen (gefiltert, z. B. nach Thread, Zeitraum oder Erwähnung). | M |
| FR-MCP-06 | Tool `report_artifact`: Der Agent meldet erzeugte Dateien (Pfad, Typ). hello-orca zeigt sie im Chat mit Vorschau an. | S |

### 4.12 Chat

| ID | Anforderung | Prio |
|---|---|---|
| FR-CHAT-01 | Jedes Projekt hat einen Echtzeit-Chat, in dem Menschen und Agents schreiben. | M |
| FR-CHAT-02 | Nachrichten sind typisiert: `human`, `agent`, `job_status`, `system`. Agents sind visuell klar von Menschen unterscheidbar. | M |
| FR-CHAT-03 | @mentions für Menschen, Teams und Agents. Ein @mention an ein Team bzw. einen Agent kann einen Job auslösen (je nach Rechten des Absenders). | M |
| FR-CHAT-04 | Threads: Jeder Job hat einen eigenen Thread mit Output und Diskussion. | M |
| FR-CHAT-05 | Anzeige von Bildern bzw. Artefakten inline (z. B. generierte Grafiken). | S |
| FR-CHAT-06 | Anzeige verknüpfter PRs und Change Sets mit Status (offen, gemergt, Konflikt). | S |
| FR-CHAT-07 | Suche im Chat-Verlauf eines Projekts. | C |
| FR-CHAT-08 | Präsenz-Anzeige: wer online ist (Menschen) und welche Runner aktiv sind. | S |

### 4.13 Change Sets & Merge

| ID | Anforderung | Prio |
|---|---|---|
| FR-MERGE-01 | Nach erfolgreichem Job pusht der Runner die Branches und hello-orca erstellt pro geändertem Repository einen PR. Repos ohne Änderungen erhalten keinen PR. | M |
| FR-MERGE-01a | Ein PR pro Plan bzw. Feature: Alle Aufträge eines Plans, abhängige Aufträge (`request_job` mit `dependsOnCurrent`), Folgeaufträge (Erwähnung eines Agents oder Teams im Thread eines Jobs) und erneute Versuche veröffentlichen auf denselben Branch und aktualisieren dessen offenen PR. Ein Job ohne eigene Commits (z. B. reine Prüfung) pusht nicht und öffnet keinen PR. Ein Change Set gibt es je PR: Das neueste ersetzt offene ältere. | M |
| FR-MERGE-02 | PRs eines Jobs werden als **Change Set** verknüpft und gemeinsam angezeigt. | M |
| FR-MERGE-03 | Ein Change Set wird nur durch einen berechtigten Menschen freigegeben und gemergt, optional mit vorgelagertem Review durch einen Agent. | M |
| FR-MERGE-04 | Ein Change Set wird ganz oder gar nicht gemergt. Bei Abhängigkeiten gilt eine definierte Reihenfolge (z. B. `assets` vor `game-client`). | S |
| FR-MERGE-05 | Bei Merge-Konflikten kann ein Agent-Job zur Konfliktlösung gestartet werden. | C |

### 4.14 Benachrichtigungen

| ID | Anforderung | Prio |
|---|---|---|
| FR-NOTI-01 | Benutzer erhalten Benachrichtigungen bei @mentions, `ask_human`-Fragen an sie und freizugebenden Change Sets. | S |
| FR-NOTI-02 | Runner-Besitzer werden benachrichtigt, wenn Jobs auf ihrem Runner eine Freigabe benötigen (Policy `mit Freigabe`). | S |
| FR-NOTI-03 | Kanäle: in der App; optional E-Mail oder Push. | C |

### 4.15 Audit & Nachvollziehbarkeit

| ID | Anforderung | Prio |
|---|---|---|
| FR-AUD-01 | Jeder Job speichert: Ersteller, Agent, Runner, Host-Besitzer, Start- und Endzeit, Status, Branches und PRs. | M |
| FR-AUD-02 | Commits von Agents sind als solche erkennbar (Autor bzw. Co-Author und Job-ID in der Commit-Message). | M |
| FR-AUD-03 | Ein Audit-Log pro Workspace protokolliert administrative Aktionen (Mitglieder, Rollen, Hosts, Tokens, Policies). | S |
| FR-AUD-04 | Pro Host bzw. Runner ist einsehbar, wie viele Jobs für wen ausgeführt wurden. | S |

### 4.16 Mobile-App (Flutter) – letzte Phase

Die Mobile-App wird erst in der **letzten Ausbauphase** umgesetzt, nachdem die Webapp vollständig läuft. Sie nutzt dieselbe API wie die Webapp und führt selbst keine Runner aus.

| ID | Anforderung | Prio |
|---|---|---|
| FR-MOB-01 | Die App wird mit Flutter für iOS und Android entwickelt. | C |
| FR-MOB-02 | Beim ersten Start gibt der Benutzer die Adresse seiner Instanz ein (oder öffnet einen Einladungslink bzw. scannt einen QR-Code) und meldet sich an. Mehrere Instanzen sind möglich. | C |
| FR-MOB-03 | Der Benutzer kann zwischen seinen **Workspaces** navigieren. | C |
| FR-MOB-04 | Innerhalb eines Workspaces sieht er die **Projekte**, auf die er Zugriff hat. | C |
| FR-MOB-05 | Pro Projekt kann er den **Chat** inklusive Job-Threads lesen und Nachrichten schreiben (inkl. @mentions). | C |
| FR-MOB-06 | Status von Jobs und Runnern wird angezeigt (nur lesend). | C |
| FR-MOB-07 | Push-Benachrichtigungen für @mentions, `ask_human`-Fragen und Freigaben. | C |
| FR-MOB-08 | Freigaben (Koordinator-Pläne, Jobs auf eigenem Runner, Change Sets) können direkt in der App erteilt werden. | C |
| FR-MOB-09 | Verwaltung (Workspaces, Mitglieder, Hosts, Teams) bleibt der Webapp vorbehalten. | C |

## 5. MVP-Schnitt

Der erste lauffähige Durchstich umfasst nur **Must**-Anforderungen in dieser Reihenfolge:

1. Server als Docker-Container (Compose, Volumes, `.env`), Setup-Assistent, lokale Konten
2. Workspace, Einladungslink, ein Projekt mit einem Repository
3. `orca-host join` und Runner pro Projekt (nur Capability `claude`)
4. Projekt-Chat mit Job-Threads; Job via @mention an einen Agent
5. Job-Ausführung im Worktree, Live-Output und PR-Erstellung
6. Runner-MCP mit `post_message` und `ask_human`
7. Danach: Capability `codex` (Team Grafiken), mehrere Repositories, Change Sets, Koordinator
8. **Letzte Phase:** Mobile-App (Flutter) zum Navigieren von Workspaces, Projekten und Chats (Abschnitt 4.16)

## 6. Abgrenzung

Ausdrücklich **nicht** Teil dieses Dokuments: nicht-funktionale Anforderungen (Performance, Verfügbarkeit, Skalierung), technische Architektur und Stack, UI-Design, Abrechnung bzw. Pricing. Diese werden separat beschrieben.

## 7. Getroffene Entscheide

| Thema | Entscheid |
|---|---|
| Nutzung fremder Runner | Pro Runner wählbar (`nur eigene Jobs` / `mit Freigabe` / `alle im Projekt`), Default `nur eigene Jobs`. Vor dem Öffnen für Dritte sind die Nutzungsbedingungen von Anthropic und OpenAI zu prüfen. |
| Isolation | Runner laufen zwingend als Docker-Container; Docker ist Voraussetzung auf jedem Host. |
| Datenbank | PostgreSQL als Compose-Service, optional extern. |
| Freigabe von Koordinator-Plänen | Pro Projekt einstellbar, Default: Freigabe erforderlich. |
| Gäste | Dürfen Jobs auslösen, sofern die Runner-Policy es erlaubt (`alle im Projekt` schliesst Gäste ein, `mit Freigabe` gilt auch für Gäste). |
| Chat-Kontext für Agents | Automatisch nur der eigene Job-Thread; weiterer Verlauf bei Bedarf via `read_messages`. |
| Skalierung | Single-Instanz, aber HA-fähig gebaut (kein In-Memory-State, austauschbares Pub/Sub). |
| Capabilities | Frei definierbar; `claude` und `codex` werden automatisch erkannt. |

## 8. Offene Fragen

- Aktuell keine. Neue Fragen werden hier ergänzt.
