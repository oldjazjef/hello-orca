# hello-orca

Orca ist eine selbst gehostete Web-App, die Claude Code CLI und Codex CLI als Agenten orchestriert, einzeln und in Teams, gesteuert über einen Online-Chat.
Die Anforderungen stehen in [docs/functional-requirements.md](docs/functional-requirements.md). Die Frontend-Architektur ist in [docs/frontend-architecture.md](docs/frontend-architecture.md) beschrieben.

Status: leeres Gerüst

## Stack

TypeScript durchgängig, pnpm Workspaces (ohne Nx und Turborepo).

## Struktur

```
hello-orca/
├── apps/
│   ├── server/      NestJS-Server: Chat, Host-Verbindungen, API
│   ├── web/         Angular-Frontend (Build wird vom Server ausgeliefert)
│   ├── host/        orca-host Daemon: verbindet sich zur Instanz, startet Runner
│   └── mobile/      Flutter-App (letzte Phase): Workspaces, Projekte, Chats
├── packages/
│   └── protocol/    Gemeinsame Zod-Schemas für Server, Host und Runner
├── images/
│   └── runner/      Container-Image für die Agenten
├── docker/          Dockerfile für den Server und Caddyfile
├── docs/            Funktionale Anforderungen
├── docker-compose.yml
└── .env.example     Vorlage für die Umgebungsvariablen
```
