# @orca/protocol

Shared Zod schemas for communication between server, host, web, and runner. Types are derived from the schemas with `z.infer`; the server validates request bodies with them, and the web app parses responses and checks forms with them.

Current contents:

| File | Schemas |
|---|---|
| `health.ts` | `HealthResponse` |
| `auth.ts` | `Email`, `Password` (at least 10 characters), `LoginRequest`, `UserProfile`, `WorkspaceRole`, `WorkspaceSummary`, `WorkspaceListResponse`, `LogoutResponse` |
| `workspaces.ts` | Workspaces (`CreateWorkspaceRequest`, `WorkspaceDetail`, `UpdateMemberRoleRequest`), invitations (`CreateInvitationRequest`, `Invitation`, `InvitationPreview`, `InvitationRegistration`, `AcceptInvitationResponse`), projects (`CreateProjectRequest`, `Project`, `ProjectDetail`), repositories (`AddRepositoryRequest`, `RepositoryAlias`, `GitUrl`, `isValidGitUrl`), audit log (`AuditAction`, `AuditEntry`) |
| `setup.ts` | `SetupStatus`, `SetupRequest`, and the step schemas of the setup wizard (`SetupInstanceStep`, `SetupAdminStep`, `SetupAddressStep`, `SetupWorkspaceStep`) |

After changes, run `pnpm --filter @orca/protocol build` (the server and web scripts do this automatically).
