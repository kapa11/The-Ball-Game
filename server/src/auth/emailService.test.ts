import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
    checkEmailDelivery,
    ensureFrontendCallbackUrl,
    resolveSmtpConfig,
    SmtpConfigurationError,
    type AuthEmailSender,
} from "./emailService.ts";
import {
    createBetterAuthInstance,
    EMAIL_VERIFICATION_EXPIRES_IN_SECONDS,
    PASSWORD_RESET_EXPIRES_IN_SECONDS,
} from "./authCore.ts";

const VALID_TEST_SECRET = "b".repeat(48);

describe("SMTP Configuration & Redirect Helpers", () => {
    it("reports a mail server that cannot be reached instead of throwing", async (t) => {
        t.mock.method(console, "error", () => {});
        assert.equal(await checkEmailDelivery({}), false);
        assert.equal(
            await checkEmailDelivery({
                SMTP_HOST: "127.0.0.1",
                SMTP_PORT: "1",
                SMTP_USER: "u",
                SMTP_PASS: "p",
            }),
            false
        );
    });

    it("throws SmtpConfigurationError when required SMTP env vars are missing or invalid", () => {
        assert.throws(() => resolveSmtpConfig({}), SmtpConfigurationError);
        assert.throws(
            () => resolveSmtpConfig({ SMTP_HOST: "smtp.gmail.com" }),
            SmtpConfigurationError
        );
        assert.throws(
            () =>
                resolveSmtpConfig({
                    SMTP_HOST: "smtp.gmail.com",
                    SMTP_PORT: "not-a-port",
                    SMTP_USER: "sender@example.com",
                    SMTP_PASS: "app-password",
                }),
            SmtpConfigurationError
        );
        assert.throws(
            () =>
                resolveSmtpConfig({
                    SMTP_HOST: "smtp.gmail.com",
                    SMTP_PORT: "70000",
                    SMTP_USER: "sender@example.com",
                    SMTP_PASS: "app-password",
                }),
            SmtpConfigurationError
        );
        assert.throws(
            () =>
                resolveSmtpConfig({
                    SMTP_HOST: "smtp.gmail.com",
                    SMTP_PORT: "465",
                    SMTP_USER: "sender@example.com",
                }),
            SmtpConfigurationError
        );
    });

    it("resolves secure=true for port 465 and secure=false for port 587", () => {
        const sslConfig = resolveSmtpConfig({
            SMTP_HOST: "smtp.gmail.com",
            SMTP_PORT: "465",
            SMTP_USER: "sender@example.com",
            SMTP_PASS: "app-password",
        });
        assert.equal(sslConfig.host, "smtp.gmail.com");
        assert.equal(sslConfig.port, 465);
        assert.equal(sslConfig.secure, true);

        const startTlsConfig = resolveSmtpConfig({
            SMTP_HOST: "smtp.gmail.com",
            SMTP_PORT: "587",
            SMTP_USER: "sender@example.com",
            SMTP_PASS: "app-password",
        });
        assert.equal(startTlsConfig.port, 587);
        assert.equal(startTlsConfig.secure, false);
    });

    it("normalizes missing, root, or untrusted callbackURLs to the configured frontend origin", () => {
        const clientOrigin = "https://the-ball-game-client.vercel.app";
        const defaultVerify = `${clientOrigin}/?verified=1`;
        const defaultReset = `${clientOrigin}/?view=reset-password`;

        // Replaces "/" callbackURL
        const fromRoot = ensureFrontendCallbackUrl(
            "https://api.roboskope.com/api/auth/verify-email?token=abc&callbackURL=%2F",
            defaultVerify,
            clientOrigin
        );
        assert.equal(
            new URL(fromRoot).searchParams.get("callbackURL"),
            defaultVerify
        );

        // Replaces empty callbackURL
        const fromEmpty = ensureFrontendCallbackUrl(
            "https://api.roboskope.com/api/auth/reset-password/tok123?callbackURL=",
            defaultReset,
            clientOrigin
        );
        assert.equal(
            new URL(fromEmpty).searchParams.get("callbackURL"),
            defaultReset
        );

        // Preserves valid frontend callbackURL
        const valid = ensureFrontendCallbackUrl(
            `https://api.roboskope.com/api/auth/verify-email?token=abc&callbackURL=${encodeURIComponent(defaultVerify)}`,
            defaultVerify,
            clientOrigin
        );
        assert.equal(
            new URL(valid).searchParams.get("callbackURL"),
            defaultVerify
        );

        // Replaces untrusted external origin callbackURL
        const untrusted = ensureFrontendCallbackUrl(
            "https://api.roboskope.com/api/auth/verify-email?token=abc&callbackURL=https%3A%2F%2Fevil.example.com%2Fphish",
            defaultVerify,
            clientOrigin
        );
        assert.equal(
            new URL(untrusted).searchParams.get("callbackURL"),
            defaultVerify
        );
    });

    it("configures Better Auth with email verification, password reset callbacks, and secure expirations", async () => {
        const sentVerification: Array<{ to: string; url: string }> = [];
        const sentReset: Array<{ to: string; url: string }> = [];

        const mockSender: AuthEmailSender = {
            async sendVerificationEmail({ to, url }) {
                sentVerification.push({ to, url });
            },
            async sendPasswordResetEmail({ to, url }) {
                sentReset.push({ to, url });
            },
        };

        const mockDb = {} as Parameters<typeof createBetterAuthInstance>[0];
        const auth = createBetterAuthInstance(
            mockDb,
            {
                BETTER_AUTH_SECRET: VALID_TEST_SECRET,
                BETTER_AUTH_URL: "https://api.roboskope.com",
                CLIENT_ORIGIN: "https://the-ball-game-client.vercel.app",
            },
            { emailSender: mockSender }
        );

        assert.equal(auth.options.emailAndPassword?.enabled, true);
        assert.equal(
            auth.options.emailAndPassword?.requireEmailVerification,
            true
        );
        assert.equal(
            auth.options.emailAndPassword?.resetPasswordTokenExpiresIn,
            PASSWORD_RESET_EXPIRES_IN_SECONDS
        );
        assert.equal(
            auth.options.emailAndPassword?.revokeSessionsOnPasswordReset,
            true
        );
        assert.equal(auth.options.emailVerification?.sendOnSignUp, true);
        assert.equal(
            auth.options.emailVerification?.autoSignInAfterVerification,
            true
        );
        assert.equal(
            auth.options.emailVerification?.expiresIn,
            EMAIL_VERIFICATION_EXPIRES_IN_SECONDS
        );

        // Invoke callbacks directly to verify URL normalization and delegation
        await auth.options.emailVerification?.sendVerificationEmail?.({
            user: {
                id: "u1",
                email: "player@example.com",
                name: "Player One",
                emailVerified: false,
                createdAt: new Date(),
                updatedAt: new Date(),
            },
            url: "https://api.roboskope.com/api/auth/verify-email?token=t1&callbackURL=%2F",
            token: "t1",
        });

        await auth.options.emailAndPassword?.sendResetPassword?.({
            user: {
                id: "u1",
                email: "player@example.com",
                name: "Player One",
                emailVerified: true,
                createdAt: new Date(),
                updatedAt: new Date(),
            },
            url: "https://api.roboskope.com/api/auth/reset-password/r1?callbackURL=",
            token: "r1",
        });

        assert.equal(sentVerification.length, 1);
        assert.equal(sentVerification[0].to, "player@example.com");
        assert.equal(
            new URL(sentVerification[0].url).searchParams.get("callbackURL"),
            "https://the-ball-game-client.vercel.app/?verified=1"
        );

        assert.equal(sentReset.length, 1);
        assert.equal(sentReset[0].to, "player@example.com");
        assert.equal(
            new URL(sentReset[0].url).searchParams.get("callbackURL"),
            "https://the-ball-game-client.vercel.app/?view=reset-password"
        );
    });
});
