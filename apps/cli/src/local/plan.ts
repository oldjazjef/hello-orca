import { z } from "zod";
import { CliError } from "../errors.js";
import { Member, type TeamConfig } from "./config.js";
import type { TaskStore } from "./store.js";

/** A specialist that a plan adds for its goal. It never gets `full` access or shell commands. */
const PlannedMember = z.object({
  name: Member.shape.name,
  cli: Member.shape.cli,
  model: Member.shape.model,
  effort: Member.shape.effort,
  access: z.enum(["read", "edit"]),
  role: Member.shape.role,
});

const PlanTask = z.object({
  id: z.string().min(1),
  member: z.string(),
  title: z.string().min(1).max(100),
  task: z.string().min(1),
  dependsOn: z.array(z.string()).default([]),
});

export const Plan = z.object({
  goal: z.string(),
  members: z.array(PlannedMember).default([]),
  tasks: z.array(PlanTask).min(1).max(30),
});
export type Plan = z.infer<typeof Plan>;

/** Tasks in an order in which every task follows its predecessors; throws on unknown names and cycles. */
export function orderPlan(plan: Plan, team: TeamConfig): { members: Member[]; tasks: Plan["tasks"] } {
  const members: Member[] = [...team.members];
  for (const { model, effort, ...planned } of plan.members) {
    if (members.some((member) => member.name === planned.name)) {
      throw new CliError(`The plan redefines the member "${planned.name}".`);
    }
    members.push({ ...planned, ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { effort }) });
  }
  const ids = new Set(plan.tasks.map((task) => task.id));
  if (ids.size !== plan.tasks.length) {
    throw new CliError("Task ids in the plan must be unique.");
  }
  for (const task of plan.tasks) {
    if (!members.some((member) => member.name === task.member)) {
      throw new CliError(`Task "${task.id}" names the unknown member "${task.member}".`);
    }
    const unknown = task.dependsOn.find((other) => !ids.has(other));
    if (unknown !== undefined) {
      throw new CliError(`Task "${task.id}" depends on the unknown task "${unknown}".`);
    }
  }
  const tasks: Plan["tasks"] = [];
  const placed = new Set<string>();
  while (tasks.length < plan.tasks.length) {
    const ready = plan.tasks.filter((task) => !placed.has(task.id) && task.dependsOn.every((other) => placed.has(other)));
    if (ready.length === 0) {
      throw new CliError("The plan's tasks depend on each other in a circle.");
    }
    for (const task of ready) {
      tasks.push(task);
      placed.add(task.id);
    }
  }
  return { members, tasks };
}

/** Creates the tasks of a plan and returns their numbers. */
export async function createPlanTasks(store: TaskStore, plan: Plan, team: TeamConfig): Promise<number[]> {
  const { members, tasks } = orderPlan(plan, team);
  const numbers = new Map<string, number>();
  for (const task of tasks) {
    const member = members.find((entry) => entry.name === task.member);
    if (member === undefined) {
      continue;
    }
    const created = await store.create({
      member,
      title: task.title,
      instruction: task.task,
      dependsOn: task.dependsOn.map((other) => numbers.get(other)).filter((number) => number !== undefined),
      timeoutMinutes: team.timeoutMinutes,
    });
    numbers.set(task.id, created.id);
  }
  return [...numbers.values()];
}

export function plannerInstruction(goal: string, team: TeamConfig, available: readonly string[]): string {
  return [
    `Split this goal into tasks for a team of agents:\n\n${goal}`,
    `The team:\n${team.members.map((member) => `- ${member.name} (${member.cli}${member.model === undefined ? "" : ` ${member.model}`}, access ${member.access}): ${member.role}`).join("\n")}`,
    `If the goal needs a specialist the team lacks, add it under "members". Installed CLIs: ${available.join(", ")}. Access is "read" or "edit".`,
    "Look at the repository first. Use as few tasks as the goal needs. Each task text must be complete on its own: the member sees only its task and the results of the tasks it depends on. Tasks without a dependency between them run in parallel in separate git worktrees, so they must not edit the same files. A task that changes code after another must depend on it.",
    'Answer with one JSON object and nothing else:\n{"goal": "…", "members": [], "tasks": [{"id": "a", "member": "coder", "title": "…", "task": "…", "dependsOn": []}]}',
  ].join("\n\n");
}

/** The plan in a planner's answer, also when it is wrapped in prose or a code fence. */
export function extractPlan(answer: string): Plan {
  const start = answer.indexOf("{");
  const end = answer.lastIndexOf("}");
  let json: unknown;
  try {
    json = JSON.parse(answer.slice(start, end + 1));
  } catch {
    throw new CliError(`The planner did not answer with a JSON plan:\n${answer}`);
  }
  const parsed = Plan.safeParse(json);
  if (!parsed.success) {
    throw new CliError(`The planner's plan is invalid: ${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}
