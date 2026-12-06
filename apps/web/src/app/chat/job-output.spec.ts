import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { TestBed } from "@angular/core/testing";
import type { JobOutputEntry } from "@orca/protocol";
import { fakeStreamProviders, type FakeStreamSocket } from "../realtime/stream-test-helpers";
import { ProjectStream } from "../realtime/project-stream";
import { JobOutputStore, lastOutputSeq, mergeOutputEntries, splitToolText } from "./job-output";

const WORKSPACE_ID = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";
const PROJECT_ID = "5b0f7a0e-8f0e-4c53-8f6d-1d2e3f4a5b6c";
const JOB_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OUTPUT_URL = `/api/workspaces/${WORKSPACE_ID}/projects/${PROJECT_ID}/jobs/${JOB_ID}/output`;

function entry(seq: number, text: string, kind: JobOutputEntry["chunks"][number]["kind"] = "text"): JobOutputEntry {
  return { seq, chunks: [{ kind, text }], createdAt: "2026-12-06T10:00:00.000Z" };
}

describe("Ausgabe-Blöcke zusammenführen (FR-SRV-09)", () => {
  it("entfernt Duplikate je seq (der zuerst gesehene gilt) und sortiert aufsteigend", () => {
    const merged = mergeOutputEntries([entry(2, "zwei"), entry(1, "eins")], [entry(2, "ANDERS"), entry(3, "drei")]);
    expect(merged.map((item) => item.seq)).toEqual([1, 2, 3]);
    expect(merged[1]?.chunks[0]?.text).toBe("zwei");
  });

  it("liefert den höchsten bekannten seq als Cursor", () => {
    expect(lastOutputSeq([])).toBe(0);
    expect(lastOutputSeq([entry(1, "a"), entry(4, "b")])).toBe(4);
  });

  it("trennt Werkzeugname und Argumente", () => {
    expect(splitToolText("Read src/a.ts")).toEqual({ name: "Read", args: "src/a.ts" });
    expect(splitToolText("Bash")).toEqual({ name: "Bash", args: "" });
  });
});

describe("JobOutputStore", () => {
  let http: HttpTestingController;
  let store: JobOutputStore;
  let sockets: FakeStreamSocket[];
  let stream: ProjectStream;

  beforeEach(() => {
    const fake = fakeStreamProviders();
    sockets = fake.sockets;
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting(), JobOutputStore, ...fake.providers],
    });
    http = TestBed.inject(HttpTestingController);
    store = TestBed.inject(JobOutputStore);
    // Wie im Chat: Die Projektansicht abonniert das Projekt; der Socket entsteht dabei.
    stream = TestBed.inject(ProjectStream);
    stream.follow(PROJECT_ID);
  });

  afterEach(() => {
    http.verify();
  });

  function jobOutputEvent(seq: number): void {
    const socket = sockets[0];
    if (socket === undefined) {
      throw new Error("Kein Stream-Socket");
    }
    socket.receive({ type: "jobOutput", projectId: PROJECT_ID, jobId: JOB_ID, seq });
  }

  it("lädt die vorhandene Ausgabe seitenweise, bis keine Seite mehr folgt", () => {
    store.start(WORKSPACE_ID, PROJECT_ID, JOB_ID);
    http.expectOne((req) => req.url === OUTPUT_URL && req.params.get("afterSeq") === "0").flush({ entries: [entry(1, "a"), entry(2, "b")], nextAfterSeq: 2 });
    http.expectOne((req) => req.url === OUTPUT_URL && req.params.get("afterSeq") === "2").flush({ entries: [entry(3, "c")], nextAfterSeq: null });
    expect(store.entries().map((item) => item.seq)).toEqual([1, 2, 3]);
    expect(store.loading()).toBe(false);
  });

  it("hängt neue Blöcke nach einem jobOutput-Ereignis an und ignoriert bekannte seq", () => {
    store.start(WORKSPACE_ID, PROJECT_ID, JOB_ID);
    http.expectOne((req) => req.url === OUTPUT_URL).flush({ entries: [entry(1, "a")], nextAfterSeq: null });

    jobOutputEvent(1); // bereits bekannt: kein Nachladen
    http.expectNone((req) => req.url === OUTPUT_URL);

    jobOutputEvent(2);
    http.expectOne((req) => req.url === OUTPUT_URL && req.params.get("afterSeq") === "1").flush({ entries: [entry(2, "b")], nextAfterSeq: null });
    expect(store.entries().map((item) => item.seq)).toEqual([1, 2]);
  });

  it("fasst mehrere Ereignisse während eines Ladevorgangs zu einem Nachladen zusammen", () => {
    store.start(WORKSPACE_ID, PROJECT_ID, JOB_ID);
    http.expectOne((req) => req.url === OUTPUT_URL).flush({ entries: [], nextAfterSeq: null });
    jobOutputEvent(1);
    jobOutputEvent(2);
    jobOutputEvent(3);
    const pending = http.match((req) => req.url === OUTPUT_URL);
    expect(pending).toHaveLength(1);
    pending[0]?.flush({ entries: [entry(1, "a"), entry(2, "b"), entry(3, "c")], nextAfterSeq: null });
    expect(store.entries()).toHaveLength(3);
  });
});
