# @orca/protocol

Gemeinsame Zod-Schemas für die Kommunikation zwischen Server, Host, Web und Runner. Typen werden mit `z.infer` aus den Schemas abgeleitet; der Server validiert damit Request-Bodies, das Web parst damit Antworten und prüft Formulare.

Aktueller Inhalt:

| Datei | Schemas |
|---|---|
| `health.ts` | `HealthResponse` |
| `auth.ts` | `Email`, `Password` (mindestens 10 Zeichen), `LoginRequest`, `UserProfile`, `WorkspaceRole`, `WorkspaceSummary`, `WorkspaceListResponse`, `LogoutResponse` |
| `setup.ts` | `SetupStatus`, `SetupRequest` und die Schritt-Schemas des Setup-Assistenten (`SetupInstanceStep`, `SetupAdminStep`, `SetupAddressStep`, `SetupWorkspaceStep`) |

Nach Änderungen `pnpm --filter @orca/protocol build` (die Skripte von Server und Web tun das automatisch).
