// S4: imports run one at a time across the whole bot, with a short waiting line and a
// per-user cooldown. In memory: a restart drops the line, and each user simply retries.

export class QueueRefusal extends Error {
  constructor(
    readonly reason: "busy" | "cooldown",
    message: string,
  ) {
    super(message);
    this.name = "QueueRefusal";
  }
}

export interface ImportQueueOptions {
  maxWaiting: number;
  cooldownMs: number;
  now?: () => number;
}

export class ImportQueue {
  private tail: Promise<unknown> = Promise.resolve();
  /** Running plus waiting. */
  private pending = 0;
  private readonly lastStart = new Map<string, number>();
  private readonly now: () => number;

  constructor(private readonly options: ImportQueueOptions) {
    this.now = options.now ?? Date.now;
  }

  /** Runs `task` after everything queued before it. Refuses at once when full or cooling down. */
  run<T>(userId: string, task: () => Promise<T>): Promise<T> {
    const now = this.now();
    const last = this.lastStart.get(userId);
    if (last !== undefined && now - last < this.options.cooldownMs) {
      const seconds = Math.ceil((this.options.cooldownMs - (now - last)) / 1000);
      return Promise.reject(new QueueRefusal("cooldown", `Slow down: try again in ${seconds} s.`));
    }
    // One running + maxWaiting behind it.
    if (this.pending >= this.options.maxWaiting + 1) {
      return Promise.reject(
        new QueueRefusal("busy", "Busy importing other sounds. Try again shortly."),
      );
    }
    this.lastStart.set(userId, now);
    this.pending++;
    const result = this.tail.then(task).finally(() => {
      this.pending--;
    });
    // The chain continues whether or not this task failed.
    this.tail = result.catch(() => undefined);
    return result;
  }
}
