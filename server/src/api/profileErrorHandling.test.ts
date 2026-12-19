import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
    extractPgErrorCode,
    InvalidJsonError,
    PayloadTooLargeError,
} from "./profileErrors.ts";

describe("Profile API error handling", () => {
    it("extracts PostgreSQL 23505 code from both direct errors and Drizzle-wrapped error.cause", () => {
        // Direct pg error
        assert.equal(extractPgErrorCode({ code: "23505" }), "23505");

        // DrizzleQueryError wrapping pg error inside cause
        const drizzleWrapped = new Error(
            'Failed query: insert into "players" ...'
        ) as Error & { cause?: { code: string; detail: string } };
        drizzleWrapped.cause = {
            code: "23505",
            detail: 'Key (lower(username::text))=(alex) already exists.',
        };
        assert.equal(extractPgErrorCode(drizzleWrapped), "23505");

        // Non-matching / non-object errors return null safely
        assert.equal(extractPgErrorCode(null), null);
        assert.equal(extractPgErrorCode("string error"), null);
        assert.equal(extractPgErrorCode(new Error("generic error")), null);
    });

    it("distinguishes InvalidJsonError and PayloadTooLargeError", () => {
        assert.equal(new InvalidJsonError().name, "InvalidJsonError");
        assert.equal(new PayloadTooLargeError().name, "PayloadTooLargeError");
    });
});
