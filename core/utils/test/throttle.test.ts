import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createKeyedThrottle, createKeyedRateGate, rateGateAllow } from "../src/throttle";

describe("createKeyedThrottle", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("sends the first value at once and only the latest of a burst afterwards", () => {
    const sent: Array<number> = [];
    const throttle = createKeyedThrottle<number>(250, (v) => sent.push(v));
    throttle.push("a", 1);
    throttle.push("a", 2);
    throttle.push("a", 3);
    expect(sent).toEqual([1]);
    vi.advanceTimersByTime(250);
    expect(sent).toEqual([1, 3]);
  });

  it("sends immediately again once a quiet window has passed", () => {
    const sent: Array<number> = [];
    const throttle = createKeyedThrottle<number>(250, (v) => sent.push(v));
    throttle.push("a", 1);
    vi.advanceTimersByTime(300);
    throttle.push("a", 2);
    expect(sent).toEqual([1, 2]);
  });

  it("keeps keys independent", () => {
    const sent: Array<string> = [];
    const throttle = createKeyedThrottle<string>(250, (v) => sent.push(v));
    throttle.push("a", "a1");
    throttle.push("b", "b1");
    throttle.push("a", "a2");
    expect(sent).toEqual(["a1", "b1"]);
    vi.advanceTimersByTime(250);
    expect(sent).toEqual(["a1", "b1", "a2"]);
  });

  it("skips a repeat of the last value", () => {
    const sent: Array<number> = [];
    const throttle = createKeyedThrottle<number>(250, (v) => sent.push(v));
    throttle.push("a", 1);
    vi.advanceTimersByTime(300);
    throttle.push("a", 1);
    expect(sent).toEqual([1]);
  });

  it("flush sends the pending value now and doesn't send it again later", () => {
    const sent: Array<number> = [];
    const throttle = createKeyedThrottle<number>(250, (v) => sent.push(v));
    throttle.push("a", 1);
    throttle.push("a", 2);
    throttle.flush("a");
    expect(sent).toEqual([1, 2]);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual([1, 2]);
  });

  it("cancel drops pending values", () => {
    const sent: Array<number> = [];
    const throttle = createKeyedThrottle<number>(250, (v) => sent.push(v));
    throttle.push("a", 1);
    throttle.push("a", 2);
    throttle.cancel();
    vi.advanceTimersByTime(500);
    expect(sent).toEqual([1]);
  });
});

describe("createKeyedRateGate", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("lets one message per key through per interval", () => {
    const gate = createKeyedRateGate(200);
    expect(gate.allow("a")).toBe(true);
    expect(gate.allow("a")).toBe(false);
    expect(gate.allow("b")).toBe(true);
    vi.advanceTimersByTime(200);
    expect(gate.allow("a")).toBe(true);
  });
});

describe("rateGateAllow", () => {
  it("gates per key from the state it is given", () => {
    let r = rateGateAllow(undefined, "a", 200, 1000);
    expect(r.allowed).toBe(true);
    r = rateGateAllow(r.state, "a", 200, 1100);
    expect(r.allowed).toBe(false);
    r = rateGateAllow(r.state, "b", 200, 1100);
    expect(r.allowed).toBe(true);
    r = rateGateAllow(r.state, "a", 200, 1200);
    expect(r.allowed).toBe(true);
  });

  it("prunes entries whose window has passed", () => {
    let r = rateGateAllow(undefined, "a", 200, 1000);
    r = rateGateAllow(r.state, "b", 200, 1300);
    expect(r.state).toEqual({ b: 1300 });
  });

  it("survives a JSON round-trip (attachment storage)", () => {
    const first = rateGateAllow(undefined, "a", 200, 1000);
    const restored = JSON.parse(JSON.stringify(first.state));
    expect(rateGateAllow(restored, "a", 200, 1050).allowed).toBe(false);
  });
});
