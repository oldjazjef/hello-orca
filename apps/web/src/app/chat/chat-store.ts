import { DestroyRef, computed, inject, Injectable, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import type { ChangeSet, ChatAttachment, ChatMessage, Job, JobDetail, MentionCandidate, ProjectFile, ThreadImage } from "@orca/protocol";
import { filter, type Observable } from "rxjs";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { ProjectStream } from "../realtime/project-stream";
import { withLatestReply } from "./job-labels";

/**
 * Zustand des Projekt-Chats: Hauptkanal, geöffneter Job-Thread, Jobs und @mention-Vorschläge. Wird pro Chat-Ansicht
 * bereitgestellt (nicht global). Live-Updates kommen über den `ProjectStream` (`messageCreated`, `jobUpdated`).
 */
@Injectable()
export class ChatStore {
  private readonly api = inject(ApiClient);
  private readonly stream = inject(ProjectStream);
  private readonly destroyRef = inject(DestroyRef);
  private workspaceId = "";
  private projectId = "";
  private started = false;

  /** Der Chat, dessen Hauptkanal angezeigt wird: `null` = Hauptchat, sonst ein eigener Chat (bei einem Fork samt übernommenem Verlauf). */
  readonly chatId = signal<string | null>(null);

  readonly messages = signal<readonly ChatMessage[]>([]);
  readonly nextCursor = signal<string | null>(null);
  readonly loadingOlder = signal(false);
  readonly loadError = signal<string | null>(null);
  readonly posting = signal(false);
  readonly postError = signal<string | null>(null);
  readonly candidates = signal<readonly MentionCandidate[]>([]);
  readonly jobs = signal<readonly Job[]>([]);
  readonly jobActionError = signal<string | null>(null);
  /** Fehler beim Archivieren oder Zurückholen eines Ablaufs (Reiter «Jobs»). */
  readonly flowArchiveError = signal<string | null>(null);
  /** Läuft gerade eine Aktion am Change Set (Freigabe, Abfrage, Konfliktjob)? */
  readonly changeSetBusy = signal(false);
  /** Zählt jede Änderung an Nachrichten oder Jobs; Pläne im Chat laden dann ihren Stand neu (FR-KOOR-05). */
  readonly planRefresh = signal(0);

  /** Thread-Wurzel (die auslösende Nachricht eines Jobs), deren Thread gerade offen ist. */
  readonly openThreadId = signal<string | null>(null);
  readonly threadMessages = signal<readonly ChatMessage[]>([]);
  readonly threadError = signal<string | null>(null);
  /** Detail (Change Set, Zusammenfassung) des Jobs im offenen Thread; wird bei jeder Änderung des Jobs neu geladen. */
  readonly openJobDetail = signal<JobDetail | undefined>(undefined);

  /** Jobs nach ID; für Chips im Chat. */
  /** Bilder aus Job-Threads, für die Vorschau an der Job-Karte im Hauptkanal; live ergänzt über `messageCreated`. */
  private readonly threadImageList = signal<readonly ThreadImage[]>([]);
  /** Bilder je Thread-Wurzel, älteste zuerst. */
  readonly threadImages = computed(() => {
    const byThread = new Map<string, ChatAttachment[]>();
    for (const image of this.threadImageList()) {
      byThread.set(image.threadId, [...(byThread.get(image.threadId) ?? []), image.attachment]);
    }
    return byThread;
  });
  readonly jobById = computed(() => new Map(this.jobs().map((job): [string, Job] => [job.id, job])));

  /** Der Job, dessen Thread gerade offen ist (`undefined`, wenn der Thread zu keinem Job gehört). */
  readonly openJob = computed(() => {
    const threadId = this.openThreadId();
    return threadId === null ? undefined : this.jobs().find((job) => job.threadRootMessageId === threadId);
  });

  /** Workspace und Projekt dieser Ansicht, z. B. für die Ausgabe eines Jobs. */
  get projectScope(): { readonly workspaceId: string; readonly projectId: string } {
    return { workspaceId: this.workspaceId, projectId: this.projectId };
  }

  /** Lädt Nachrichten, Jobs und Vorschläge und beobachtet das Projekt. Einmal pro Ansicht aufrufen. */
  start(workspaceId: string, projectId: string): void {
    this.workspaceId = workspaceId;
    this.projectId = projectId;
    const release = this.stream.follow(projectId);
    this.destroyRef.onDestroy(release);
    this.stream.events
      .pipe(
        filter((event) => event.projectId === projectId),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((event) => {
        switch (event.type) {
          case "messageCreated":
            this.onMessageCreated(event.message);
            this.planRefresh.update((value) => value + 1);
            break;
          case "messageUpdated":
            // Eine Frage wurde beantwortet oder geschlossen: die neue Fassung ersetzt die alte (FR-MCP-03).
            this.onMessageCreated(event.message);
            this.planRefresh.update((value) => value + 1);
            break;
          case "jobUpdated":
            this.upsertJob(event.job);
            this.planRefresh.update((value) => value + 1);
            break;
          case "runnerUpdated":
            // Runner-Ereignisse gehören zum Runner-Abschnitt auf der Projektseite.
            break;
          case "jobOutput":
            // Die Ausgabe lädt die Ansicht selbst (`JobOutputStore`).
            break;
          case "chatsChanged":
            // Die Liste der Chats führt `ProjectChats`.
            break;
        }
      });
    this.started = true;
    this.loadMain();
    this.loadJobs();
    this.loadThreadImages();
    this.refreshCandidates();
  }

  /** Wechselt den angezeigten Chat (`null` = Hauptchat); lädt dessen Verlauf neu. Jobs und Threads bleiben projektweit. */
  selectChat(chatId: string | null): void {
    if (this.chatId() === chatId) {
      return;
    }
    this.chatId.set(chatId);
    this.messages.set([]);
    this.nextCursor.set(null);
    this.loadError.set(null);
    this.postError.set(null);
    if (this.started) {
      this.loadMain();
    }
  }

  /** Vorschläge neu laden, z. B. wenn der Composer den Fokus bekommt (Teams und Agents können sich geändert haben). */
  refreshCandidates(): void {
    this.api
      .listMentionCandidates(this.workspaceId, this.projectId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.candidates.set(response.candidates);
        },
        error: () => {
          // Ohne Vorschläge funktioniert das Schreiben weiterhin; die @mention wird dann von Hand getippt.
        },
      });
  }

  loadOlder(): void {
    const cursor = this.nextCursor();
    if (cursor === null || this.loadingOlder()) {
      return;
    }
    this.loadingOlder.set(true);
    const chatId = this.chatId();
    this.api
      .listMessages(this.workspaceId, this.projectId, { before: cursor, ...(chatId === null ? {} : { chatId }) })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.loadingOlder.set(false);
          if (this.chatId() !== chatId) {
            return;
          }
          this.nextCursor.set(response.nextCursor);
          this.messages.update((current) => mergeMessages(response.messages, current));
        },
        error: (error: unknown) => {
          this.loadingOlder.set(false);
          this.loadError.set(apiErrorMessage(error, "Ältere Nachrichten konnten nicht geladen werden."));
        },
      });
  }

  /** Lädt eine Datei für eine Nachricht hoch (in die Ablage unter `chat/…`); die ID geht danach mit `post` mit. */
  uploadChatFile(name: string, content: Blob): Observable<ProjectFile> {
    return this.api.uploadChatFile(this.workspaceId, this.projectId, name, content);
  }

  /**
   * Schreibt in den Hauptkanal (`threadId` `null`) oder in den Thread eines Jobs, optional mit angehängten Dateien der
   * Ablage. `onSent` läuft bei Erfolg.
   */
  post(body: string, threadId: string | null, onSent: () => void, fileIds: readonly string[] = []): void {
    if (this.posting()) {
      return;
    }
    this.posting.set(true);
    this.postError.set(null);
    this.api
      .postMessage(this.workspaceId, this.projectId, { body, threadId, chatId: threadId === null ? this.chatId() : null, fileIds: [...fileIds] })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (message) => {
          this.posting.set(false);
          this.onMessageCreated(message);
          onSent();
        },
        error: (error: unknown) => {
          this.posting.set(false);
          this.postError.set(apiErrorMessage(error, "Die Nachricht konnte nicht gesendet werden."));
        },
      });
  }

  openThread(rootId: string): void {
    if (this.openThreadId() === rootId) {
      return;
    }
    this.openThreadId.set(rootId);
    this.threadMessages.set([]);
    this.threadError.set(null);
    this.jobActionError.set(null);
    this.openJobDetail.set(undefined);
    this.loadOpenJobDetail();
    this.api
      .listMessages(this.workspaceId, this.projectId, { threadId: rootId })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          if (this.openThreadId() === rootId) {
            this.threadMessages.set(mergeMessages(response.messages, this.threadMessages()));
          }
        },
        error: (error: unknown) => {
          if (this.openThreadId() === rootId) {
            this.threadError.set(apiErrorMessage(error, "Der Thread konnte nicht geladen werden."));
          }
        },
      });
  }

  closeThread(): void {
    this.openThreadId.set(null);
    this.threadMessages.set([]);
    this.openJobDetail.set(undefined);
  }

  /** Erneut starten (FR-JOB-10) für fehlgeschlagene oder abgebrochene Jobs; der neue Job öffnet sich im Thread. */
  retryJob(job: Job): void {
    this.jobActionError.set(null);
    this.api
      .retryJob(this.workspaceId, this.projectId, job.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (created) => {
          this.upsertJob(created);
          this.openThread(created.threadRootMessageId);
        },
        error: (error: unknown) => {
          this.jobActionError.set(apiErrorMessage(error, "Der Auftrag konnte nicht erneut gestartet werden."));
        },
      });
  }

  /** Umverteilen eines wartenden Jobs (FR-KOOR-04); der Job bleibt in der Queue und bekommt den neuen Agent. */
  retargetJob(job: Job, target: string): void {
    this.jobActionError.set(null);
    this.api
      .retargetJob(this.workspaceId, this.projectId, job.id, { target })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (updated) => {
          this.upsertJob(updated);
        },
        error: (error: unknown) => {
          this.jobActionError.set(apiErrorMessage(error, "Der Auftrag konnte nicht umverteilt werden."));
        },
      });
  }

  /**
   * Ablauf archivieren oder zurückholen (nur Darstellung). Die Jobs werden sofort lokal umgestellt und mit der Antwort
   * des Servers abgeglichen; schlägt der Aufruf fehl, gilt wieder der alte Stand.
   */
  archiveFlow(jobs: readonly Job[], archived: boolean): void {
    this.flowArchiveError.set(null);
    const before = new Map(jobs.map((job): [string, Job] => [job.id, job]));
    const archivedAt = archived ? new Date().toISOString() : null;
    this.jobs.update((current) => current.map((job) => (before.has(job.id) ? { ...job, flowArchivedAt: archivedAt } : job)));
    this.api
      .archiveJobFlow(this.workspaceId, this.projectId, { jobIds: [...before.keys()], archived })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          const updated = new Map(response.jobs.map((job): [string, Job] => [job.id, job]));
          this.jobs.update((current) => current.map((job) => updated.get(job.id) ?? job));
        },
        error: (error: unknown) => {
          this.jobs.update((current) => current.map((job) => (before.has(job.id) ? { ...job, flowArchivedAt: before.get(job.id)?.flowArchivedAt ?? null } : job)));
          this.flowArchiveError.set(apiErrorMessage(error, archived ? "Der Ablauf konnte nicht archiviert werden." : "Der Ablauf konnte nicht zurückgeholt werden."));
        },
      });
  }

  /** Abbrechen (FR-JOB-08). Der Server prüft die Berechtigung; eine 403-Meldung wird angezeigt. */
  cancelJob(job: Job): void {
    this.jobActionError.set(null);
    this.api
      .cancelJob(this.workspaceId, this.projectId, job.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (updated) => {
          this.upsertJob(updated);
        },
        error: (error: unknown) => {
          this.jobActionError.set(apiErrorMessage(error, "Der Auftrag konnte nicht abgebrochen werden."));
        },
      });
  }

  /** Freigeben und mergen (FR-MERGE-03). Der Server prüft Berechtigung und Zustand; seine Meldung wird angezeigt. */
  approveChangeSet(job: Job): void {
    this.runChangeSetAction(
      job,
      (workspaceId, projectId) => this.api.approveChangeSet(workspaceId, projectId, job.id),
      "Das Change Set konnte nicht freigegeben werden.",
    );
  }

  /** Stand der PRs neu abfragen (FR-CHAT-06). */
  refreshChangeSet(job: Job): void {
    this.runChangeSetAction(
      job,
      (workspaceId, projectId) => this.api.refreshChangeSet(workspaceId, projectId, job.id),
      "Der Status konnte nicht aktualisiert werden.",
    );
  }

  /** Konfliktjob (FR-MERGE-05): der neue Job öffnet sich im Thread. */
  resolveConflicts(job: Job): void {
    this.jobActionError.set(null);
    this.changeSetBusy.set(true);
    this.api
      .startConflictJob(this.workspaceId, this.projectId, job.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (created) => {
          this.changeSetBusy.set(false);
          this.upsertJob(created);
          this.openThread(created.threadRootMessageId);
        },
        error: (error: unknown) => {
          this.changeSetBusy.set(false);
          this.jobActionError.set(apiErrorMessage(error, "Der Konfliktjob konnte nicht gestartet werden."));
        },
      });
  }

  private runChangeSetAction(
    job: Job,
    request: (workspaceId: string, projectId: string) => Observable<ChangeSet>,
    fallback: string,
  ): void {
    this.jobActionError.set(null);
    this.changeSetBusy.set(true);
    request(this.workspaceId, this.projectId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.changeSetBusy.set(false);
          this.loadOpenJobDetailFor(job.id);
        },
        error: (error: unknown) => {
          this.changeSetBusy.set(false);
          this.jobActionError.set(apiErrorMessage(error, fallback));
          this.loadOpenJobDetailFor(job.id);
        },
      });
  }

  /** Lädt das Detail neu, wenn der Job noch offen ist. */
  private loadOpenJobDetailFor(jobId: string): void {
    if (this.openJob()?.id === jobId) {
      this.loadOpenJobDetail();
    }
  }

  private loadMain(): void {
    const chatId = this.chatId();
    this.api
      .listMessages(this.workspaceId, this.projectId, chatId === null ? {} : { chatId })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          if (this.chatId() !== chatId) {
            return;
          }
          this.messages.set(mergeMessages(response.messages, this.messages()));
          this.nextCursor.set(response.nextCursor);
          this.loadError.set(null);
        },
        error: (error: unknown) => {
          this.loadError.set(apiErrorMessage(error, "Der Chat konnte nicht geladen werden."));
        },
      });
  }

  private loadThreadImages(): void {
    this.api
      .listThreadImages(this.workspaceId, this.projectId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.threadImageList.update((current) => mergeThreadImages(response.images, current));
        },
        error: () => {
          // Ohne Vorschau bleiben die Bilder im Thread sichtbar.
        },
      });
  }

  private loadJobs(): void {
    this.api
      .listJobs(this.workspaceId, this.projectId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          for (const job of response.jobs) {
            this.upsertJob(job);
          }
        },
        error: () => {
          // Chips zeigen dann nur «Auftrag»; Details lädt der Thread bei Bedarf.
        },
      });
  }

  private onMessageCreated(message: ChatMessage): void {
    // Neue Nachrichten anderer Chats gehören nicht hierher; eine geänderte übernommene Nachricht (Fork) schon.
    if (message.threadId === null && (message.chatId === this.chatId() || this.messages().some((existing) => existing.id === message.id))) {
      this.messages.update((current) => mergeMessages([message], current));
    } else if (message.threadId === this.openThreadId()) {
      this.threadMessages.update((current) => mergeMessages([message], current));
    }
    const threadId = message.threadId;
    if (threadId !== null && message.attachments.length > 0) {
      const images = message.attachments.map((attachment): ThreadImage => ({ threadId, messageId: message.id, attachment }));
      this.threadImageList.update((current) => mergeThreadImages(images, current));
    }
    if (message.jobId !== null && this.jobById().get(message.jobId) === undefined) {
      this.fetchJob(message.jobId);
    }
    // Ein Zwischenstand des Agents erscheint sofort an der Job-Karte im Hauptkanal, ohne auf `jobUpdated` zu warten.
    const job = message.jobId === null ? undefined : this.jobById().get(message.jobId);
    if (job !== undefined) {
      const updated = withLatestReply(job, message);
      if (updated !== job) {
        this.jobs.update((current) => current.map((existing) => (existing.id === job.id ? updated : existing)));
      }
    }
  }

  private fetchJob(jobId: string): void {
    this.api
      .getJob(this.workspaceId, this.projectId, jobId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (job) => {
          this.upsertJob(job);
        },
        error: () => {
          // Ohne Details bleibt der Chip bei «Auftrag».
        },
      });
  }

  /** Lädt das Detail des Jobs im offenen Thread (Change Set, Zusammenfassung). */
  private loadOpenJobDetail(): void {
    const job = this.openJob();
    if (job === undefined) {
      return;
    }
    this.api
      .getJob(this.workspaceId, this.projectId, job.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (detail) => {
          if (this.openJob()?.id === detail.id) {
            this.openJobDetail.set(detail);
          }
        },
        error: () => {
          // Ohne Detail fehlt nur der Change Set; der Thread bleibt benutzbar.
        },
      });
  }

  private upsertJob(job: Job): void {
    this.jobs.update((current) => [...current.filter((existing) => existing.id !== job.id), job].sort((a, b) => a.number - b.number));
    if (this.openJob()?.id === job.id) {
      this.loadOpenJobDetail();
    }
  }
}

/**
 * Fügt Nachrichten zusammen, ohne Doppelte, aufsteigend nach Erstellungszeit. Bei gleicher ID gewinnt die neue Fassung
 * (`incoming`), damit z. B. der Status einer Frage nach einer Änderung aktuell wird.
 */
export function mergeMessages(incoming: readonly ChatMessage[], current: readonly ChatMessage[]): ChatMessage[] {
  const byId = new Map<string, ChatMessage>();
  for (const message of [...current, ...incoming]) {
    byId.set(message.id, message);
  }
  return [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** Fügt Thread-Bilder ohne Doppelte (nach Bild-ID) an; die Reihenfolge bleibt die des Eintreffens. */
export function mergeThreadImages(incoming: readonly ThreadImage[], current: readonly ThreadImage[]): ThreadImage[] {
  const known = new Set(current.map((image) => image.attachment.id));
  return [...current, ...incoming.filter((image) => !known.has(image.attachment.id))];
}
