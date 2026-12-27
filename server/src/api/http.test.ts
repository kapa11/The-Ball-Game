import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ALLOWED_ORIGIN, isAllowedSocketOrigin } from "./http.ts";

describe("isAllowedSocketOrigin", () => {
    it("accepts the game's own origin and clients that send none", () => {
        assert.equal(isAllowedSocketOrigin(ALLOWED_ORIGIN), true);
        assert.equal(isAllowedSocketOrigin(undefined), true);
    });

    it("refuses other websites, including lookalikes and opaque origins", () => {
        assert.equal(isAllowedSocketOrigin("https://evil.example"), false);
        assert.equal(isAllowedSocketOrigin(`${ALLOWED_ORIGIN}.evil.example`), false);
        assert.equal(isAllowedSocketOrigin("null"), false);
    });
});
