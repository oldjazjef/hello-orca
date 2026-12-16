# hello-orca-Server mit Coolify ins Internet bringen

Auf dem VPS läuft nur der **hello-orca-Server mit Postgres** (Weboberfläche, API, Datenbank, Ablage). Host und Runner, also
die Maschine, auf der Claude und Codex arbeiten, bleiben auf deinem PC und verbinden sich ausgehend per HTTPS/WSS mit
dem Server. Am PC muss dafür kein Port offen sein.

Coolify baut das Image direkt aus diesem Repository mit [`docker-compose.coolify.yml`](../../docker-compose.coolify.yml).
HTTPS (Let's Encrypt) und die Domain übernimmt Coolifys Proxy; Orcas eigener Caddy wird dort nicht gebraucht.

## 1. DNS

Beim Domain-Anbieter einen **A-Record** anlegen, z. B. `orca.deinedomain.ch` → IPv4 des VPS (bei IPv6 zusätzlich AAAA).

## 2. Ressource in Coolify anlegen

1. **Projects → (Projekt) → + New → Public Repository** (Repository-URL `https://github.com/oldjazjef/hello-orca`).
   Für einen eigenen privaten Fork stattdessen **Private Repository (with GitHub App)** und die GitHub App einmalig
   unter *Sources* verbinden.
2. Repository `oldjazjef/hello-orca`, Branch `main`.
3. **Build Pack: Docker Compose**, Base Directory `/`, Docker Compose Location `/docker-compose.coolify.yml`.
   **Continue**.

## 3. Domain und Variablen

1. Beim Service **server** unter **Domains**: `https://orca.deinedomain.ch:3000` eintragen. Das `:3000` ist der Port
   im Container; öffentlich bleibt es `https://orca.deinedomain.ch`. Beim Service **postgres** keine Domain.
2. **Environment Variables**:
   - `ORCA_PUBLIC_URL` = `https://orca.deinedomain.ch` (Pflicht, ohne Schrägstrich am Ende).
   - `SERVICE_PASSWORD_POSTGRES` und `SERVICE_PASSWORD_SETUP` erzeugt Coolify selbst. Nicht ändern.
3. **Deploy**. Der erste Build dauert einige Minuten (Server und Weboberfläche werden gebaut).

## 4. Ersteinrichtung

1. `https://orca.deinedomain.ch` öffnen. Der Assistent fragt nach dem **Setup-Code**: das ist der Wert von
   `SERVICE_PASSWORD_SETUP` in Coolify (Environment Variables, Auge-Symbol).
2. Admin-Konto anlegen, als Adresse `https://orca.deinedomain.ch` bestätigen.

Ohne Setup-Code könnte sich der erste Besucher der frischen Instanz zum Admin machen. Nach der Einrichtung ist der
Code wirkungslos.

## 5. Host am PC auf den VPS umstellen (Windows, Rancher Desktop)

1. In der Weboberfläche auf dem VPS: **Hosts → Join-Befehl erzeugen**, den Link kopieren.
2. In PowerShell im Repository-Ordner (bzw. im entpackten Server-Bundle):

   ```powershell
   .\docker\orca-host.ps1 stop
   .\docker\orca-host.ps1 join "<Link vom VPS>"
   .\docker\orca-host.ps1 run
   .\docker\orca-host.ps1 logs   # sollte «Verbunden (Heartbeat …)» zeigen, Strg+C beendet die Anzeige
   ```

   `join` ersetzt die bisherige Verbindung zum lokalen Server. Zurück zum lokalen Server geht es genauso mit einem
   Link von `http://localhost`.
3. In der Weboberfläche ist der Host danach online; Runner wie gewohnt anlegen.

Den lokalen Server am PC (`docker compose down` im Repository) brauchst du danach nicht mehr. Seine Daten (Projekte,
Chats) ziehen nicht automatisch mit; auf dem VPS beginnt eine neue Instanz.

## Updates

In Coolify **Redeploy** (oder unter *Webhooks/Auto Deploy* automatisch bei jedem Push auf `main`). Datenbank und Ablage
liegen in den Volumes `pg-data` und `orca-data` und bleiben erhalten. Backups: Coolify → *Persistent Storage* bzw.
ein eigenes `pg_dump`.

## Sicherheit, kurz

- Browser: Session-Cookie `HttpOnly`, `Secure`, `SameSite=Lax`; Login mit Rate-Limit pro IP (der Server übernimmt die
  Client-IP vom Proxy im privaten Docker-Netz).
- Hosts: einmaliger Join-Token, danach eigenes Host-Token; Verbindung über `wss://` (TLS am Coolify-Proxy).
- Registrierung nur per Einladung.
