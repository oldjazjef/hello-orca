import { customType, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

// Deliberately not in `db/schema.ts`: the table needs the `vector` extension, which plain PostgreSQL does not have, so it
// is created at runtime (see `KnowledgeEmbeddingsService`) and no migration knows it.

/** pgvector's type without a fixed number of dimensions (they depend on the model). */
const vector = customType<{ data: number[]; driverData: string }>({
  dataType: () => "vector",
  toDriver: (value) => `[${value.join(",")}]`,
  fromDriver: (value) => value.slice(1, -1).split(",").map(Number),
});

export const knowledgeEmbeddings = pgTable("knowledge_embeddings", {
  entryId: uuid("entry_id").primaryKey(),
  /** Provider and model; vectors of different models are never compared. */
  model: text("model").notNull(),
  contentHash: text("content_hash").notNull(),
  embedding: vector("embedding").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
