export class ResourceLocks {
  private readonly pending = new Map<string, Promise<void>>();
  async run<T>(key: string, action: () => Promise<T>): Promise<T> {
    const previous = this.pending.get(key);
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.pending.set(key, current);
    await previous;
    try {
      return await action();
    } finally {
      release();
      if (this.pending.get(key) === current) this.pending.delete(key);
    }
  }
}
