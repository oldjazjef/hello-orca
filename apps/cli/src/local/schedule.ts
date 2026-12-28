import { sleep } from "../io.js";
import { runTask, type RunOptions } from "./runner.js";
import { isFinished, type Task, type TaskStore } from "./store.js";

const POLL_MS = 300;

/**
 * Runs the given tasks in this process: each as soon as the tasks it depends on have finished, at most `maxParallel`
 * at a time. A task whose predecessor failed fails too.
 */
export async function schedule(store: TaskStore, ids: readonly number[], maxParallel: number, options: RunOptions = {}): Promise<Task[]> {
  // The process id marks the queued tasks as taken care of.
  for (const id of ids) {
    const task = await store.get(id);
    if (task.status !== "cancelled") {
      await store.save({ ...task, status: "queued", pid: process.pid });
    }
  }
  const waiting = new Set(ids);
  const running = new Map<number, Promise<void>>();
  const done = new Map<number, Task>();
  while (waiting.size > 0 || running.size > 0) {
    for (const id of waiting) {
      if (running.size >= maxParallel) {
        break;
      }
      const task = await store.get(id);
      const dependencies = await Promise.all(task.dependsOn.map((other) => store.get(other)));
      if (dependencies.every(isFinished)) {
        waiting.delete(id);
        running.set(
          id,
          runTask(store, id, options).then((finished) => {
            done.set(id, finished);
            running.delete(id);
          }),
        );
      }
    }
    await (running.size === 0 ? sleep(POLL_MS) : Promise.race([sleep(POLL_MS), ...running.values()]));
  }
  return ids.map((id) => done.get(id)).filter((task) => task !== undefined);
}
