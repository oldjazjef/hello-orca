import { Injectable, Logger } from "@nestjs/common";
import { KNOWLEDGE_BODY_MAX } from "@orca/protocol";
import { KnowledgeService } from "./knowledge.service.js";

/** A rejection with a reason, as the place that handled it describes it. */
export interface KnowledgeFeedback {
  readonly projectId: string;
  /** What the person wrote (comment or reason). */
  readonly text: string;
  /** What was rejected, e.g. "Image review in job #12: out/hero.png rejected against reference mira." */
  readonly context: string;
  /** Stable ID of the rejection (e.g. `review:<question id>`), so that a repeated delivery adds nothing. */
  readonly ref: string;
}

/**
 * Learning from feedback: when a person rejects something with a reason, the reason becomes a proposed `rule` in the
 * project's base (source `feedback`). It is never approved automatically: a reviewer decides whether it is a rule.
 */
@Injectable()
export class KnowledgeFeedbackService {
  private readonly logger = new Logger("KnowledgeFeedback");

  constructor(private readonly knowledge: KnowledgeService) {}

  /** Best effort: errors are logged, never thrown (the answer to the agent must not depend on it). */
  async record(feedback: KnowledgeFeedback): Promise<string | undefined> {
    try {
      return await this.create(feedback);
    } catch (error: unknown) {
      this.logger.warn(`Could not record feedback as knowledge: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  }

  private async create(feedback: KnowledgeFeedback): Promise<string | undefined> {
    const text = feedback.text.trim();
    if (text === "") {
      return undefined;
    }
    const base = await this.knowledge.baseFor("project", feedback.projectId);
    if ((await this.knowledge.findBySource(base.id, "feedback", feedback.ref)) !== undefined) {
      return undefined;
    }
    const title = `Feedback: ${text.replace(/\s+/g, " ").slice(0, 80)}`;
    const body = `${text}\n\nContext: ${feedback.context}`.slice(0, KNOWLEDGE_BODY_MAX);
    const id = await this.knowledge.db.transaction(async (tx) => {
      const created = await this.knowledge.insertEntry(
        tx,
        base.id,
        { kind: "system" },
        { kind: "rule", title, body, tags: ["feedback"], status: "proposed", sources: [{ kind: "feedback", ref: feedback.ref, excerpt: text.slice(0, 500) }] },
        "Learned from a rejection with a reason.",
      );
      return created.id;
    });
    await this.knowledge.changed(feedback.projectId);
    return id;
  }
}
