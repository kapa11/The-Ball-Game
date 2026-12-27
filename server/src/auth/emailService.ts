import nodemailer, { type Transporter } from "nodemailer";

export interface SmtpConfig {
    host: string;
    port: number;
    secure: boolean;
    user: string;
    pass: string;
}

export class SmtpConfigurationError extends Error {
    public readonly code = "SMTP_CONFIGURATION_ERROR";

    constructor(message: string) {
        super(message);
        this.name = "SmtpConfigurationError";
    }
}

export interface VerificationEmailPayload {
    to: string;
    name?: string | null;
    url: string;
}

export interface PasswordResetEmailPayload {
    to: string;
    name?: string | null;
    url: string;
}

export interface AuthEmailSender {
    sendVerificationEmail(payload: VerificationEmailPayload): Promise<void>;
    sendPasswordResetEmail(payload: PasswordResetEmailPayload): Promise<void>;
}

export function resolveSmtpConfig(
    env: Record<string, string | undefined> = process.env
): SmtpConfig {
    const host = env.SMTP_HOST?.trim();
    const rawPort = env.SMTP_PORT?.trim();
    const user = env.SMTP_USER?.trim();
    const pass = env.SMTP_PASS?.trim();

    if (!host) {
        throw new SmtpConfigurationError("SMTP_HOST must be configured.");
    }

    if (!rawPort) {
        throw new SmtpConfigurationError("SMTP_PORT must be configured.");
    }

    const port = Number(rawPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new SmtpConfigurationError(
            "SMTP_PORT must be a valid integer port between 1 and 65535."
        );
    }

    if (!user) {
        throw new SmtpConfigurationError("SMTP_USER must be configured.");
    }

    if (!pass) {
        throw new SmtpConfigurationError("SMTP_PASS must be configured.");
    }

    return {
        host,
        port,
        secure: port === 465,
        user,
        pass,
    };
}

/**
 * Ensures Better Auth verification/reset links always carry a valid frontend
 * callbackURL pointing at the configured client origin.
 */
export function ensureFrontendCallbackUrl(
    rawUrl: string,
    defaultCallbackUrl: string,
    allowedClientOrigin: string
): string {
    try {
        const parsed = new URL(rawUrl);
        const currentCallback = parsed.searchParams.get("callbackURL");

        if (!currentCallback || currentCallback === "/") {
            parsed.searchParams.set("callbackURL", defaultCallbackUrl);
            return parsed.toString();
        }

        try {
            const parsedCallback = new URL(currentCallback);
            if (parsedCallback.origin !== allowedClientOrigin) {
                parsed.searchParams.set("callbackURL", defaultCallbackUrl);
            }
        } catch {
            parsed.searchParams.set("callbackURL", defaultCallbackUrl);
        }

        return parsed.toString();
    } catch {
        return rawUrl;
    }
}

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function renderEmailTemplate(params: {
    heading: string;
    greeting: string;
    bodyText: string;
    buttonLabel: string;
    actionUrl: string;
    expiryNote: string;
    footerNote: string;
}): { html: string; text: string } {
    const safeHeading = escapeHtml(params.heading);
    const safeGreeting = escapeHtml(params.greeting);
    const safeBody = escapeHtml(params.bodyText);
    const safeButton = escapeHtml(params.buttonLabel);
    const safeUrl = escapeHtml(params.actionUrl);
    const safeExpiry = escapeHtml(params.expiryNote);
    const safeFooter = escapeHtml(params.footerNote);

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeHeading}</title>
</head>
<body style="margin:0;padding:0;background-color:#060907;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#f3f7f4;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#060907;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;background-color:#0d1410;border:1px solid rgba(34,197,94,0.28);border-radius:14px;overflow:hidden;">
          <tr>
            <td style="padding:28px 32px 18px;text-align:center;border-bottom:1px solid rgba(255,255,255,0.08);">
              <div style="font-size:28px;font-weight:900;letter-spacing:-0.03em;color:#f3f7f4;">TB<span style="color:#22c55e;">G</span></div>
              <div style="margin-top:4px;font-size:12px;letter-spacing:0.14em;text-transform:uppercase;color:#4ade80;">The Ball Game</div>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 32px;">
              <h1 style="margin:0 0 12px;font-size:20px;font-weight:700;color:#f3f7f4;">${safeHeading}</h1>
              <p style="margin:0 0 14px;font-size:15px;line-height:1.55;color:#cbd5ce;">${safeGreeting}</p>
              <p style="margin:0 0 24px;font-size:15px;line-height:1.55;color:#cbd5ce;">${safeBody}</p>
              <table role="presentation" cellspacing="0" cellpadding="0" style="margin:0 auto 24px;">
                <tr>
                  <td align="center" style="border-radius:10px;background-color:#22c55e;">
                    <a href="${safeUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:13px 28px;font-size:15px;font-weight:700;color:#041208;text-decoration:none;border-radius:10px;">
                      ${safeButton}
                    </a>
                  </td>
                </tr>
              </table>
              <p style="margin:0 0 12px;font-size:13px;line-height:1.5;color:#98a89d;">${safeExpiry}</p>
              <p style="margin:0 0 16px;font-size:12px;line-height:1.5;color:#74857a;word-break:break-all;">
                If the button above doesn't work, copy and paste this link into your browser:<br />
                <a href="${safeUrl}" style="color:#4ade80;text-decoration:underline;">${safeUrl}</a>
              </p>
              <p style="margin:0;font-size:12px;line-height:1.5;color:#5c6e62;">${safeFooter}</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

    const text = [
        `The Ball Game (TBG) — ${params.heading}`,
        "",
        params.greeting,
        "",
        params.bodyText,
        "",
        `${params.buttonLabel}: ${params.actionUrl}`,
        "",
        params.expiryNote,
        "",
        params.footerNote,
    ].join("\n");

    return { html, text };
}

function createTransporter(config: SmtpConfig): Transporter {
    return nodemailer.createTransport({
        host: config.host,
        port: config.port,
        secure: config.secure,
        auth: {
            user: config.user,
            pass: config.pass,
        },
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 15_000,
    });
}

/**
 * Signs in to the mail server without sending anything, and logs the reason if that
 * fails. Players are told an email was sent either way, because a different answer
 * would reveal which addresses have accounts, so the log is where a problem shows.
 */
export async function checkEmailDelivery(
    env: Record<string, string | undefined> = process.env
): Promise<boolean> {
    let transporter: Transporter | null = null;
    try {
        transporter = createTransporter(resolveSmtpConfig(env));
        await transporter.verify();
        return true;
    } catch (error) {
        console.error(
            "EMAIL IS NOT WORKING: players will not get verification or password reset emails.",
            error instanceof Error ? error.message : String(error)
        );
        return false;
    } finally {
        transporter?.close();
    }
}

export function createSmtpEmailSender(
    env: Record<string, string | undefined> = process.env
): AuthEmailSender {
    let cachedTransporter: Transporter | null = null;
    let cachedFromAddress: string | null = null;

    const getTransporter = (): { transporter: Transporter; from: string } => {
        if (cachedTransporter && cachedFromAddress) {
            return { transporter: cachedTransporter, from: cachedFromAddress };
        }

        const config = resolveSmtpConfig(env);
        cachedTransporter = createTransporter(config);
        cachedFromAddress = `"The Ball Game (TBG)" <${config.user}>`;

        return { transporter: cachedTransporter, from: cachedFromAddress };
    };

    const sendMailSafely = async (params: {
        to: string;
        subject: string;
        html: string;
        text: string;
    }): Promise<void> => {
        const { transporter, from } = getTransporter();
        try {
            await transporter.sendMail({
                from,
                to: params.to,
                subject: params.subject,
                html: params.html,
                text: params.text,
            });
        } catch (error) {
            const err = error as Error & { code?: string; responseCode?: number };
            console.error("SMTP email delivery failed:", {
                name: err?.name ?? "UnknownError",
                code: err?.code ?? null,
                responseCode: err?.responseCode ?? null,
                message: err instanceof Error ? err.message : String(error),
            });
            throw new Error("Failed to send authentication email.");
        }
    };

    return {
        async sendVerificationEmail({ to, name, url }) {
            const greeting = name?.trim()
                ? `Hi ${name.trim()},`
                : "Hi there,";
            const { html, text } = renderEmailTemplate({
                heading: "Verify your email address",
                greeting,
                bodyText:
                    "Welcome to The Ball Game! Please confirm your email address so you can sign in and step onto the pitch.",
                buttonLabel: "Verify Email",
                actionUrl: url,
                expiryNote: "This verification link expires in 24 hours.",
                footerNote:
                    "If you didn't create a TBG account, you can safely ignore this email.",
            });

            await sendMailSafely({
                to,
                subject: "Verify your email — The Ball Game (TBG)",
                html,
                text,
            });
        },

        async sendPasswordResetEmail({ to, name, url }) {
            const greeting = name?.trim()
                ? `Hi ${name.trim()},`
                : "Hi there,";
            const { html, text } = renderEmailTemplate({
                heading: "Reset your password",
                greeting,
                bodyText:
                    "We received a request to reset the password for your TBG account. Click the button below to choose a new password.",
                buttonLabel: "Reset Password",
                actionUrl: url,
                expiryNote: "This password reset link expires in 1 hour.",
                footerNote:
                    "If you didn't request a password reset, you can safely ignore this email and your password will remain unchanged.",
            });

            await sendMailSafely({
                to,
                subject: "Reset your password — The Ball Game (TBG)",
                html,
                text,
            });
        },
    };
}
