/**
 * Simple asynchronous mutex per key: calls with the same key run one after another (in call order),
 * different keys independently of each other. An error or an exception releases the lock.
 */
export class KeyedMutex {
  private readonly tails = new Map<string, Promise<void>>();

  async run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    let release: () => void = () => undefined;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => current);
    this.tails.set(key, tail);
    await previous;
    try {
      return await task();
    } finally {
      release();
      // Without a successor remove the entry so that the map does not grow.
      if (this.tails.get(key) === tail) {
        this.tails.delete(key);
      }
    }
  }
}
