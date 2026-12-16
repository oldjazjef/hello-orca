import type { Job } from "@orca/protocol";
import { DEFAULT_METRICS, jobEdges, layoutJobFlows } from "./job-graph-layout";
import { incomingText, jobNodeDetail, jobNodeTone } from "./job-graph";

function id(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

function job(number: number, overrides: Partial<Job> = {}): Job {
  return {
    id: id(number),
    projectId: id(999),
    number,
    attempt: 1,
    agentId: null,
    agentHandle: "coder",
    agentName: "Coder",
    teamId: null,
    teamName: "Entwicklung",
    model: null,
    instruction: `Aufgabe ${String(number)}`,
    repositoryAliases: [],
    createdById: null,
    createdByName: null,
    priority: 0,
    status: "succeeded",
    runnerId: null,
    hostName: null,
    runnerOwnerName: null,
    queueReason: null,
    waitingForLogin: null,
    usageLimitUntil: null,
    error: null,
    threadRootMessageId: id(1000 + number),
    branch: `orca/job-${String(number)}`,
    retryOfJobId: null,
    requestedByJobId: null,
    coordinator: false,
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

/** Plan von #1 (Koordinator): #2 und #3 parallel, #4 nach beiden; #5 repariert #3; #6 ist ein Einzelauftrag. */
function planJobs(): Job[] {
  return [
    job(1, { coordinator: true, agentHandle: "koordinator" }),
    job(2, { plannedByJobId: id(1), status: "running" }),
    job(3, { plannedByJobId: id(1), status: "failed", error: "Tests rot" }),
    job(4, { plannedByJobId: id(1), dependsOnJobIds: [id(2), id(3)], status: "queued", queueReason: "Wartet auf #3" }),
    job(5, { retryOfJobId: id(3), status: "running" }),
    job(6),
  ];
}

describe("jobEdges", () => {
  it("verbindet Plan, Vorgänger und neue Versuche, die Plan-Kante nur ohne Vorgänger", () => {
    const edges = jobEdges(planJobs()).map((edge) => `${String(Number(edge.from.slice(-4)))}>${String(Number(edge.to.slice(-4)))}:${edge.kind}`);
    expect(edges.sort()).toEqual(["1>2:plan", "1>3:plan", "2>4:depends", "3>4:depends", "3>5:retry"]);
  });

  it("ignoriert Verweise auf Jobs ausserhalb der Liste und doppelte Kanten", () => {
    const edges = jobEdges([job(7, { dependsOnJobIds: [id(1)], requestedByJobId: id(1) }), job(8, { dependsOnJobIds: [id(7)], requestedByJobId: id(7) })]);
    expect(edges).toEqual([{ from: id(7), to: id(8), kind: "depends" }]);
  });
});

describe("layoutJobFlows", () => {
  it("legt einen Plan als Baum in Ebenen aus und trennt Einzelaufträge", () => {
    const flows = layoutJobFlows(planJobs());
    expect(flows.map((flow) => flow.nodes.length)).toEqual([1, 5]);
    const plan = flows[1];
    const layer = new Map(plan?.nodes.map((node) => [node.job.number, node.layer]));
    expect(Object.fromEntries(layer)).toEqual({ 1: 0, 2: 1, 3: 1, 4: 2, 5: 2 });
    expect(plan?.root.number).toBe(1);
    expect(plan?.edges).toHaveLength(5);
  });

  it("überlappt keine Knoten einer Ebene und beginnt bei x = 0", () => {
    const parallel = [job(1, { coordinator: true }), ...[2, 3, 4, 5].map((n) => job(n, { plannedByJobId: id(1) }))];
    const [flow] = layoutJobFlows(parallel);
    const row = (flow?.nodes ?? []).filter((node) => node.layer === 1).map((node) => node.x).sort((a, b) => a - b);
    expect(Math.min(...(flow?.nodes ?? []).map((node) => node.x))).toBe(0);
    for (let index = 1; index < row.length; index++) {
      expect((row[index] ?? 0) - (row[index - 1] ?? 0)).toBeGreaterThanOrEqual(DEFAULT_METRICS.nodeWidth);
    }
    // Der Koordinator steht mittig über seinen vier Teilaufgaben.
    const root = flow?.nodes.find((node) => node.job.number === 1);
    expect(root?.x).toBeCloseTo(((row[0] ?? 0) + (row[3] ?? 0)) / 2, 0);
    expect(flow?.width).toBe((row[3] ?? 0) + DEFAULT_METRICS.nodeWidth);
  });

  it("übersteht einen Zyklus in den Daten", () => {
    const flows = layoutJobFlows([job(1, { dependsOnJobIds: [id(2)] }), job(2, { dependsOnJobIds: [id(1)] })]);
    expect(flows).toHaveLength(1);
    expect(flows[0]?.nodes).toHaveLength(2);
  });
});

describe("jobNodeTone und jobNodeDetail", () => {
  it("unterscheidet laufend, wartend, erfolgreich, Konflikt und fehlgeschlagen", () => {
    expect(jobNodeTone(job(1, { status: "running" }))).toBe("active");
    expect(jobNodeTone(job(1, { status: "assigned" }))).toBe("active");
    expect(jobNodeTone(job(1, { status: "waiting_for_input" }))).toBe("input");
    expect(jobNodeTone(job(1, { status: "queued" }))).toBe("waiting");
    expect(jobNodeTone(job(1, { status: "succeeded" }))).toBe("done");
    expect(jobNodeTone(job(1, { status: "succeeded", changeSetStatus: "conflict" }))).toBe("conflict");
    expect(jobNodeTone(job(1, { status: "succeeded", changeSetStatus: "merged" }))).toBe("done");
    expect(jobNodeTone(job(1, { status: "failed" }))).toBe("failed");
    expect(jobNodeTone(job(1, { status: "cancelled" }))).toBe("cancelled");
  });

  it("zeigt Tätigkeit, Wartegrund, Fehler oder Dauer", () => {
    const now = Date.parse("2026-12-08T10:10:00.000Z");
    expect(jobNodeDetail(job(1, { status: "running", activity: "Liest README.md" }), now)).toBe("Liest README.md");
    expect(jobNodeDetail(job(1, { status: "queued", queueReason: "Wartet auf #3" }), now)).toBe("Wartet auf #3");
    expect(jobNodeDetail(job(1, { status: "failed", error: "Tests rot" }), now)).toBe("Tests rot");
    expect(jobNodeDetail(job(1, { startedAt: "2026-12-08T10:00:00.000Z", finishedAt: "2026-12-08T10:04:00.000Z" }), now)).toBe("Dauer 4 Min.");
  });
});

describe("incomingText", () => {
  it("nennt Vorgänger und neue Versuche für die Stufen-Ansicht", () => {
    const plan = layoutJobFlows(planJobs())[1];
    if (plan === undefined) throw new Error("Plan fehlt");
    expect(incomingText(plan, id(4))).toBe("nach #2, #3");
    expect(incomingText(plan, id(5))).toBe("neuer Versuch von #3");
    expect(incomingText(plan, id(2))).toBe("aus dem Plan von #1");
    expect(incomingText(plan, id(1))).toBe("");
  });
});
