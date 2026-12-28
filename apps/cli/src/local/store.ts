import { appendFile, mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { CliError } from "../errors.js";
import { Member } from "./config.js";
import { STATE_DIR } from "./git.js";
import { isAlive } from "./process.js";

export const TaskStatus = z.enum(["queued", "running", "done", "failed", "cancelled"]);
export type TaskStatus = z.infer<typeof TaskStatus>;

export const Task = z.object({
  id: z.number().int().min(1),
  /** A copy: the task keeps its member even if the team file changes, and planned specialists exist only here. */
  member: Member,
  title: z.string(),
  instruction: z.string(),
  status: TaskStatus,
  dependsOn: z.array(z.number().int()),
  createdAt: z.string(),
  endedAt: z.string().optional(),
  /** Process that executes the task; used to cancel and to notice a crashed run. */
  pid: z.number().int().optional(),
  sessionId: z.string().optional(),
  /** Own branch of a task that may change files. */
  branch: z.string().optional(),
  /** Commit the task started from. */
  base: z.string().optional(),
  /** Commit that dependent tasks build on. */
  head: z.string().optional(),
  workdir: z.string().optional(),
  result: z.string().optional(),
  error: z.string().optional(),
  timeoutMinutes: z.number().positive(),
});
export type Task = z.infer<typeof Task>;

export function isFinished(task: Task): boolean {
  return task.status === "done" || task.status === "failed" || task.status === "cancelled";
}

export class TaskStore {
  readonly dir: string;

  constructor(readonly root: string) {
    this.dir = join(root, STATE_DIR, "tasks");
  }

  taskDir(id: number): string {
    return join(this.dir, String(id));
  }

  logPath(id: number): string {
    return join(this.taskDir(id), "output.log");
  }

  worktreePath(id: number): string {
    return join(this.root, STATE_DIR, "worktrees", String(id));
  }

  private async ids(): Promise<number[]> {
    const names = await readdir(this.dir).catch(() => []);
    return names.filter((name) => /^\d+$/.test(name)).map(Number).sort((a, b) => a - b);
  }

  /** Numbers tasks 1, 2, 3 …; creating the folder claims the number, also between parallel processes. */
  async create(fields: Omit<Task, "id" | "status" | "createdAt">): Promise<Task> {
    await mkdir(this.dir, { recursive: true });
    for (let id = ((await this.ids()).at(-1) ?? 0) + 1; ; id += 1) {
      try {
        await mkdir(this.taskDir(id));
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "EEXIST") {
          continue;
        }
        throw error;
      }
      const task: Task = { ...fields, id, status: "queued", createdAt: new Date().toISOString() };
      await this.save(task);
      return task;
    }
  }

  async save(task: Task): Promise<void> {
    const file = join(this.taskDir(task.id), "task.json");
    const temporary = `${file}.${String(process.pid)}.tmp`;
    await writeFile(temporary, `${JSON.stringify(task, null, 2)}\n`);
    await rename(temporary, file);
  }

  private async read(id: number): Promise<Task | undefined> {
    const text = await readFile(join(this.taskDir(id), "task.json"), "utf8").catch(() => undefined);
    return text === undefined ? undefined : Task.parse(JSON.parse(text));
  }

  /** The task as it is now; a run whose process is gone counts as failed. */
  async get(id: number): Promise<Task> {
    const task = await this.read(id);
    if (task === undefined) {
      throw new CliError(`There is no task ${String(id)}.`);
    }
    if (!isFinished(task) && task.pid !== undefined && !isAlive(task.pid)) {
      // Read again: the process may have saved its result just before it ended.
      const latest = (await this.read(id)) ?? task;
      return !isFinished(latest) ? { ...latest, status: "failed", error: "The process running this task ended unexpectedly." } : latest;
    }
    return task;
  }

  async list(): Promise<Task[]> {
    const tasks = await Promise.all((await this.ids()).map((id) => this.read(id).then((task) => (task === undefined ? undefined : this.get(id)))));
    return tasks.filter((task) => task !== undefined);
  }

  async log(id: number, text: string): Promise<void> {
    await appendFile(this.logPath(id), `${text}\n`);
  }
}
