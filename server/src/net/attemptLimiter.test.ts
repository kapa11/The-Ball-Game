import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AttemptLimiter, createMessageLimiter } from "./attemptLimiter.ts";

describe("AttemptLimiter", () => {
    it("refuses more than the limit for one key until the window has passed", () => {
        let now = 0;
        const limiter = new AttemptLimiter(2, 1_000, () => now);
        assert.equal(limiter.tryAttempt("a"), true);
        assert.equal(limiter.tryAttempt("a"), true);
        assert.equal(limiter.tryAttempt("a"), false);
        assert.equal(limiter.tryAttempt("b"), true);

        now = 1_000;
        assert.equal(limiter.tryAttempt("a"), true);
    });

    it("caps tracked keys at maxEntries by evicting the oldest entry", () => {
        let now = 0;
        const limiter = new AttemptLimiter(2, 60_000, () => now, 3);
        assert.equal(limiter.tryAttempt("k1"), true);
        assert.equal(limiter.tryAttempt("k2"), true);
        assert.equal(limiter.tryAttempt("k3"), true);
        assert.equal(limiter.size(), 3);

        assert.equal(limiter.tryAttempt("k4"), true);
        assert.equal(limiter.size(), 3);
    });
});

describe("createMessageLimiter", () => {
    it("allows a burst, then only the steady rate", () => {
        let now = 0;
        const allow = createMessageLimiter(10, 20, () => now);
        const allowed = (count: number) =>
            Array.from({ length: count }, allow).filter(Boolean).length;

        assert.equal(allowed(100), 20);
        now = 1_000;
        assert.equal(allowed(100), 10);
    });
});
