import { NotFoundException } from "@nestjs/common";
import { and, eq } from "drizzle-orm";
import type { Database, Transaction } from "../db/database.module.js";
import { type Project, projects } from "../db/schema.js";

/** A project is only reachable via its own workspace; otherwise 404. */
export async function requireProject(db: Database | Transaction, workspaceId: string, projectId: string): Promise<Project> {
  const [row] = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId)))
    .limit(1);
  if (row === undefined) {
    throw new NotFoundException("Project not found.");
  }
  return row;
}
