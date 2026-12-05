import { Controller, Get, Inject } from "@nestjs/common";
import type { WorkspaceListResponse } from "@orca/protocol";
import { asc, eq } from "drizzle-orm";
import { CurrentUser } from "../auth/current-user.decorator.js";
import type { AuthenticatedUser } from "../auth/request-user.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { workspaceMembers, workspaces } from "../db/schema.js";

@Controller("workspaces")
export class WorkspacesController {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** Workspaces, in denen der angemeldete Benutzer Mitglied ist. */
  @Get()
  async list(@CurrentUser() user: AuthenticatedUser): Promise<WorkspaceListResponse> {
    const rows = await this.db
      .select({ id: workspaces.id, name: workspaces.name, role: workspaceMembers.role })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .where(eq(workspaceMembers.userId, user.id))
      .orderBy(asc(workspaces.name), asc(workspaces.id));
    return { workspaces: rows };
  }
}
