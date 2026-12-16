import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, signal } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideArchive, lucideArchiveRestore } from "@ng-icons/lucide";
import type { Job } from "@orca/protocol";
import { ChatStore } from "../chat/chat-store";
import { jobDuration, jobProgressText, jobStatusDisplay, jobTitle, usageLimitText } from "../chat/job-labels";
import { Clock } from "../ui/clock";
import { EmptyState } from "../ui/empty-state";
import { DEFAULT_METRICS, type JobEdgeKind, type JobFlow, layoutJobFlows } from "./job-graph-layout";

/** Wie ein Knoten im Ablauf aussieht: läuft, wartet, fertig, Konflikt usw. */
export type JobNodeTone = "active" | "input" | "waiting" | "done" | "conflict" | "failed" | "cancelled";

/** Ton eines Jobs im Ablauf. Ein erfolgreicher Lauf mit Konflikt im Change Set zählt als Konflikt (wie die Statusanzeige). */
export function jobNodeTone(job: Pick<Job, "status" | "changeSetStatus"> & Partial<Pick<Job, "closedAt">>): JobNodeTone {
  // Vom Koordinator geschlossen: erledigt oder überholt, kein Problem mehr.
  if (job.closedAt !== undefined && job.closedAt !== null) {
    return job.status === "succeeded" ? "done" : "cancelled";
  }
  switch (job.status) {
    case "assigned":
    case "running":
      return "active";
    case "waiting_for_input":
      return "input";
    case "queued":
      return "waiting";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
    case "succeeded":
      return jobStatusDisplay(job).variant === "danger" ? "conflict" : "done";
  }
}

/** Zweite Zeile eines Knotens: woran der Job arbeitet, worauf er wartet, der Fehler oder die Laufzeit. */
export function jobNodeDetail(job: Job, now: number): string {
  const resume = usageLimitText(job, now);
  if (job.status === "queued" && resume !== undefined) {
    return resume;
  }
  if (job.status === "queued" && job.queueReason !== null) {
    return job.queueReason;
  }
  const progress = jobProgressText(job, now);
  if (progress !== undefined) {
    return progress;
  }
  if (job.closedAt !== null) {
    return job.closeReason === null ? "Vom Koordinator geschlossen" : `Geschlossen: ${job.closeReason}`;
  }
  if (job.status === "failed" && job.error !== null) {
    return job.error;
  }
  const duration = jobDuration(job, now);
  return duration === undefined ? "" : `Dauer ${duration}`;
}

/** Woher ein Job kommt, für die Stufen-Ansicht auf schmalen Bildschirmen: «nach #3, #4 · neuer Versuch von #2». */
export function incomingText(flow: Pick<JobFlow, "nodes" | "edges">, jobId: string): string {
  const numberOf = new Map(flow.nodes.map((node): [string, number] => [node.job.id, node.job.number]));
  const from = (kind: JobEdgeKind): string[] =>
    flow.edges.filter((edge) => edge.to === jobId && edge.kind === kind).map((edge) => `#${String(numberOf.get(edge.from) ?? "?")}`);
  const parts = [
    from("depends").length > 0 ? `nach ${from("depends").join(", ")}` : "",
    from("plan").length > 0 ? `aus dem Plan von ${from("plan").join(", ")}` : "",
    from("retry").length > 0 ? `neuer Versuch von ${from("retry").join(", ")}` : "",
    from("request").length > 0 ? `Folgeauftrag von ${from("request").join(", ")}` : "",
  ];
  return parts.filter((part) => part !== "").join(" · ");
}

/** Ein Ablauf gilt als archiviert, wenn alle seine Jobs archiviert sind; ein neuer Job im Ablauf holt ihn so zurück. */
export function isFlowArchived(jobs: readonly Pick<Job, "flowArchivedAt">[]): boolean {
  return jobs.length > 0 && jobs.every((job) => job.flowArchivedAt !== null);
}

const EDGE_LABELS: Record<JobEdgeKind, string> = {
  depends: "baut auf",
  plan: "aus dem Plan",
  retry: "neuer Versuch",
  request: "Folgeauftrag",
};

/** Ein Ablauf, wie ihn die Vorlage braucht: Layout plus Zähler und Titel. */
interface FlowView {
  readonly flow: JobFlow;
  readonly title: string;
  readonly running: number;
  readonly finished: boolean;
  /** Nur in der Darstellung ausgeblendet; die Jobs laufen unverändert weiter. */
  readonly archived: boolean;
  readonly jobs: readonly Job[];
  /** Stufen von oben nach unten, für schmale Bildschirme. */
  readonly stages: readonly (readonly Job[])[];
}

const COMPACT_QUERY = "(max-width: 40rem)";
const FLOW_PAGE = 8;

/**
 * Die Jobs des Projekts als Ablauf-Graph (Reiter «Jobs»): zusammengehörige Jobs (Plan, Vorgänger, neuer Versuch,
 * Folgeauftrag) bilden je einen Baum von oben nach unten. Laufende Jobs pulsieren, damit parallele Arbeit sofort
 * sichtbar ist. Aktualisiert sich live über den `ChatStore`; ein Klick öffnet den Auftrag im Seitenbereich.
 */
@Component({
  selector: "orca-job-graph",
  imports: [EmptyState, NgIcon],
  providers: [provideIcons({ lucideArchive, lucideArchiveRestore })],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (flows().length === 0) {
      <orca-empty-state
        heading="Noch keine Aufträge"
        description="Ein Auftrag entsteht mit jeder Nachricht im Chat. Pläne des Koordinators erscheinen hier als Baum mit ihren Abhängigkeiten."
        data-testid="graph-empty"
      />
    } @else {
      <div class="summary" data-testid="graph-summary" aria-live="polite">
        <span class="count count--active"><i class="dot" aria-hidden="true"></i>{{ counts().active }} {{ counts().active === 1 ? "läuft" : "laufen" }}</span>
        <span class="count count--waiting"><i class="dot" aria-hidden="true"></i>{{ counts().waiting }} {{ counts().waiting === 1 ? "wartet" : "warten" }}</span>
        <span class="count count--done"><i class="dot" aria-hidden="true"></i>{{ counts().done }} erfolgreich</span>
        @if (counts().problems > 0) {
          <span class="count count--failed"><i class="dot" aria-hidden="true"></i>{{ counts().problems }} fehlgeschlagen oder Konflikt</span>
        }
        <span class="legend" aria-hidden="true">
          <span class="legend-item"><svg width="24" height="8"><path d="M0 4 H24" class="edge edge--depends" /></svg>baut auf</span>
          <span class="legend-item"><svg width="24" height="8"><path d="M0 4 H24" class="edge edge--retry" /></svg>neuer Versuch</span>
          <span class="legend-item"><svg width="24" height="8"><path d="M0 4 H24" class="edge edge--request" /></svg>Folgeauftrag</span>
        </span>
        @if (archivedCount() > 0) {
          <button type="button" class="archive-toggle" [attr.aria-pressed]="showArchived()" (click)="showArchived.set(!showArchived())" data-testid="graph-show-archived">
            <ng-icon name="lucideArchive" size="14" aria-hidden="true" />
            {{ showArchived() ? "Archivierte ausblenden" : "Archivierte zeigen" }} ({{ archivedCount() }})
          </button>
        }
      </div>

      @if (store.flowArchiveError(); as error) {
        <p class="archive-error" role="alert" data-testid="graph-archive-error">{{ error }}</p>
      }

      @if (displayedFlows().length === 0) {
        <orca-empty-state
          heading="Alle Abläufe sind archiviert"
          description="Archivierte Abläufe sind nur ausgeblendet. Mit «Archivierte zeigen» holst du sie zurück."
          data-testid="graph-all-archived"
        />
      }

      @for (view of visibleFlows(); track view.flow.id) {
        <section
          class="flow"
          [class.flow--live]="view.running > 0"
          [class.flow--archived]="view.archived"
          data-testid="job-flow"
          [attr.data-archived]="view.archived"
          [attr.aria-label]="'Ablauf: ' + view.title"
        >
          <header class="flow-header">
            <h3 class="flow-title">{{ view.title }}</h3>
            <span class="flow-side">
              <span class="flow-meta">
                {{ view.flow.nodes.length }} {{ view.flow.nodes.length === 1 ? "Job" : "Jobs" }}
                @if (view.archived) {
                  · archiviert
                } @else if (view.running > 0) {
                  · <strong class="live">{{ view.running }} aktiv</strong>
                } @else if (view.finished) {
                  · abgeschlossen
                }
              </span>
              @if (view.archived) {
                <button type="button" class="flow-action" (click)="store.archiveFlow(view.jobs, false)" data-testid="flow-restore" [attr.aria-label]="'Ablauf «' + view.title + '» zurückholen'">
                  <ng-icon name="lucideArchiveRestore" size="14" aria-hidden="true" />
                  Zurückholen
                </button>
              } @else if (view.running === 0) {
                <button
                  type="button"
                  class="flow-action"
                  (click)="store.archiveFlow(view.jobs, true)"
                  data-testid="flow-archive"
                  [attr.aria-label]="'Ablauf «' + view.title + '» archivieren'"
                  title="Blendet den Ablauf aus. Jobs, Branches und PRs bleiben unverändert."
                >
                  <ng-icon name="lucideArchive" size="14" aria-hidden="true" />
                  Archivieren
                </button>
              }
            </span>
          </header>
          @if (compact()) {
            <ol class="stages" data-testid="flow-stages">
              @for (stage of view.stages; track $index) {
                <li class="stage">
                  <span class="stage-label">Stufe {{ $index + 1 }}{{ stage.length > 1 ? " · " + stage.length + " parallel" : "" }}</span>
                  @for (job of stage; track job.id) {
                    <button
                      type="button"
                      [class]="'node node--stacked node--' + tone(job)"
                      [class.node--selected]="job.threadRootMessageId === store.openThreadId()"
                      [class.node--quota]="job.status === 'queued' && job.usageLimitUntil !== null"
                      (click)="store.openThread(job.threadRootMessageId)"
                      [attr.aria-label]="'Auftrag #' + job.number + ', ' + statusLabel(job) + ': ' + title(job)"
                      data-testid="graph-node"
                      [attr.data-number]="job.number"
                      [attr.data-tone]="tone(job)"
                    >
                      <span class="node-top">
                        <span class="node-num">#{{ job.number }}</span>
                        <span class="node-agent">{{ job.coordinator ? "Koordinator" : "@" + job.agentHandle }}</span>
                        <span class="node-status"><i class="status-dot" aria-hidden="true"></i>{{ statusLabel(job) }}</span>
                      </span>
                      <span class="node-title">{{ title(job) }}</span>
                      @if (incoming(view.flow, job.id); as from) {
                        <span class="node-from">{{ from }}</span>
                      }
                      <span class="node-detail">{{ detail(job) }}</span>
                    </button>
                  }
                </li>
              }
            </ol>
          } @else {
            <div class="canvas-scroll">
              <div class="canvas" [style.width.px]="view.flow.width" [style.height.px]="view.flow.height">
                <svg class="edges" [attr.width]="view.flow.width" [attr.height]="view.flow.height" aria-hidden="true">
                  <defs>
                    <marker [attr.id]="'arrow-' + view.flow.id" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                      <path d="M0 0 L10 5 L0 10 z" class="arrow" />
                    </marker>
                    <marker [attr.id]="'arrow-live-' + view.flow.id" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                      <path d="M0 0 L10 5 L0 10 z" class="arrow arrow--live" />
                    </marker>
                  </defs>
                  @for (edge of view.flow.edges; track edge.from + edge.to) {
                    <path
                      [attr.d]="edge.path"
                      [attr.class]="'edge edge--' + edge.kind + (isLive(edge.to) ? ' edge--live' : '')"
                      [attr.marker-end]="'url(#' + (isLive(edge.to) ? 'arrow-live-' : 'arrow-') + view.flow.id + ')'"
                      data-testid="graph-edge"
                      [attr.data-kind]="edge.kind"
                    >
                      <title>{{ edgeLabel(edge.kind) }}</title>
                    </path>
                  }
                </svg>
                @for (node of view.flow.nodes; track node.job.id) {
                  <button
                    type="button"
                    class="node"
                    [class]="'node node--' + tone(node.job)"
                    [class.node--selected]="node.job.threadRootMessageId === store.openThreadId()"
                    [class.node--quota]="node.job.status === 'queued' && node.job.usageLimitUntil !== null"
                    [style.left.px]="node.x"
                    [style.top.px]="node.y"
                    [style.width.px]="metrics().nodeWidth"
                    [style.height.px]="metrics().nodeHeight"
                    (click)="store.openThread(node.job.threadRootMessageId)"
                    [attr.aria-label]="'Auftrag #' + node.job.number + ', ' + statusLabel(node.job) + ': ' + title(node.job)"
                    data-testid="graph-node"
                    [attr.data-number]="node.job.number"
                    [attr.data-tone]="tone(node.job)"
                  >
                    <span class="node-top">
                      <span class="node-num">#{{ node.job.number }}</span>
                      <span class="node-agent">{{ node.job.coordinator ? "Koordinator" : "@" + node.job.agentHandle }}</span>
                      <span class="node-status"><i class="status-dot" aria-hidden="true"></i>{{ statusLabel(node.job) }}</span>
                    </span>
                    <span class="node-title">{{ title(node.job) }}</span>
                    <span class="node-detail">{{ detail(node.job) }}</span>
                  </button>
                }
              </div>
            </div>
          }
        </section>
      }

      @if (displayedFlows().length > visibleFlows().length) {
        <button type="button" class="more" (click)="shown.set(shown() + FLOW_PAGE)" data-testid="graph-more">
          Ältere Abläufe anzeigen ({{ displayedFlows().length - visibleFlows().length }})
        </button>
      }
    }
  `,
  styles: `
    :host {
      display: grid;
      gap: calc(var(--spacing) * 4);
    }
    .summary {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: calc(var(--spacing) * 2) calc(var(--spacing) * 4);
      font-size: var(--text-sm);
      color: var(--muted-foreground);
    }
    .count {
      display: inline-flex;
      align-items: center;
      gap: calc(var(--spacing) * 1.5);
      font-weight: 600;
      color: var(--foreground);
    }
    .dot,
    .status-dot {
      inline-size: 0.5rem;
      block-size: 0.5rem;
      border-radius: 50%;
      background: var(--tone, var(--muted-foreground));
      flex: none;
    }
    .count--active {
      --tone: var(--primary);
    }
    .count--waiting {
      --tone: var(--muted-foreground);
    }
    .count--done {
      --tone: var(--success-fg);
    }
    .count--failed {
      --tone: var(--danger-fg);
    }
    .legend {
      display: inline-flex;
      flex-wrap: wrap;
      gap: calc(var(--spacing) * 3);
      margin-inline-start: auto;
      font-size: var(--text-xs);
    }
    .legend-item {
      display: inline-flex;
      align-items: center;
      gap: calc(var(--spacing) * 1.5);
    }
    .flow {
      border: var(--border-width) solid var(--border);
      border-radius: var(--card-radius);
      background: var(--card);
      box-shadow: var(--shadow-xs);
      overflow: hidden;
    }
    .flow--live {
      border-color: color-mix(in oklch, var(--primary) 45%, var(--border));
    }
    .flow-header {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      justify-content: space-between;
      gap: calc(var(--spacing) * 2);
      padding: calc(var(--spacing) * 3) calc(var(--spacing) * 4);
      border-block-end: var(--border-width) solid var(--border);
    }
    .flow-title {
      margin: 0;
      min-inline-size: 0;
      font-size: var(--text-base);
      font-weight: 600;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .flow--archived {
      border-style: dashed;
    }
    .flow--archived .canvas-scroll,
    .flow--archived .stages {
      opacity: 0.6;
    }
    .flow-side {
      display: inline-flex;
      align-items: center;
      gap: calc(var(--spacing) * 3);
      margin-inline-start: auto;
    }
    .flow-action,
    .archive-toggle {
      display: inline-flex;
      align-items: center;
      gap: calc(var(--spacing) * 1.5);
      min-block-size: 1.75rem;
      padding: 0 calc(var(--spacing) * 2.5);
      border: var(--border-width) solid var(--border);
      border-radius: var(--control-radius);
      background: var(--card);
      color: var(--muted-foreground);
      font: inherit;
      font-size: var(--text-xs);
      font-weight: 600;
      white-space: nowrap;
      cursor: pointer;
    }
    .flow-action:hover,
    .archive-toggle:hover,
    .archive-toggle[aria-pressed="true"] {
      color: var(--foreground);
      background: var(--muted);
    }
    .flow-action:focus-visible,
    .archive-toggle:focus-visible {
      outline: var(--focus-width) solid var(--ring);
      outline-offset: var(--focus-offset);
    }
    .archive-error {
      margin: 0;
      font-size: var(--text-sm);
      color: var(--danger-fg);
    }
    .flow-meta {
      font-size: var(--text-sm);
      color: var(--muted-foreground);
      white-space: nowrap;
    }
    .live {
      color: var(--primary);
    }
    .canvas-scroll {
      overflow-x: auto;
      padding: calc(var(--spacing) * 5) calc(var(--spacing) * 4);
      background:
        radial-gradient(circle, color-mix(in oklch, var(--muted-foreground) 22%, transparent) 1px, transparent 1px) 0 0 / 16px 16px,
        var(--background);
    }
    .canvas {
      position: relative;
      margin-inline: auto;
    }
    .edges {
      position: absolute;
      inset: 0;
      overflow: visible;
    }
    .edge {
      fill: none;
      stroke: var(--input);
      stroke-width: 2;
    }
    .edge--plan {
      stroke-width: 1.5;
    }
    .edge--retry {
      stroke: var(--danger-fg);
      stroke-dasharray: 6 4;
      opacity: 0.75;
    }
    .edge--request {
      stroke-dasharray: 2 4;
      stroke-linecap: round;
    }
    .edge--live {
      stroke: var(--primary);
      stroke-dasharray: 8 6;
      animation: orca-flow 0.9s linear infinite;
      opacity: 1;
    }
    .arrow {
      fill: var(--input);
    }
    .arrow--live {
      fill: var(--primary);
    }
    @keyframes orca-flow {
      to {
        stroke-dashoffset: -14;
      }
    }
    .node {
      position: absolute;
      display: grid;
      grid-template-rows: auto auto 1fr;
      align-content: start;
      gap: calc(var(--spacing) * 1);
      padding: calc(var(--spacing) * 2.5) calc(var(--spacing) * 3);
      border: var(--border-width) solid var(--border);
      border-inline-start: 4px solid var(--tone);
      border-radius: var(--radius);
      background: var(--card);
      color: var(--card-foreground);
      box-shadow: var(--shadow-sm);
      font: inherit;
      text-align: start;
      cursor: pointer;
      --tone: var(--muted-foreground);
      --tone-bg: var(--neutral-bg);
      --tone-fg: var(--neutral-fg);
      transition:
        box-shadow 0.15s,
        transform 0.15s;
    }
    .node:hover {
      box-shadow: var(--shadow-lg);
      transform: translateY(-1px);
    }
    .node:focus-visible {
      outline: var(--focus-width) solid var(--ring);
      outline-offset: var(--focus-offset);
    }
    .node--selected {
      outline: 2px solid var(--ring);
      outline-offset: 2px;
    }
    .node--active {
      --tone: var(--primary);
      --tone-bg: var(--info-bg);
      --tone-fg: var(--info-fg);
      border-color: color-mix(in oklch, var(--primary) 55%, var(--border));
      animation: orca-pulse 2s ease-in-out infinite;
    }
    .node--input {
      --tone: var(--purple-fg);
      --tone-bg: var(--purple-bg);
      --tone-fg: var(--purple-fg);
      animation: orca-pulse-input 2s ease-in-out infinite;
    }
    .node--waiting {
      background: color-mix(in oklch, var(--card) 70%, var(--muted));
      border-style: dashed;
      border-inline-start-style: solid;
    }
    .node--quota {
      --tone: var(--warning-fg);
      --tone-bg: var(--warning-bg);
      --tone-fg: var(--warning-fg);
    }
    .node--done {
      --tone: var(--success-fg);
      --tone-bg: var(--success-bg);
      --tone-fg: var(--success-fg);
    }
    .node--conflict,
    .node--failed {
      --tone: var(--danger-fg);
      --tone-bg: var(--danger-bg);
      --tone-fg: var(--danger-fg);
    }
    .node--cancelled {
      opacity: 0.65;
    }
    @keyframes orca-pulse {
      0%,
      100% {
        box-shadow: 0 0 0 0 color-mix(in oklch, var(--primary) 35%, transparent);
      }
      50% {
        box-shadow: 0 0 0 6px color-mix(in oklch, var(--primary) 0%, transparent);
      }
    }
    @keyframes orca-pulse-input {
      0%,
      100% {
        box-shadow: 0 0 0 0 color-mix(in oklch, var(--purple-fg) 35%, transparent);
      }
      50% {
        box-shadow: 0 0 0 6px color-mix(in oklch, var(--purple-fg) 0%, transparent);
      }
    }
    .node-top {
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 1.5);
      min-inline-size: 0;
      font-size: var(--text-xs);
    }
    .node-num {
      font-weight: 700;
      color: var(--foreground);
    }
    .node-agent {
      flex: 1;
      min-inline-size: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--muted-foreground);
    }
    .node-status {
      display: inline-flex;
      align-items: center;
      gap: calc(var(--spacing) * 1);
      padding: 0 calc(var(--spacing) * 1.5);
      border-radius: var(--pill-radius);
      background: var(--tone-bg);
      color: var(--tone-fg);
      font-weight: 600;
      white-space: nowrap;
    }
    .node .status-dot {
      --tone: currentColor;
      inline-size: 0.375rem;
      block-size: 0.375rem;
    }
    .node--active .status-dot,
    .node--input .status-dot {
      animation: orca-blink 1.2s ease-in-out infinite;
    }
    @keyframes orca-blink {
      50% {
        opacity: 0.25;
      }
    }
    .node-title {
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 2;
      overflow: hidden;
      font-size: var(--text-sm);
      font-weight: 600;
      line-height: 1.3;
    }
    .node-detail {
      align-self: end;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: var(--text-xs);
      color: var(--muted-foreground);
    }
    .node--active .node-detail {
      color: var(--primary);
    }
    .node--failed .node-detail,
    .node--conflict .node-detail {
      color: var(--danger-fg);
    }
    .stages {
      display: grid;
      gap: calc(var(--spacing) * 2);
      margin: 0;
      padding: calc(var(--spacing) * 3);
      list-style: none;
      background: var(--background);
    }
    .stage {
      position: relative;
      display: grid;
      gap: calc(var(--spacing) * 2);
      padding-inline-start: calc(var(--spacing) * 4);
      border-inline-start: 2px solid var(--input);
    }
    .stage-label {
      font-size: var(--text-xs);
      font-weight: 600;
      color: var(--muted-foreground);
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .node--stacked {
      position: static;
      grid-template-rows: auto;
    }
    .node-from {
      font-size: var(--text-xs);
      color: var(--muted-foreground);
    }
    .more {
      justify-self: center;
      min-block-size: var(--size-target);
      padding: 0 calc(var(--spacing) * 4);
      border: var(--border-width) solid var(--border);
      border-radius: var(--control-radius);
      background: var(--card);
      color: var(--foreground);
      font: inherit;
      font-size: var(--text-sm);
      cursor: pointer;
    }
    @media (max-width: 40rem) {
      .legend {
        display: none;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .node--active,
      .node--input,
      .edge--live,
      .status-dot {
        animation: none !important;
      }
    }
  `,
})
export class JobGraph {
  protected readonly store = inject(ChatStore);
  private readonly clock = inject(Clock);
  protected readonly FLOW_PAGE = FLOW_PAGE;

  /** Schmaler Bildschirm: Stufen untereinander statt Baum, damit nichts seitlich gescrollt werden muss. */
  protected readonly compact = signal(false);
  protected readonly metrics = signal(DEFAULT_METRICS).asReadonly();
  protected readonly shown = signal(FLOW_PAGE);

  protected readonly flows = computed<readonly FlowView[]>(() => {
    const flows = layoutJobFlows(this.store.jobs(), this.metrics()).map((flow): FlowView => {
      const tones = flow.nodes.map((node) => jobNodeTone(node.job));
      const running = tones.filter((tone) => tone === "active" || tone === "input").length;
      const stages: Job[][] = [];
      for (const node of [...flow.nodes].sort((a, b) => a.x - b.x)) {
        (stages[node.layer] ??= []).push(node.job);
      }
      const jobs = flow.nodes.map((node) => node.job);
      return {
        flow,
        stages,
        jobs,
        title: jobTitle(flow.root),
        running,
        archived: isFlowArchived(jobs),
        finished: tones.every((tone) => tone !== "waiting" && tone !== "active" && tone !== "input"),
      };
    });
    // Abläufe mit laufender oder wartender Arbeit zuerst, sonst die neuesten.
    return flows.sort((a, b) => Number(!b.finished) - Number(!a.finished) || b.flow.latestNumber - a.flow.latestNumber);
  });
  /** Archivierte Abläufe nur auf Wunsch, dann nach den übrigen. */
  protected readonly showArchived = signal(false);
  protected readonly archivedCount = computed(() => this.flows().filter((view) => view.archived).length);
  protected readonly displayedFlows = computed(() => {
    const open = this.flows().filter((view) => !view.archived);
    return this.showArchived() ? [...open, ...this.flows().filter((view) => view.archived)] : open;
  });
  protected readonly visibleFlows = computed(() => this.displayedFlows().slice(0, this.shown()));

  private readonly liveIds = computed(() => new Set(this.store.jobs().filter((job) => job.status === "assigned" || job.status === "running").map((job) => job.id)));

  protected readonly counts = computed(() => {
    // Archivierte Abläufe zählen nicht mit; die Zähler beschreiben, was in der Ansicht offen ist.
    const tones = this.flows()
      .filter((view) => !view.archived)
      .flatMap((view) => view.jobs)
      .map(jobNodeTone);
    return {
      active: tones.filter((tone) => tone === "active" || tone === "input").length,
      waiting: tones.filter((tone) => tone === "waiting").length,
      done: tones.filter((tone) => tone === "done").length,
      problems: tones.filter((tone) => tone === "failed" || tone === "conflict").length,
    };
  });

  constructor() {
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      const query = window.matchMedia(COMPACT_QUERY);
      this.compact.set(query.matches);
      const listener = (event: MediaQueryListEvent): void => {
        this.compact.set(event.matches);
      };
      query.addEventListener("change", listener);
      inject(DestroyRef).onDestroy(() => {
        query.removeEventListener("change", listener);
      });
    }
  }

  protected isLive(jobId: string): boolean {
    return this.liveIds().has(jobId);
  }

  protected tone(job: Job): JobNodeTone {
    return jobNodeTone(job);
  }

  protected statusLabel(job: Job): string {
    if (job.status === "queued") {
      return job.usageLimitUntil === null ? "Wartet" : "Nutzungsvolumen";
    }
    return jobStatusDisplay(job).label;
  }

  protected title(job: Job): string {
    return jobTitle(job);
  }

  protected detail(job: Job): string {
    return jobNodeDetail(job, this.clock.now());
  }

  protected incoming(flow: JobFlow, jobId: string): string {
    return incomingText(flow, jobId);
  }

  protected edgeLabel(kind: JobEdgeKind): string {
    return EDGE_LABELS[kind];
  }
}
