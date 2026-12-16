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
import { localizeMessage } from "../auth/zod-validator";
import { formatDate, t } from "../i18n/i18n";
import { Avatar } from "../ui/avatar";
import { FormField } from "../ui/form-field";
import { PageHeader } from "../ui/page-header";
import { Pill, type PillVariant } from "../ui/pill";
import { ALL_ROLES, ROLE_LABELS } from "./role-labels";

type PageState =
  | { readonly kind: "loading" }
  | { readonly kind: "error" }
  | { readonly kind: "loaded"; readonly workspace: WorkspaceDetail; readonly invitations: readonly Invitation[] };

function statusLabelOf(status: InvitationStatus): string {
  switch (status) {
    case "active":
      return t("workspace.members.statusActive");
    case "expired":
      return t("workspace.members.statusExpired");
    case "revoked":
      return t("workspace.members.statusRevoked");
    case "exhausted":
      return t("workspace.members.statusExhausted");
  }
}

/** Members (change roles, remove) and invitation links (FR-WS-02/04). Only owners and admins may manage. */
@Component({
  selector: "orca-members-page",
  imports: [ReactiveFormsModule, RouterLink, Avatar, FormField, PageHeader, Pill],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: "page" },
  template: `
    @let current = state();
    @switch (current.kind) {
      @case ("loading") {
        <p role="status" class="muted">{{ t("workspace.members.loading") }}</p>
      }
      @case ("error") {
        <div class="stack">
          <p role="alert" class="error">{{ t("workspace.page.notFound") }}</p>
          <a routerLink="/">{{ t("workspace.page.toStart") }}</a>
        </div>
      }
      @case ("loaded") {
        <orca-page-header
          [eyebrow]="current.workspace.name"
          [heading]="t('workspace.members.heading')"
          [description]="t('workspace.members.description')"
        />
        @if (actionError(); as message) {
          <p class="field-error" role="alert" data-testid="action-error">{{ message }}</p>
        }
        <section class="section" aria-labelledby="members-heading">
          <h2 id="members-heading">{{ t("workspace.members.headingCount", { count: current.workspace.members.length }) }}</h2>
          <div class="table-wrap">
            <table data-testid="member-list">
              <thead>
                <tr><th>{{ t("workspace.members.name") }}</th><th>{{ t("workspace.members.email") }}</th><th>{{ t("workspace.members.role") }}</th>@if (canManage(current.workspace)) {<th><span class="sr-only">{{ t("workspace.members.actions") }}</span></th>}</tr>
              </thead>
              <tbody>
                @for (member of current.workspace.members; track member.userId) {
                  <tr>
                    <td>
                      <span class="person"><orca-avatar [name]="member.displayName" />{{ member.displayName }}</span>
                    </td>
                    <td class="muted">{{ member.email }}</td>
                    <td>
                      @if (canEdit(current.workspace, member)) {
                        <select class="role-select" #role [attr.aria-label]="t('workspace.members.roleOf', { name: member.displayName })" (change)="changeRole(current.workspace, member, role.value)">
                          @for (option of assignableRoles(current.workspace); track option) {
                            <option [value]="option" [selected]="option === member.role">{{ roleLabel(option) }}</option>
                          }
                        </select>
                      } @else {
                        <orca-pill [variant]="member.role === 'owner' ? 'info' : 'neutral'">{{ roleLabel(member.role) }}</orca-pill>
                      }
                    </td>
                    @if (canManage(current.workspace)) {
                      <td class="actions">
                        @if (canEdit(current.workspace, member)) {
                          <button type="button" class="btn btn-sm btn-destructive" (click)="remove(current.workspace, member)">{{ t("workspace.members.remove") }}</button>
                        }
                      </td>
                    }
                  </tr>
                }
              </tbody>
            </table>
          </div>
        </section>

        @if (canManage(current.workspace)) {
          <section class="section" aria-labelledby="invitations-heading">
            <h2 id="invitations-heading">{{ t("workspace.members.invitations") }}</h2>
            <form class="card form invite-form" [formGroup]="inviteForm" (ngSubmit)="invite(current.workspace.id)" novalidate>
              <div class="invite-fields">
                <orca-form-field [label]="t('workspace.members.inviteRole')" inputId="invite-role">
                  <select id="invite-role" formControlName="role">
                    <option value="member">{{ roleLabel("member") }}</option>
                    <option value="admin">{{ roleLabel("admin") }}</option>
                  </select>
                </orca-form-field>
                <orca-form-field [label]="t('workspace.members.validDays')" inputId="invite-days">
                  <input id="invite-days" type="number" min="1" max="90" formControlName="expiresInDays" />
                </orca-form-field>
                <orca-form-field [label]="t('workspace.members.maxUses')" inputId="invite-uses">
                  <input id="invite-uses" type="number" min="1" max="1000" formControlName="maxUses" />
                </orca-form-field>
              </div>
              @if (inviteError(); as message) {
                <p class="field-error" role="alert" data-testid="invite-error">{{ message }}</p>
              }
              <div><button type="submit" class="btn btn-primary" [disabled]="inviting()">{{ t("workspace.members.createLink") }}</button></div>
            </form>

            @if (newLink(); as link) {
              <div class="notice stack" role="status">
                <label for="invite-link">{{ t("workspace.members.newLink") }}</label>
                <div class="inline-actions">
                  <input id="invite-link" class="grow" readonly [value]="link" data-testid="invite-link" />
                  <button type="button" (click)="copy(link)">{{ t("workspace.members.copy") }}</button>
                </div>
                @if (copied()) {
                  <p>{{ t("workspace.members.copied") }}</p>
                }
              </div>
            }

            @if (current.invitations.length === 0) {
              <p class="muted">{{ t("workspace.members.none") }}</p>
            } @else {
              <div class="table-wrap">
                <table data-testid="invitation-list">
                  <thead>
                    <tr><th>{{ t("workspace.members.role") }}</th><th>{{ t("workspace.members.status") }}</th><th>{{ t("workspace.members.used") }}</th><th>{{ t("workspace.members.expires") }}</th><th>{{ t("workspace.members.by") }}</th><th><span class="sr-only">{{ t("workspace.members.actions") }}</span></th></tr>
                  </thead>
                  <tbody>
                    @for (invitation of current.invitations; track invitation.id) {
                      <tr>
                        <td>{{ roleLabel(invitation.role) }}</td>
                        <td><orca-pill [variant]="statusVariant(invitation.status)">{{ statusLabel(invitation.status) }}</orca-pill></td>
                        <td>{{ invitation.useCount }} / {{ invitation.maxUses }}</td>
                        <td>{{ formatDate(invitation.expiresAt) }}</td>
                        <td>{{ invitation.createdByName ?? "–" }}</td>
                        <td class="actions">
                          @if (invitation.status === "active") {
                            <button type="button" class="btn btn-sm" (click)="revoke(current.workspace.id, invitation)">{{ t("workspace.members.revoke") }}</button>
                          }
                        </td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            }
          </section>
        }
      }
    }
  `,
  styles: `
    .person {
      display: inline-flex;
      align-items: center;
      gap: calc(var(--spacing) * 2.5);
      font-weight: 500;
    }
    .role-select {
      inline-size: auto;
      min-block-size: 2rem;
    }
    .actions {
      text-align: right;
    }
    .invite-fields {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr));
      gap: var(--stack-gap);
    }
    .grow {
      flex: 1;
    }
  `,
})
export class MembersPage {
  protected readonly t = t;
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
    return statusLabelOf(status);
  }

  protected statusVariant(status: InvitationStatus): PillVariant {
    return status === "active" ? "success" : status === "revoked" ? "danger" : "neutral";
  }

  protected formatDate(iso: string): string {
    return formatDate(iso);
  }

  protected canManage(workspace: WorkspaceDetail): boolean {
    return workspace.role === "owner" || workspace.role === "admin";
  }

  /** Admins do not manage owners and do not assign the owner role; owners may do everything. */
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
    this.act(this.api.changeMemberRole(workspace.id, member.userId, role.data), workspace.id, t("workspace.members.changeRoleFailed"));
  }

  protected remove(workspace: WorkspaceDetail, member: WorkspaceMember): void {
    this.act(this.api.removeMember(workspace.id, member.userId), workspace.id, t("workspace.members.removeFailed"), () => {
      if (member.userId === this.authState.user()?.id) {
        // Anyone who removes themselves loses access to this workspace.
        this.state.set({ kind: "error" });
        return false;
      }
      return true;
    });
  }

  protected invite(workspaceId: string): void {
    const request = CreateInvitationRequest.safeParse(this.inviteForm.getRawValue());
    if (!request.success) {
      this.inviteError.set(localizeMessage(request.error.issues[0]?.message ?? "Invalid input."));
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
          this.inviteError.set(apiErrorMessage(error, t("workspace.members.inviteFailed")));
        },
      });
  }

  protected revoke(workspaceId: string, invitation: Invitation): void {
    this.act(this.api.revokeInvitation(workspaceId, invitation.id), workspaceId, t("workspace.members.revokeFailed"));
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

  /** Runs a change and then reloads the page; `proceed` can prevent the reload. */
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
