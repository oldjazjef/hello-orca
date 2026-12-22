import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { TestBed } from "@angular/core/testing";
import type { ChatMessage } from "@orca/protocol";
import { fakeStreamProviders } from "../realtime/stream-test-helpers";
import { ChatStore } from "./chat-store";

const WORKSPACE = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";
const PROJECT = "33333333-3333-4333-8333-333333333333";
const CHAT = "55555555-5555-4555-8555-555555555555";
const BASE = `/api/workspaces/${WORKSPACE}/projects/${PROJECT}`;

function message(id: string, chatId: string | null, body: string): ChatMessage {
  return {
    id,
    projectId: PROJECT,
    threadId: null,
    chatId,
    kind: "human",
    authorUserId: null,
    authorName: "Ada",
    authorAgentId: null,
    body,
    mentions: [],
    jobId: null,
    question: null,
    planId: null,
    attachments: [],
    files: [],
    knowledgeHint: null,
    createdAt: `2026-12-16T09:0${id.slice(-1)}:00.000Z`,
  };
}

describe("ChatStore with own chats", () => {
  let http: HttpTestingController;
  let store: ChatStore;
  let sockets: ReturnType<typeof fakeStreamProviders>["sockets"];

  beforeEach(() => {
    const fake = fakeStreamProviders();
    sockets = fake.sockets;
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), ChatStore, ...fake.providers] });
    http = TestBed.inject(HttpTestingController);
    store = TestBed.inject(ChatStore);
  });

  afterEach(() => {
    http.verify();
  });

  function start(chatId: string | null): void {
    store.selectChat(chatId);
    store.start(WORKSPACE, PROJECT);
    http.expectOne(`${BASE}/jobs`).flush({ jobs: [] });
    http.expectOne(`${BASE}/thread-images`).flush({ images: [] });
    http.expectOne(`${BASE}/mention-candidates`).flush({ candidates: [] });
    http.expectOne(`${BASE}/context-mention-candidates?files=true`).flush({ candidates: [] });
  }

  it("loads the history of the chosen chat and posts into that chat", () => {
    start(CHAT);
    http.expectOne(`${BASE}/messages?chatId=${CHAT}`).flush({ messages: [message("00000000-0000-4000-8000-000000000001", null, "Inherited")], nextCursor: null });
    expect(store.messages().map((entry) => entry.body)).toEqual(["Inherited"]);

    store.post("Hello", null, () => undefined);
    const request = http.expectOne(`${BASE}/messages`);
    expect(request.request.body).toMatchObject({ body: "Hello", threadId: null, chatId: CHAT });
    request.flush(message("00000000-0000-4000-8000-000000000002", CHAT, "Hello"));
    expect(store.messages().map((entry) => entry.body)).toEqual(["Inherited", "Hello"]);
  });

  it("shows only new messages of the own chat live", () => {
    start(null);
    http.expectOne(`${BASE}/messages`).flush({ messages: [], nextCursor: null });
    sockets[0]?.open();
    sockets[0]?.receive({ type: "messageCreated", projectId: PROJECT, message: message("00000000-0000-4000-8000-000000000003", CHAT, "Anderer Chat") });
    sockets[0]?.receive({ type: "messageCreated", projectId: PROJECT, message: message("00000000-0000-4000-8000-000000000004", null, "Hauptchat") });
    expect(store.messages().map((entry) => entry.body)).toEqual(["Hauptchat"]);

    // Switch to the own chat: the history is reloaded.
    store.selectChat(CHAT);
    expect(store.messages()).toEqual([]);
    http.expectOne(`${BASE}/messages?chatId=${CHAT}`).flush({ messages: [message("00000000-0000-4000-8000-000000000003", CHAT, "Anderer Chat")], nextCursor: null });
    expect(store.messages().map((entry) => entry.body)).toEqual(["Anderer Chat"]);
  });
});
