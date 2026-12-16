# Putting the hello-orca server on the internet with Coolify

Only the **hello-orca server with Postgres** (web UI, API, database, Files) runs on the VPS. The host and runner, i.e.
the machine where Claude and Codex work, stay on your PC and connect outbound to the server over HTTPS/WSS. No port
needs to be open on the PC for this.

Coolify builds the image directly from this repository with [`docker-compose.coolify.yml`](../../docker-compose.coolify.yml).
HTTPS (Let's Encrypt) and the domain are handled by Coolify's proxy; hello-orca's own Caddy is not needed there.

## 1. DNS

At the domain provider, create an **A record**, e.g. `orca.yourdomain.com` → the VPS's IPv4 (for IPv6 also an AAAA).

## 2. Create the resource in Coolify

1. **Projects → (project) → + New → Public Repository** (repository URL `https://github.com/oldjazjef/hello-orca`).
   For your own private fork, use **Private Repository (with GitHub App)** instead and connect the GitHub App once
   under *Sources*.
2. Repository `oldjazjef/hello-orca`, branch `main`.
3. **Build Pack: Docker Compose**, Base Directory `/`, Docker Compose Location `/docker-compose.coolify.yml`.
   **Continue**.

## 3. Domain and variables

1. For the service **server**, under **Domains**, enter `https://orca.yourdomain.com:3000`. The `:3000` is the port
   in the container; publicly it stays `https://orca.yourdomain.com`. No domain for the service **postgres**.
2. **Environment Variables**:
   - `ORCA_PUBLIC_URL` = `https://orca.yourdomain.com` (required, without a trailing slash).
   - Coolify generates `SERVICE_PASSWORD_POSTGRES` and `SERVICE_PASSWORD_SETUP` itself. Do not change them.
3. **Deploy**. The first build takes a few minutes (server and web UI are built).

## 4. Initial setup

1. Open `https://orca.yourdomain.com`. The wizard asks for the **setup code**: that is the value of
   `SERVICE_PASSWORD_SETUP` in Coolify (Environment Variables, eye icon).
2. Create the admin account and confirm `https://orca.yourdomain.com` as the address.

Without a setup code, the first visitor to the fresh instance could make themselves admin. After setup, the
code has no effect.

## 5. Switch the host on the PC to the VPS (Windows, Rancher Desktop)

1. In the web UI on the VPS: **Hosts → Create join command**, copy the link.
2. In PowerShell in the repository folder (or in the unpacked server bundle):

   ```powershell
   .\docker\orca-host.ps1 stop
   .\docker\orca-host.ps1 join "<link from the VPS>"
   .\docker\orca-host.ps1 run
   .\docker\orca-host.ps1 logs   # should show "Connected (heartbeat ...)", Ctrl+C ends the display
   ```

   `join` replaces the previous connection to the local server. Going back to the local server works the same way with a
   link from `http://localhost`.
3. In the web UI, the host is then online; create runners as usual.

You no longer need the local server on the PC (`docker compose down` in the repository). Its data (projects,
chats) does not move over automatically; a new instance starts on the VPS.

## Updates

In Coolify, **Redeploy** (or, under *Webhooks/Auto Deploy*, automatically on every push to `main`). Database and Files
live in the volumes `pg-data` and `orca-data` and are preserved. Backups: Coolify → *Persistent Storage* or
your own `pg_dump`.

## Security, briefly

- Browser: session cookie `HttpOnly`, `Secure`, `SameSite=Lax`; login with a rate limit per IP (the server takes the
  client IP from the proxy in the private Docker network).
- Hosts: single-use join token, then their own host token; connection over `wss://` (TLS at the Coolify proxy).
- Registration by invitation only.
