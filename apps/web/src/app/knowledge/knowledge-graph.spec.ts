import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import type { KnowledgeGraphResponse } from "@orca/protocol";
import { ProjectStream } from "../realtime/project-stream";
import { fakeStreamProviders, type FakeStreamSocket } from "../realtime/stream-test-helpers";
import { hostElement } from "../test-dom";
import type { KnowledgeBase } from "./knowledge-api";
import { KnowledgeGraph } from "./knowledge-graph";
import { PROJECT_ID, WORKSPACE_ID } from "./knowledge-test-helpers";

const BASE: KnowledgeBase = { kind: "project", workspaceId: WORKSPACE_ID, projectId: PROJECT_ID };
const URL = `/api/workspaces/${WORKSPACE_ID}/projects/${PROJECT_ID}/knowledge/graph`;
const A = "00000000-0000-4000-8000-0000000000a1";
const B = "00000000-0000-4000-8000-0000000000a2";
const C = "00000000-0000-4000-8000-0000000000a3";
const EDGE = "00000000-0000-4000-8000-0000000000e1";

function response(overrides: Partial<KnowledgeGraphResponse> = {}): KnowledgeGraphResponse {
  const node = (id: string, title: string, kind: "rule" | "decision" | "requirement", clusterId: number) => ({
    id,
    kind,
    status: "approved" as const,
    title,
    scope: "project" as const,
    projectId: PROJECT_ID,
    degree: 1,
    createdAt: "2026-10-01T10:00:00.000Z",
    updatedAt: "2026-10-01T10:00:00.000Z",
    stale: false,
    clusterId,
  });
  return {
    nodes: [node(A, "Strict TypeScript", "rule", 0), node(B, "Use Postgres", "decision", 0), node(C, "Export as PDF", "requirement", 1)],
    edges: [{ id: EDGE, from: A, to: B, kind: "justifies" }],
    metrics: {
      nodeCount: 3,
      edgeCount: 1,
      density: 0.33,
      clusters: [
        { id: 0, size: 2, label: "typescript", density: 1 },
        { id: 1, size: 1, label: "", density: 0 },
      ],
      gaps: [{ entryId: C, reason: "requirement_not_implemented" }],
      contradictions: [],
      stale: [{ entryId: B, days: 120 }],
      bridges: [],
    },
    truncated: false,
    total: 3,
    range: { from: "2026-10-01T10:00:00.000Z", to: "2026-12-01T10:00:00.000Z" },
    projects: [{ id: PROJECT_ID, name: "Web shop" }],
    ...overrides,
  };
}

describe("KnowledgeGraph", () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<KnowledgeGraph>;
  let sockets: FakeStreamSocket[];

  function setup(): HTMLElement {
    const stream = fakeStreamProviders();
    sockets = stream.sockets;
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), stream.providers] });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(KnowledgeGraph);
    fixture.componentRef.setInput("base", BASE);
    fixture.detectChanges();
    return hostElement(fixture);
  }

  afterEach(() => {
    http.verify();
  });

  it("loads the graph and shows counts, density, clusters and the lists of the metrics", () => {
    const element = setup();
    http.expectOne((request) => request.url === URL && request.params.get("scope") === "all").flush(response());
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=graph-count]")?.textContent).toContain("3 entries · 1 relations");
    expect(element.querySelector("[data-testid=graph-density]")?.textContent).toContain("33 %");
    const clusters = element.querySelectorAll("[data-testid=graph-cluster]");
    expect(clusters).toHaveLength(2);
    expect(clusters[0]?.textContent).toContain("typescript");
    expect(element.querySelector("[data-testid=graph-gaps]")?.textContent).toContain("Export as PDF");
    expect(element.querySelector("[data-testid=graph-gaps]")?.textContent).toContain("Requirement that nothing implements");
    expect(element.querySelector("[data-testid=graph-stale]")?.textContent).toContain("120 days");
    expect(element.querySelector("[data-testid=graph-legend]")?.textContent).toContain("Rule");
  });

  it("opens the entry of a metric row", () => {
    const element = setup();
    const selected: (string | null)[] = [];
    fixture.componentInstance.entrySelect.subscribe((id) => selected.push(id));
    http.expectOne((request) => request.url === URL).flush(response());
    fixture.detectChanges();
    element.querySelector<HTMLButtonElement>("[data-testid=graph-gaps] button")?.click();
    expect(selected).toEqual([C]);
  });

  it("reloads with the filters the person picked", () => {
    const element = setup();
    http.expectOne((request) => request.url === URL).flush(response());
    const kind = element.querySelector<HTMLSelectElement>("[data-testid=graph-filter-kind]");
    if (kind !== null) {
      kind.value = "rule";
      kind.dispatchEvent(new Event("change"));
    }
    http.expectOne((request) => request.url === URL && request.params.get("kind") === "rule").flush(response());
  });

  it("says so when the graph is truncated and when there is nothing to draw", () => {
    const element = setup();
    http.expectOne((request) => request.url === URL).flush(response({ truncated: true, total: 2500 }));
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=graph-truncated]")?.textContent).toContain("2500");

    const empty = response({ nodes: [], edges: [], range: null, truncated: false, total: 0 });
    const kind = element.querySelector<HTMLSelectElement>("[data-testid=graph-filter-kind]");
    if (kind !== null) {
      kind.value = "rule";
      kind.dispatchEvent(new Event("change"));
    }
    http.expectOne((request) => request.url === URL && request.params.get("kind") === "rule").flush(empty);
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=graph-empty]")).not.toBeNull();
  });

  it("reloads when the knowledge of the project changes", async () => {
    vi.useFakeTimers();
    try {
      setup();
      http.expectOne((request) => request.url === URL).flush(response());
      // The project page follows the project; the graph only listens to the events.
      TestBed.inject(ProjectStream).follow(PROJECT_ID);
      sockets[0]?.open();
      sockets[0]?.receive({ type: "knowledgeChanged", projectId: PROJECT_ID });
      await vi.advanceTimersByTimeAsync(500);
      http.expectOne((request) => request.url === URL).flush(response());
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows a load error", () => {
    const element = setup();
    http.expectOne((request) => request.url === URL).flush({}, { status: 500, statusText: "Server Error" });
    fixture.detectChanges();
    expect(element.querySelector("[role=alert]")).not.toBeNull();
  });
});
