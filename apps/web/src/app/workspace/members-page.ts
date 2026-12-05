import { DOCUMENT } from "@angular/common";
import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NonNullableFormBuilder, ReactiveFormsModule } from "@angular/forms";
import { ActivatedRoute, RouterLink } from "@angular/router";
import {
  CreateInvitationRequest,
  type Invitation,
  type InvitationRole,
  type InvitationStatus,
  type WorkspaceDetail,
  type WorkspaceMember,
  WorkspaceRole,
} from "@orca/protocol";
import { catchError, filter, map, type Observable, of, switchMap, tap } from "rxjs";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { AuthState } from "../auth/auth-state";
import { ALL_ROLES, ROLE_LABELS } from "./role-labels";

type PageState =
  | { readonly kind: "loading" }
  | { readonly kind: "error" }
  | { readonly kind: "loaded"; readonly workspace: WorkspaceDetail; readonly invitations: readonly Invitation[] };

const STATUS_LABELS: Record<InvitationStatus, string> = {
  active: "gültig",
  expired: "abgelaufen",
  revoked: "widerrufen",
  exhausted: "aufgebraucht",
};

/** Mitglieder (Rollen ändern, entfernen) und Einladungslinks (FR-WS-02/04). Verwalten dürfen nur Owner und Admins. */
@Component({
  selector: "orca-members-page",
  imports: [ReactiveFormsModule, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let current = state();
    @switch (current.kind) {
      @case ("loading") {
        <p role="status">Mitglieder werden geladen …</p>
      }
      @case ("error") {
        <p role="alert" class="error">Der Workspace wurde nicht gefunden oder konnte nicht geladen werden.</p>
        <a routerLink="/">Zur Startseite</a>
      }
      @case ("loaded") {
        <p><a [routerLink]="['/w', current.workspace.id]">« {{ current.workspace.name }}</a></p>
        <h1>Mitglieder</h1>
        @if (actionError(); as message) {
          <p class="field-error" role="alert" data-testid="action-error">{{ message }}</p>
        }
        <table class="table" data-testid="member-list">
          <thead>
            <tr><th>Name</th><th>E-Mail</th><th>Rolle</th>@if (canManage(current.workspace)) {<th>Aktionen</th>}</tr>
          </thead>
          <tbody>
            @for (member of current.workspace.members; track member.userId) {
              <tr>
                <td>{{ member.displayName }}</td>
                <td>{{ member.email }}</td>
                <td>
                  @if (canEdit(current.workspace, member)) {
                    <select #role [attr.aria-label]="'Rolle von ' + member.displayName" (change)="changeRole(current.workspace, member, role.value)">
                      @for (option of assignableRoles(current.workspace); track option) {
                        <option [value]="option" [selected]="option === member.role">{{ roleLabel(option) }}</option>
                      }
                    </select>
                  } @else {
                    {{ roleLabel(member.role) }}
                  }
                </td>
                @if (canManage(current.workspace)) {
                  <td>
                    @if (canEdit(current.workspace, member)) {
                      <button type="button" (click)="remove(current.workspace, member)">Entfernen</button>
                    }
                  </td>
                }
              </tr>
            }
          </tbody>
        </table>

        @if (canManage(current.workspace)) {
          <h2>Einladungen</h2>
          <form class="form" [formGroup]="inviteForm" (ngSubmit)="invite(current.workspace.id)" novalidate>
            <label for="invite-role">Rolle</label>
            <select id="invite-role" formControlName="role">
              <option value="member">Mitglied</option>
              <option value="admin">Admin</option>
            </select>
            <label for="invite-days">Gültig für (Tage)</label>
            <input id="invite-days" type="number" min="1" max="90" formControlName="expiresInDays" />
            <label for="invite-uses">Maximale Verwendungen</label>
            <input id="invite-uses" type="number" min="1" max="1000" formControlName="maxUses" />
            @if (inviteError(); as message) {
              <p class="field-error" role="alert" data-testid="invite-error">{{ message }}</p>
            }
            <button type="submit" [disabled]="inviting()">Einladungslink erstellen</button>
          </form>

          @if (newLink(); as link) {
            <div class="link-box" role="status">
              <label for="invite-link">Neuer Einladungslink (wird nur jetzt angezeigt)</label>
              <div class="inline-actions">
                <input id="invite-link" readonly [value]="link" data-testid="invite-link" />
                <button type="button" (click)="copy(link)">Kopieren</button>
              </div>
              @if (copied()) {
                <p class="hint">Link kopiert.</p>
              }
            </div>
          }

          @if (current.invitations.length === 0) {
            <p>Es gibt noch keine Einladungen.</p>
          } @else {
            <table class="table" data-testid="invitation-list">
              <thead>
                <tr><th>Rolle</th><th>Status</th><th>Verwendet</th><th>Läuft ab</th><th>Von</th><th></th></tr>
              </thead>
              <tbody>
                @for (invitation of current.invitations; track invitation.id) {
                  <tr>
                    <td>{{ roleLabel(invitation.role) }}</td>
                    <td>{{ statusLabel(invitation.status) }}</td>
                    <td>{{ invitation.useCount }} / {{ invitation.maxUses }}</td>
                    <td>{{ formatDate(invitation.expiresAt) }}</td>
                    <td>{{ invitation.createdByName ?? "–" }}</td>
                    <td>
                      @if (invitation.status === "active") {
                        <button type="button" (click)="revoke(current.workspace.id, invitation)">Widerrufen</button>
                      }
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          }
        }
      }
    }
  `,
  styles: `
    .link-box {
      margin: 1rem 0;
      padding: 0.75rem;
      background: #ddf4ff;
      border-radius: 0.25rem;
    }
    .link-box input {
      flex: 1;
      padding: 0.5rem;
      font: inherit;
    }
  `,
})
export class MembersPage {
  private readonly api = inject(ApiClient);
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);
  private readonly document = inject(DOCUMENT);
  private readonly authState = inject(AuthState);

  protected readonly state = signal<PageState>({ kind: "loading" });
  protected readonly actionError = signal<string | null>(null);
  protected readonly inviting = signal(false);
  protected readonly inviteError = signal<string | null>(null);
  protected readonly newLink = signal<string | null>(null);
  protected readonly copied = signal(false);
  private readonly fb = inject(NonNullableFormBuilder);
  readonly inviteForm = this.fb.group({
    role: this.fb.control<InvitationRole>("member"),
    expiresInDays: [7],
    maxUses: [1],
  });

  constructor() {
    this.route.paramMap
      .pipe(
        map((params) => params.get("workspaceId")),
        filter((id) => id !== null),
        tap(() => {
          this.state.set({ kind: "loading" });
          this.newLink.set(null);
        }),
        switchMap((id) => this.load(id)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((next) => {
        this.state.set(next);
      });
  }

  protected roleLabel(role: WorkspaceRole): string {
    return ROLE_LABELS[role];
  }

  protected statusLabel(status: InvitationStatus): string {
    return STATUS_LABELS[status];
  }

  protected formatDate(iso: string): string {
    return new Date(iso).toLocaleDateString("de-CH");
  }

  protected canManage(workspace: WorkspaceDetail): boolean {
    return workspace.role === "owner" || workspace.role === "admin";
  }

  /** Admins verwalten keine Owner und vergeben die Owner-Rolle nicht; Owner dürfen alles. */
  protected canEdit(workspace: WorkspaceDetail, member: WorkspaceMember): boolean {
    return workspace.role === "owner" || (workspace.role === "admin" && member.role !== "owner");
  }

  protected assignableRoles(workspace: WorkspaceDetail): readonly WorkspaceRole[] {
    return workspace.role === "owner" ? ALL_ROLES : ALL_ROLES.filter((role) => role !== "owner");
  }

  protected changeRole(workspace: WorkspaceDetail, member: WorkspaceMember, value: string): void {
    const role = WorkspaceRole.safeParse(value);
    if (!role.success || role.data === member.role) {
      return;
    }
    this.act(this.api.changeMemberRole(workspace.id, member.userId, role.data), workspace.id, "Die Rolle konnte nicht geändert werden.");
  }

  protected remove(workspace: WorkspaceDetail, member: WorkspaceMember): void {
    this.act(this.api.removeMember(workspace.id, member.userId), workspace.id, "Das Mitglied konnte nicht entfernt werden.", () => {
      if (member.userId === this.authState.user()?.id) {
        // Wer sich selbst entfernt, hat keinen Zugriff mehr auf diesen Workspace.
        this.state.set({ kind: "error" });
        return false;
      }
      return true;
    });
  }

  protected invite(workspaceId: string): void {
    const request = CreateInvitationRequest.safeParse(this.inviteForm.getRawValue());
    if (!request.success) {
      this.inviteError.set(request.error.issues[0]?.message ?? "Ungültige Eingabe.");
      return;
    }
    this.inviting.set(true);
    this.inviteError.set(null);
    this.copied.set(false);
    this.api
      .createInvitation(workspaceId, request.data)
      .pipe(
        tap((created) => {
          this.newLink.set(created.link);
        }),
        switchMap(() => this.load(workspaceId)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (next) => {
          this.inviting.set(false);
          this.state.set(next);
        },
        error: (error: unknown) => {
          this.inviting.set(false);
          this.inviteError.set(apiErrorMessage(error, "Die Einladung konnte nicht erstellt werden."));
        },
      });
  }

  protected revoke(workspaceId: string, invitation: Invitation): void {
    this.act(this.api.revokeInvitation(workspaceId, invitation.id), workspaceId, "Die Einladung konnte nicht widerrufen werden.");
  }

  protected copy(link: string): void {
    const clipboard = this.document.defaultView?.navigator.clipboard;
    if (clipboard === undefined) {
      return;
    }
    clipboard.writeText(link).then(
      () => {
        this.copied.set(true);
      },
      () => {
        this.copied.set(false);
      },
    );
  }

  /** Führt eine Änderung aus und lädt danach die Seite neu; `proceed` kann das Neuladen unterbinden. */
  private act(request: Observable<unknown>, workspaceId: string, failure: string, proceed: () => boolean = () => true): void {
    this.actionError.set(null);
    request
      .pipe(
        filter(() => proceed()),
        switchMap(() => this.load(workspaceId)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (next) => {
          this.state.set(next);
        },
        error: (error: unknown) => {
          this.actionError.set(apiErrorMessage(error, failure));
        },
      });
  }

  private load(workspaceId: string): Observable<PageState> {
    return this.api.getWorkspace(workspaceId).pipe(
      switchMap((workspace) =>
        (workspace.role === "member" ? of<Invitation[]>([]) : this.api.listInvitations(workspaceId).pipe(map((list) => list.invitations))).pipe(
          map((invitations): PageState => ({ kind: "loaded", workspace, invitations })),
        ),
      ),
      catchError(() => of<PageState>({ kind: "error" })),
    );
  }
}
