import { sql } from "drizzle-orm";
import { knowledgeDocuments } from "../db/schema.js";

/**
 * A document that waits for an extraction: not removed, and either never extracted in its current version or its extraction job
 * failed or was cancelled.
 */
export const PENDING_DOCUMENT = sql`(${knowledgeDocuments.deletedAt} is null and (${knowledgeDocuments.extractedHash} is distinct from ${knowledgeDocuments.contentHash} or exists (select 1 from jobs j where j.id = ${knowledgeDocuments.extractionJobId} and j.status in ('failed', 'cancelled'))))`;
