import { describe, expect, it, vi } from "vitest";
import { healthTick } from "./health.js";
import type { HealthDeps } from "./health.js";

function deps(overrides: Partial<HealthDeps> = {}) {
  return {
    isReady: () => true,
    touch: vi.fn(() => Promise.resolve()),
    ping: vi.fn(() => Promise.resolve(new Response(null, { status: 200 }))),
    warn: vi.fn(),
    ...overrides,
  };
}

describe("healthTick", () => {
  it("touches the file and checks in while the gateway is ready", async () => {
    const d = deps();
    await healthTick(d);
    expect(d.touch).toHaveBeenCalledOnce();
    expect(d.ping).toHaveBeenCalledOnce();
    expect(d.warn).not.toHaveBeenCalled();
  });

  it("does nothing while the gateway isn't ready, so both signals go stale", async () => {
    const d = deps({ isReady: () => false });
    await healthTick(d);
    expect(d.touch).not.toHaveBeenCalled();
    expect(d.ping).not.toHaveBeenCalled();
  });

  it("still touches the file without a heartbeat URL", async () => {
    const d = { ...deps(), ping: null };
    await healthTick(d);
    expect(d.touch).toHaveBeenCalledOnce();
  });

  it("only warns when GlitchTip is unreachable or unhappy", async () => {
    const down = deps({ ping: () => Promise.reject(new Error("ECONNREFUSED")) });
    await expect(healthTick(down)).resolves.toBeUndefined();
    expect(down.warn).toHaveBeenCalledOnce();

    const unhappy = deps({ ping: () => Promise.resolve(new Response(null, { status: 503 })) });
    await healthTick(unhappy);
    expect(unhappy.warn).toHaveBeenCalledWith("Heartbeat check-in answered 503");
  });

  it("keeps checking in when the file can't be written", async () => {
    const d = deps({ touch: () => Promise.reject(new Error("EROFS")) });
    await healthTick(d);
    expect(d.ping).toHaveBeenCalledOnce();
    expect(d.warn).toHaveBeenCalledOnce();
  });
});
