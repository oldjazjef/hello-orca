import { TestBed } from "@angular/core/testing";
import type { ProjectEvent } from "@orca/protocol";
import { ProjectStream, projectStreamUrl, RECONNECT_MAX_MS, reconnectDelay } from "./project-stream";
import { type FakeStreamSocket, fakeStreamProviders } from "./stream-test-helpers";

const PROJECT = "5b0f7a0e-8f0e-4c53-8f6d-1d2e3f4a5b6c";
const OTHER_PROJECT = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";
const MESSAGE = {
  id: "9a8b7c6d-1111-4222-8333-444455556666",
  projectId: PROJECT,
  threadId: null,
  kind: "human",
  authorUserId: null,
  authorName: "Ada",
  authorAgentId: null,
  question: null,
  body: "hallo",
  mentions: [],
  jobId: null,
  planId: null,
  attachments: [],
  files: [],
  createdAt: "2026-12-06T10:00:00.000Z",
};

describe("ProjectStream", () => {
  let sockets: FakeStreamSocket[];
  let stream: ProjectStream;
  let events: ProjectEvent[];

  beforeEach(() => {
    vi.useFakeTimers();
    const provided = fakeStreamProviders();
    sockets = provided.sockets;
    TestBed.configureTestingModule({ providers: provided.providers });
    stream = TestBed.inject(ProjectStream);
    events = [];
    stream.events.subscribe((event) => events.push(event));
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
  });

  describe("Hilfsfunktionen", () => {
    it("wählt ws oder wss passend zur Seite und behält Host und Pfad", () => {
      expect(projectStreamUrl({ protocol: "https:", host: "orca.example.com" })).toBe("wss://orca.example.com/api/projects/stream");
      expect(projectStreamUrl({ protocol: "http:", host: "localhost:4200" })).toBe("ws://localhost:4200/api/projects/stream");
    });

    it("wartet exponentiell, höchstens 30 Sekunden", () => {
      expect([0, 1, 2, 3].map((attempt) => reconnectDelay(attempt))).toEqual([500, 1000, 2000, 4000]);
      expect(reconnectDelay(20)).toBe(RECONNECT_MAX_MS);
    });
  });

  it("öffnet den Socket beim ersten Abo und abonniert nach dem Öffnen", () => {
    expect(sockets).toHaveLength(0);
    stream.follow(PROJECT);
    expect(sockets).toHaveLength(1);
    expect(sockets[0]?.sent).toEqual([]);
    sockets[0]?.open();
    expect(sockets[0]?.sent).toEqual([{ type: "subscribe", projectIds: [PROJECT] }]);
    expect(stream.status()).toBe("open");
  });

  it("parst gültige Ereignisse und verwirft ungültige, Bestätigungen und Fehler", () => {
    stream.follow(PROJECT);
    const socket = sockets[0];
    socket?.open();
    socket?.receive({ type: "messageCreated", projectId: PROJECT, message: MESSAGE });
    socket?.receive({ type: "subscribed", projectIds: [PROJECT] });
    socket?.receive({ type: "error", code: "forbidden", message: "Kein Zugriff", projectIds: [OTHER_PROJECT] });
    socket?.receive({ type: "messageCreated", projectId: PROJECT, message: { ...MESSAGE, kind: "unbekannt" } });
    socket?.receive({ type: "chatsChanged", projectId: PROJECT });
    socket?.receive({ type: "jobUpdated", projectId: PROJECT, job: { id: "kaputt" } });
    socket?.onmessage?.(new MessageEvent("message", { data: "kein json {" }));
    expect(events).toEqual([{ type: "messageCreated", projectId: PROJECT, message: { ...MESSAGE, chatId: null } }, { type: "chatsChanged", projectId: PROJECT }]);
  });

  it("verbindet nach einem Abbruch neu und abonniert alle Projekte erneut", () => {
    stream.follow(PROJECT);
    stream.follow(OTHER_PROJECT);
    sockets[0]?.open();
    expect(sockets[0]?.sent).toEqual([{ type: "subscribe", projectIds: [PROJECT, OTHER_PROJECT] }]);

    sockets[0]?.drop();
    expect(stream.status()).toBe("reconnecting");
    vi.advanceTimersByTime(499);
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(2);

    sockets[1]?.open();
    expect(sockets[1]?.sent).toEqual([{ type: "subscribe", projectIds: [PROJECT, OTHER_PROJECT] }]);
    expect(stream.status()).toBe("open");
  });

  it("wartet bei wiederholtem Fehlschlag länger und setzt den Zähler nach dem Öffnen zurück", () => {
    stream.follow(PROJECT);
    sockets[0]?.drop();
    vi.advanceTimersByTime(500);
    expect(sockets).toHaveLength(2);
    sockets[1]?.drop();
    vi.advanceTimersByTime(999);
    expect(sockets).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(3);
    sockets[2]?.open();
    sockets[2]?.drop();
    vi.advanceTimersByTime(500);
    expect(sockets).toHaveLength(4);
  });

  it("beendet das Abo erst, wenn die letzte Ansicht das Projekt freigibt", () => {
    const releaseFirst = stream.follow(PROJECT);
    const releaseSecond = stream.follow(PROJECT);
    sockets[0]?.open();
    const sentAfterOpen = sockets[0]?.sent.length ?? 0;
    releaseFirst();
    expect(sockets[0]?.sent).toHaveLength(sentAfterOpen);
    releaseSecond();
    expect(sockets[0]?.sent.at(-1)).toEqual({ type: "unsubscribe", projectIds: [PROJECT] });
    releaseSecond();
    expect(sockets[0]?.sent).toHaveLength(sentAfterOpen + 1);
  });

  it("schliesst den Socket beim Beenden und verbindet nicht mehr neu", () => {
    stream.follow(PROJECT);
    sockets[0]?.open();
    TestBed.resetTestingModule();
    expect(sockets[0]?.closed).toBe(true);
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(1);
  });
});
