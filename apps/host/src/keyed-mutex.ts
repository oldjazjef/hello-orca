/**
 * Einfacher asynchroner Mutex je Schlüssel: Aufrufe mit demselben Schlüssel laufen nacheinander (in Aufrufreihenfolge),
 * verschiedene Schlüssel unabhängig voneinander. Ein Fehler oder eine Ausnahme gibt die Sperre frei.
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
      // Ohne Nachfolger den Eintrag entfernen, damit die Map nicht wächst.
      if (this.tails.get(key) === tail) {
        this.tails.delete(key);
      }
    }
  }
}
