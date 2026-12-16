import type { ChatMessage, Job } from "@orca/protocol";
import { jobChipText, jobNumberLabel, jobProgressText, jobStatusDisplay, usageLimitText, withLatestReply } from "./job-labels";

const ROOT_ID = "9a8b7c6d-1111-4222-8333-444455556666";
const JOB_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function job(overrides: Partial<Job>): Job {
  return {
    id: JOB_ID,
    projectId: "5b0f7a0e-8f0e-4c53-8f6d-1d2e3f4a5b6c",
    number: 3,
    agentId: null,
    agentHandle: "koordinator",
    agentName: "Koordinator",
    teamId: null,
    teamName: "Koordination",
    model: null,
    instruction: "Mach das Login schöner",
    repositoryAliases: [],
    createdById: null,
    createdByName: null,
    priority: 0,
    status: "queued",
    runnerId: null,
    hostName: null,
    runnerOwnerName: null,
    queueReason: null,
    waitingForLogin: null,
    usageLimitUntil: null,
    error: null,
    threadRootMessageId: ROOT_ID,
    branch: "orca/job-3",
    attempt: 1,
    retryOfJobId: null,
    requestedByJobId: null,
    coordinator: true,
    activity: null,
    latestReply: null,
    changeSetStatus: null,
    dependsOnJobIds: [],
    plannedByJobId: null,
    reviewsJobId: null,
    closedAt: null,
    closeReason: null,
    flowArchivedAt: null,
    usage: null,
    createdAt: "2026-12-08T10:00:00.000Z",
    startedAt: null,
    finishedAt: null,
    ...overrides,
  };
}

function agentMessage(overrides: Partial<ChatMessage>): ChatMessage {
  return {
    id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    projectId: "5b0f7a0e-8f0e-4c53-8f6d-1d2e3f4a5b6c",
    threadId: ROOT_ID,
    chatId: null,
    kind: "agent",
    authorUserId: null,
    authorAgentId: null,
    authorName: "Koordinator",
    body: "Alles klar, ich schaue mir das Login an.",
    mentions: [],
    jobId: JOB_ID,
    question: null,
    planId: null,
    attachments: [],
    files: [],
    createdAt: "2026-12-08T10:00:20.000Z",
    ...overrides,
  };
}

describe("jobProgressText (wo die Arbeit steht)", () => {
  it("bestätigt sofort, dass die Nachricht angekommen ist", () => {
    expect(jobProgressText(job({}))).toBe("Koordinator hat die Nachricht erhalten und wartet auf einen freien Runner");
    expect(jobProgressText(job({ queueReason: "Wartet auf #2" }))).toBe("Wartet auf #2");
    expect(jobProgressText(job({ queueReason: "Alle Runner sind ausgelastet." }))).toBe("Wartet: Alle Runner sind ausgelastet.");
  });

  it("zeigt Start, Tätigkeit und Rückfrage", () => {
    expect(jobProgressText(job({ status: "assigned", hostName: "Eme_Mini_Home" }))).toBe("Koordinator startet auf Eme_Mini_Home");
    expect(jobProgressText(job({ status: "running" }))).toBe("Koordinator liest sich ein");
    expect(jobProgressText(job({ status: "running", activity: "Liest README.md" }))).toBe("Liest README.md");
    expect(jobProgressText(job({ status: "waiting_for_input" }))).toBe("Wartet auf eine Antwort im Thread");
  });

  it("zeigt nichts mehr, wenn der Job fertig ist", () => {
    expect(jobProgressText(job({ status: "succeeded", activity: "Liest README.md" }))).toBeUndefined();
  });
});

describe("withLatestReply (Zwischenstand an der Job-Karte)", () => {
  it("übernimmt eine neue Agent-Nachricht aus dem Thread des Jobs", () => {
    const updated = withLatestReply(job({}), agentMessage({}));
    expect(updated.latestReply).toEqual({ messageId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", body: "Alles klar, ich schaue mir das Login an.", createdAt: "2026-12-08T10:00:20.000Z" });
  });

  it("ignoriert Plan-Nachrichten, Statusmeldungen, fremde Jobs und ältere Nachrichten", () => {
    const original = job({ latestReply: { messageId: "x", body: "neu", createdAt: "2026-12-08T10:05:00.000Z" } });
    expect(withLatestReply(original, agentMessage({}))).toBe(original);
    const empty = job({});
    expect(withLatestReply(empty, agentMessage({ planId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee" }))).toBe(empty);
    expect(withLatestReply(empty, agentMessage({ kind: "job_status" }))).toBe(empty);
    expect(withLatestReply(empty, agentMessage({ jobId: "ffffffff-ffff-4fff-8fff-ffffffffffff" }))).toBe(empty);
  });
});

describe("jobStatusDisplay (Ergebnis statt nur Laufstatus)", () => {
  it("zeigt einen vom Koordinator geschlossenen Job als «Geschlossen» statt Fehler oder Konflikt", () => {
    const closedAt = "2026-12-08T19:00:00.000Z";
    expect(jobStatusDisplay({ status: "failed", changeSetStatus: null, closedAt })).toEqual({ label: "Geschlossen", variant: "neutral" });
    expect(jobStatusDisplay({ status: "succeeded", changeSetStatus: "conflict", closedAt })).toEqual({ label: "Geschlossen", variant: "neutral" });
    expect(jobChipText(job({ status: "cancelled", closedAt }))).toBe("#3 · Geschlossen");
  });
  it("zeigt einen erfolgreichen Lauf mit Merge-Konflikt rot als Konflikt", () => {
    expect(jobStatusDisplay({ status: "succeeded", changeSetStatus: "conflict" })).toEqual({ label: "Konflikt", variant: "danger" });
    expect(jobChipText({ number: 20, status: "succeeded", changeSetStatus: "conflict", usageLimitUntil: null })).toBe("#20 · Konflikt");
  });

  it("zeigt gescheiterte, laufende und fertige Merges", () => {
    expect(jobStatusDisplay({ status: "succeeded", changeSetStatus: "failed" })).toEqual({ label: "Merge fehlgeschlagen", variant: "danger" });
    expect(jobStatusDisplay({ status: "succeeded", changeSetStatus: "merging" })).toEqual({ label: "Wird gemergt", variant: "warning" });
    expect(jobStatusDisplay({ status: "succeeded", changeSetStatus: "merged" })).toEqual({ label: "Gemergt", variant: "success" });
  });

  it("bleibt bei offenem oder fehlendem Change Set beim Laufstatus", () => {
    expect(jobStatusDisplay({ status: "succeeded", changeSetStatus: "open" })).toEqual({ label: "Erfolgreich", variant: "success" });
    expect(jobStatusDisplay({ status: "succeeded", changeSetStatus: null })).toEqual({ label: "Erfolgreich", variant: "success" });
    expect(jobStatusDisplay({ status: "failed", changeSetStatus: "conflict" })).toEqual({ label: "Fehlgeschlagen", variant: "danger" });
  });
});

describe("Wartet auf Nutzungsvolumen", () => {
  // Ortszeit des Browsers: Die Zeitpunkte entstehen aus lokalen Bestandteilen, damit der Test in jeder Zeitzone gilt.
  const now = new Date(2026, 11, 8, 10, 0).getTime();
  const sameDay = new Date(2026, 11, 8, 15, 4).toISOString();
  const nextDay = new Date(2026, 11, 9, 15, 4).toISOString();

  it("zeigt wartende Jobs mit Nutzungslimit gelb statt als gewöhnliche Warteschlange", () => {
    expect(jobStatusDisplay({ status: "queued", changeSetStatus: null, usageLimitUntil: sameDay })).toEqual({ label: "Wartet auf Nutzungsvolumen", variant: "warning" });
    expect(jobStatusDisplay({ status: "queued", changeSetStatus: null, usageLimitUntil: null })).toEqual({ label: "In der Warteschlange", variant: "neutral" });
    expect(jobChipText(job({ number: 7, usageLimitUntil: sameDay }))).toBe("#7 · Wartet auf Nutzungsvolumen");
  });

  it("nennt den Zeitpunkt in Ortszeit, an einem anderen Tag mit Datum", () => {
    expect(usageLimitText({ usageLimitUntil: sameDay }, now)).toBe("Weiter um 15:04");
    expect(usageLimitText({ usageLimitUntil: nextDay }, now)).toBe("Weiter am 9.12. um 15:04");
    expect(usageLimitText({ usageLimitUntil: null }, now)).toBeUndefined();
  });

  it("hängt den Zeitpunkt an den Fortschrittstext", () => {
    expect(jobProgressText(job({ queueReason: "Wartet auf Nutzungsvolumen (Claude) bis ca. 14:04 UTC", usageLimitUntil: sameDay }), now)).toBe(
      `Weiter um 15:04 · ${job({}).agentName} wartet auf Nutzungsvolumen`,
    );
  });
});

describe("jobNumberLabel", () => {
  it("zeigt ab dem zweiten Versuch die Nummer mit Versuch", () => {
    expect(jobNumberLabel({ number: 19, attempt: 1 })).toBe("#19");
    expect(jobNumberLabel({ number: 19, attempt: 2 })).toBe("#19 (Versuch 2)");
    expect(jobChipText({ number: 19, attempt: 3, status: "queued", changeSetStatus: null })).toBe("#19 (Versuch 3) · In der Warteschlange");
  });
});
