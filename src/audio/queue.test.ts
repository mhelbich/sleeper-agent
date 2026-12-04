import { describe, expect, it } from "vitest";
import { ImportQueue, QueueRefusal } from "./queue.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

describe("ImportQueue", () => {
  it("runs tasks one at a time, in order", async () => {
    const queue = new ImportQueue({ maxWaiting: 5, cooldownMs: 0 });
    const order: string[] = [];
    const first = deferred();
    const a = queue.run("u1", async () => {
      order.push("a start");
      await first.promise;
      order.push("a end");
    });
    const b = queue.run("u2", () => {
      order.push("b");
      return Promise.resolve();
    });
    await Promise.resolve();
    expect(order).toEqual(["a start"]);
    first.resolve();
    await Promise.all([a, b]);
    expect(order).toEqual(["a start", "a end", "b"]);
  });

  it("keeps going after a task fails", async () => {
    const queue = new ImportQueue({ maxWaiting: 5, cooldownMs: 0 });
    const failed = queue.run("u1", () => Promise.reject(new Error("boom")));
    const next = queue.run("u2", () => Promise.resolve("ok"));
    await expect(failed).rejects.toThrow("boom");
    await expect(next).resolves.toBe("ok");
  });

  it("refuses when the line is full", async () => {
    const queue = new ImportQueue({ maxWaiting: 2, cooldownMs: 0 });
    const block = deferred();
    const running = [
      queue.run("u1", () => block.promise),
      queue.run("u2", () => Promise.resolve()),
      queue.run("u3", () => Promise.resolve()),
    ];
    await expect(queue.run("u4", () => Promise.resolve())).rejects.toMatchObject({
      reason: "busy",
    });
    block.resolve();
    await Promise.all(running);
    await expect(queue.run("u4", () => Promise.resolve("in"))).resolves.toBe("in");
  });

  it("enforces a cooldown per user", async () => {
    let now = 0;
    const queue = new ImportQueue({ maxWaiting: 5, cooldownMs: 30_000, now: () => now });
    await queue.run("u1", () => Promise.resolve());
    const refused = queue.run("u1", () => Promise.resolve());
    await expect(refused).rejects.toBeInstanceOf(QueueRefusal);
    await expect(refused).rejects.toMatchObject({ reason: "cooldown" });
    await expect(queue.run("u2", () => Promise.resolve("other user"))).resolves.toBe("other user");
    now = 30_000;
    await expect(queue.run("u1", () => Promise.resolve("later"))).resolves.toBe("later");
  });
});
