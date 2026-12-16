import { describe, expect, it } from "vitest";
import { KeyedMutex } from "../src/keyed-mutex.js";

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("KeyedMutex", () => {
  it("runs tasks with the same key one after another", async () => {
    const mutex = new KeyedMutex();
    const events: string[] = [];
    const gate = deferred();
    const first = mutex.run("repo", async () => {
      events.push("a start");
      await gate.promise;
      events.push("a end");
    });
    const second = mutex.run("repo", () => {
      events.push("b start");
      return Promise.resolve();
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(events).toEqual(["a start"]);
    gate.resolve();
    await Promise.all([first, second]);
    expect(events).toEqual(["a start", "a end", "b start"]);
  });

  it("lets different keys run in parallel", async () => {
    const mutex = new KeyedMutex();
    const gate = deferred();
    const events: string[] = [];
    const first = mutex.run("a", async () => {
      events.push("a");
      await gate.promise;
    });
    const second = mutex.run("b", () => {
      events.push("b");
      return Promise.resolve();
    });
    await second;
    expect(events).toEqual(["a", "b"]);
    gate.resolve();
    await first;
  });

  it("releases the lock after an error too and passes results through", async () => {
    const mutex = new KeyedMutex();
    await expect(mutex.run("k", () => Promise.reject(new Error("broken")))).rejects.toThrow("broken");
    await expect(mutex.run("k", () => Promise.resolve(42))).resolves.toBe(42);
  });
});
