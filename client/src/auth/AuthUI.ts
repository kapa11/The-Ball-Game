import {
    auth,
    consumePendingSignupUsername,
    getEmailVerificationCallbackUrl,
    getPasswordResetRedirectUrl,
    savePendingSignupUsername,
} from "./auth";
import {
    createMyProfile,
    getMyProfile,
    ProfileApiError,
} from "../api/profile";
import {
    buildAuthenticatedUser,
    MAX_DISPLAY_NAME_LENGTH,
    validateProfileInput,
    type AuthenticatedUser,
    type ProfileSetupContext,
} from "./ProfileSetupUI";

export type { AuthenticatedUser, ProfileSetupContext };

export type AuthMode =
    | "signin"
    | "signup"
    | "verify-email"
    | "forgot-password"
    | "reset-password";

export interface AuthMountOptions {
    initialError?: string;
    initialSuccess?: string;
    email?: string;
    resetToken?: string | null;
    resetError?: string | null;
}

export interface AuthUICallbacks {
    onSuccess: (user: AuthenticatedUser) => void;
    onProfileSetupRequired: (context: ProfileSetupContext) => void;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 8;

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function isUnverifiedEmailError(error: {
    code?: string | null;
    message?: string | null;
    status?: number | null;
}): boolean {
    if (error.code === "EMAIL_NOT_VERIFIED" || error.status === 403) {
        return true;
    }
    const msg = (error.message ?? "").toLowerCase();
    return msg.includes("not verified") || msg.includes("verify your email");
}

function formatResetError(code: string | null | undefined): string {
    if (!code) {
        return "This password reset link is invalid or has expired. Please request a new one.";
    }
    const normalized = code.toUpperCase();
    if (normalized === "TOKEN_EXPIRED" || normalized === "EXPIRED") {
        return "This password reset link has expired. Please request a new reset link.";
    }
    return "This password reset link is invalid or has already been used. Please request a new one.";
}

export class AuthUI {
    private container: HTMLElement;
    private rootEl: HTMLElement | null = null;
    private mode: AuthMode = "signin";
    private isLoading = false;
    private callbacks: AuthUICallbacks;
    private pendingEmail = "";
    private resetToken: string | null = null;
    private resetTokenError: string | null = null;
    private showSignInResendButton = false;

    constructor(container: HTMLElement, callbacks: AuthUICallbacks) {
        this.container = container;
        this.callbacks = callbacks;
    }

    public mount(
        initialMode: AuthMode = "signin",
        optionsOrError?: string | AuthMountOptions
    ): void {
        const options: AuthMountOptions =
            typeof optionsOrError === "string"
                ? { initialError: optionsOrError }
                : optionsOrError ?? {};

        this.mode = initialMode;
        this.pendingEmail = options.email?.trim() ?? "";
        this.resetToken = options.resetToken?.trim() || null;
        this.resetTokenError = options.resetError?.trim() || null;
        this.showSignInResendButton = false;

        this.render();

        if (options.initialError) {
            this.showError(options.initialError);
        }
        if (options.initialSuccess) {
            this.showSuccess(options.initialSuccess);
        }
    }

    public destroy(): void {
        if (this.rootEl) {
            this.rootEl.remove();
            this.rootEl = null;
        }
    }

    private switchMode(
        nextMode: AuthMode,
        options?: {
            email?: string;
            success?: string;
            error?: string;
        }
    ): void {
        if (this.isLoading) return;
        this.mode = nextMode;
        if (options?.email !== undefined) {
            this.pendingEmail = options.email.trim();
        }
        if (nextMode !== "reset-password") {
            this.resetToken = null;
            this.resetTokenError = null;
        }
        this.showSignInResendButton = false;
        this.render();
        if (options?.error) {
            this.showError(options.error);
        }
        if (options?.success) {
            this.showSuccess(options.success);
        }
    }

    private render(): void {
        if (this.rootEl) {
            this.rootEl.remove();
        }

        const screen = document.createElement("div");
        screen.className = "tbg-auth-screen";

        let cardMarkup: string;
        switch (this.mode) {
            case "signup":
                cardMarkup = this.getSignUpMarkup();
                break;
            case "verify-email":
                cardMarkup = this.getVerifyEmailMarkup();
                break;
            case "forgot-password":
                cardMarkup = this.getForgotPasswordMarkup();
                break;
            case "reset-password":
                cardMarkup = this.getResetPasswordMarkup();
                break;
            case "signin":
            default:
                cardMarkup = this.getSignInMarkup();
                break;
        }

        screen.innerHTML = `
            <div class="tbg-pitch-backdrop" aria-hidden="true">
                <div class="tbg-pitch-glow-orb"></div>
                <svg class="tbg-pitch-svg" viewBox="0 0 1200 720" xmlns="http://www.w3.org/2000/svg">
                    <!-- Outer touchlines & goal lines -->
                    <rect x="60" y="40" width="1080" height="640" rx="6" />
                    <!-- Halfway line -->
                    <line x1="600" y1="40" x2="600" y2="680" />
                    <!-- Center circle & kickoff spot -->
                    <circle cx="600" cy="360" r="92" />
                    <circle cx="600" cy="360" r="4" fill="rgba(34, 197, 94, 0.25)" />
                    <!-- Left penalty area & goal box -->
                    <rect x="60" y="180" width="170" height="360" />
                    <rect x="60" y="265" width="64" height="190" />
                    <path d="M 230 290 A 85 85 0 0 1 230 430" />
                    <!-- Right penalty area & goal box -->
                    <rect x="970" y="180" width="170" height="360" />
                    <rect x="1076" y="265" width="64" height="190" />
                    <path d="M 970 290 A 85 85 0 0 0 970 430" />
                    <!-- Corner arcs -->
                    <path d="M 60 62 A 22 22 0 0 0 82 40" />
                    <path d="M 1118 40 A 22 22 0 0 0 1140 62" />
                    <path d="M 60 658 A 22 22 0 0 1 82 680" />
                    <path d="M 1118 680 A 22 22 0 0 1 1140 658" />
                </svg>
            </div>

            <div class="tbg-auth-container">
                <header class="tbg-brand">
                    <div class="tbg-brand-badge">
                        <span class="tbg-brand-ball-dot"></span>
                        <span class="tbg-brand-pill-text">Multiplayer Pitch Arena</span>
                    </div>
                    <h1 class="tbg-logo">TB<span class="tbg-logo-accent">G</span></h1>
                    <p class="tbg-tagline">The game starts here.</p>
                </header>

                <section class="tbg-auth-card" aria-live="polite">
                    ${cardMarkup}
                </section>
            </div>
        `;

        this.container.appendChild(screen);
        this.rootEl = screen;

        this.bindEvents(screen);
    }

    private getBannersMarkup(): string {
        return `
            <div class="tbg-error-banner" id="tbg-error-banner" role="alert" hidden>
                <svg class="tbg-error-icon" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                    <path fill-rule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-8-5a.75.75 0 01.75.75v4.5a.75.75 0 01-1.5 0v-4.5A.75.75 0 0110 5zm0 10a1 1 0 100-2 1 1 0 000 2z" clip-rule="evenodd" />
                </svg>
                <span id="tbg-error-text"></span>
            </div>
            <div class="tbg-success-banner" id="tbg-success-banner" role="status" hidden>
                <svg class="tbg-success-icon" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                    <path fill-rule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.857-9.809a.75.75 0 00-1.214-.882l-3.483 4.79-1.88-1.88a.75.75 0 10-1.06 1.061l2.5 2.5a.75.75 0 001.137-.089l4-5.5z" clip-rule="evenodd" />
                </svg>
                <span id="tbg-success-text"></span>
            </div>
        `;
    }

    private getSignInMarkup(): string {
        const prefillEmail = escapeHtml(this.pendingEmail);
        return `
            <div class="tbg-card-header">
                <h2 class="tbg-card-title">Welcome back</h2>
                <p class="tbg-card-subtitle">Sign in to step onto the pitch.</p>
            </div>

            <form class="tbg-form" id="tbg-auth-form" novalidate>
                ${this.getBannersMarkup()}

                <div class="tbg-field">
                    <label class="tbg-label" for="tbg-email">Email</label>
                    <div class="tbg-input-wrapper">
                        <input
                            class="tbg-input"
                            id="tbg-email"
                            name="email"
                            type="email"
                            autocomplete="email"
                            placeholder="player@tbg.gg"
                            value="${prefillEmail}"
                            required
                        />
                    </div>
                </div>

                <div class="tbg-field">
                    <div class="tbg-label-row">
                        <label class="tbg-label" for="tbg-password">Password</label>
                        <button type="button" class="tbg-inline-link" id="tbg-forgot-link">
                            Forgot password?
                        </button>
                    </div>
                    <div class="tbg-input-wrapper">
                        <input
                            class="tbg-input tbg-input--with-toggle"
                            id="tbg-password"
                            name="password"
                            type="password"
                            autocomplete="current-password"
                            placeholder="Enter your password"
                            required
                        />
                        <button
                            type="button"
                            class="tbg-password-toggle"
                            data-toggle-password="tbg-password"
                            aria-label="Show password"
                        >
                            Show
                        </button>
                    </div>
                </div>

                <button type="submit" class="tbg-submit-btn" id="tbg-submit-btn">
                    <span id="tbg-submit-label">Sign In</span>
                </button>

                <button
                    type="button"
                    class="tbg-secondary-btn"
                    id="tbg-signin-resend-btn"
                    ${this.showSignInResendButton ? "" : "hidden"}
                >
                    Resend Verification Email
                </button>
            </form>

            <footer class="tbg-auth-footer">
                New to the club?
                <button type="button" class="tbg-switch-link" id="tbg-switch-mode">
                    Create an account
                </button>
            </footer>
        `;
    }

    private getSignUpMarkup(): string {
        return `
            <div class="tbg-card-header">
                <h2 class="tbg-card-title">Create your player profile</h2>
                <p class="tbg-card-subtitle">Register your club credentials to join live matches.</p>
            </div>

            <form class="tbg-form" id="tbg-auth-form" novalidate>
                ${this.getBannersMarkup()}

                <div class="tbg-form-row">
                    <div class="tbg-field">
                        <label class="tbg-label" for="tbg-display-name">Display Name</label>
                        <div class="tbg-input-wrapper">
                            <input
                                class="tbg-input"
                                id="tbg-display-name"
                                name="displayName"
                                type="text"
                                autocomplete="name"
                                maxlength="${MAX_DISPLAY_NAME_LENGTH}"
                                placeholder="Alex Hunter"
                                required
                            />
                        </div>
                    </div>

                    <div class="tbg-field">
                        <label class="tbg-label" for="tbg-username">Username</label>
                        <div class="tbg-input-wrapper">
                            <input
                                class="tbg-input"
                                id="tbg-username"
                                name="username"
                                type="text"
                                autocomplete="username"
                                maxlength="24"
                                placeholder="alex_10"
                                required
                            />
                        </div>
                    </div>
                </div>

                <div class="tbg-field">
                    <label class="tbg-label" for="tbg-email">Email</label>
                    <div class="tbg-input-wrapper">
                        <input
                            class="tbg-input"
                            id="tbg-email"
                            name="email"
                            type="email"
                            autocomplete="email"
                            placeholder="player@tbg.gg"
                            required
                        />
                    </div>
                </div>

                <div class="tbg-field">
                    <label class="tbg-label" for="tbg-password">Password</label>
                    <div class="tbg-input-wrapper">
                        <input
                            class="tbg-input tbg-input--with-toggle"
                            id="tbg-password"
                            name="password"
                            type="password"
                            autocomplete="new-password"
                            placeholder="At least 8 characters"
                            required
                        />
                        <button
                            type="button"
                            class="tbg-password-toggle"
                            data-toggle-password="tbg-password"
                            aria-label="Show password"
                        >
                            Show
                        </button>
                    </div>
                </div>

                <div class="tbg-field">
                    <label class="tbg-label" for="tbg-confirm-password">Confirm Password</label>
                    <div class="tbg-input-wrapper">
                        <input
                            class="tbg-input tbg-input--with-toggle"
                            id="tbg-confirm-password"
                            name="confirmPassword"
                            type="password"
                            autocomplete="new-password"
                            placeholder="Repeat your password"
                            required
                        />
                        <button
                            type="button"
                            class="tbg-password-toggle"
                            data-toggle-password="tbg-confirm-password"
                            aria-label="Show confirm password"
                        >
                            Show
                        </button>
                    </div>
                </div>

                <button type="submit" class="tbg-submit-btn" id="tbg-submit-btn">
                    <span id="tbg-submit-label">Create Account</span>
                </button>
            </form>

            <footer class="tbg-auth-footer">
                Already have an account?
                <button type="button" class="tbg-switch-link" id="tbg-switch-mode">
                    Sign In
                </button>
            </footer>
        `;
    }

    private getVerifyEmailMarkup(): string {
        const hasEmail = this.pendingEmail.length > 0;
        const safeEmail = escapeHtml(this.pendingEmail);

        return `
            <div class="tbg-card-header">
                <h2 class="tbg-card-title">Verify your email</h2>
                <p class="tbg-card-subtitle">
                    ${
                        hasEmail
                            ? "We sent a verification link to your inbox."
                            : "Enter your email address to receive a new verification link."
                    }
                </p>
            </div>

            <form class="tbg-form" id="tbg-auth-form" novalidate>
                ${this.getBannersMarkup()}

                ${
                    hasEmail
                        ? `
                    <div class="tbg-verify-box">
                        <p class="tbg-verify-text">
                            Please check <strong class="tbg-verify-email-chip">${safeEmail}</strong> and click the verification link to activate your TBG account.
                        </p>
                        <p class="tbg-verify-hint">
                            The link expires in 24 hours. Don't forget to check your spam or junk folder.
                        </p>
                    </div>
                    <input type="hidden" name="email" value="${safeEmail}" />
                `
                        : `
                    <div class="tbg-field">
                        <label class="tbg-label" for="tbg-email">Email</label>
                        <div class="tbg-input-wrapper">
                            <input
                                class="tbg-input"
                                id="tbg-email"
                                name="email"
                                type="email"
                                autocomplete="email"
                                placeholder="player@tbg.gg"
                                required
                            />
                        </div>
                    </div>
                `
                }

                <button type="submit" class="tbg-submit-btn" id="tbg-submit-btn">
                    <span id="tbg-submit-label">Resend Verification Email</span>
                </button>
            </form>

            <footer class="tbg-auth-footer">
                Already verified?
                <button type="button" class="tbg-switch-link" id="tbg-back-signin">
                    Back to Sign In
                </button>
            </footer>
        `;
    }

    private getForgotPasswordMarkup(): string {
        const prefillEmail = escapeHtml(this.pendingEmail);

        return `
            <div class="tbg-card-header">
                <h2 class="tbg-card-title">Reset your password</h2>
                <p class="tbg-card-subtitle">Enter your account email and we'll send you a password reset link.</p>
            </div>

            <form class="tbg-form" id="tbg-auth-form" novalidate>
                ${this.getBannersMarkup()}

                <div class="tbg-field">
                    <label class="tbg-label" for="tbg-email">Email</label>
                    <div class="tbg-input-wrapper">
                        <input
                            class="tbg-input"
                            id="tbg-email"
                            name="email"
                            type="email"
                            autocomplete="email"
                            placeholder="player@tbg.gg"
                            value="${prefillEmail}"
                            required
                        />
                    </div>
                </div>

                <button type="submit" class="tbg-submit-btn" id="tbg-submit-btn">
                    <span id="tbg-submit-label">Send Reset Link</span>
                </button>
            </form>

            <footer class="tbg-auth-footer">
                Remembered your password?
                <button type="button" class="tbg-switch-link" id="tbg-back-signin">
                    Back to Sign In
                </button>
            </footer>
        `;
    }

    private getResetPasswordMarkup(): string {
        const hasValidToken = Boolean(this.resetToken) && !this.resetTokenError;

        if (!hasValidToken) {
            const message = escapeHtml(formatResetError(this.resetTokenError));
            return `
                <div class="tbg-card-header">
                    <h2 class="tbg-card-title">Reset link unavailable</h2>
                    <p class="tbg-card-subtitle">Your password reset link could not be verified.</p>
                </div>

                <div class="tbg-form">
                    <div class="tbg-error-banner" id="tbg-error-banner" role="alert">
                        <svg class="tbg-error-icon" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                            <path fill-rule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-8-5a.75.75 0 01.75.75v4.5a.75.75 0 01-1.5 0v-4.5A.75.75 0 0110 5zm0 10a1 1 0 100-2 1 1 0 000 2z" clip-rule="evenodd" />
                        </svg>
                        <span id="tbg-error-text">${message}</span>
                    </div>

                    <button type="button" class="tbg-submit-btn" id="tbg-request-new-reset">
                        Request a New Reset Link
                    </button>
                </div>

                <footer class="tbg-auth-footer">
                    <button type="button" class="tbg-switch-link" id="tbg-back-signin">
                        Back to Sign In
                    </button>
                </footer>
            `;
        }

        return `
            <div class="tbg-card-header">
                <h2 class="tbg-card-title">Set a new password</h2>
                <p class="tbg-card-subtitle">Choose a strong new password for your TBG account.</p>
            </div>

            <form class="tbg-form" id="tbg-auth-form" novalidate>
                ${this.getBannersMarkup()}

                <div class="tbg-field">
                    <label class="tbg-label" for="tbg-password">New Password</label>
                    <div class="tbg-input-wrapper">
                        <input
                            class="tbg-input tbg-input--with-toggle"
                            id="tbg-password"
                            name="password"
                            type="password"
                            autocomplete="new-password"
                            placeholder="At least 8 characters"
                            required
                        />
                        <button
                            type="button"
                            class="tbg-password-toggle"
                            data-toggle-password="tbg-password"
                            aria-label="Show password"
                        >
                            Show
                        </button>
                    </div>
                </div>

                <div class="tbg-field">
                    <label class="tbg-label" for="tbg-confirm-password">Confirm New Password</label>
                    <div class="tbg-input-wrapper">
                        <input
                            class="tbg-input tbg-input--with-toggle"
                            id="tbg-confirm-password"
                            name="confirmPassword"
                            type="password"
                            autocomplete="new-password"
                            placeholder="Repeat your new password"
                            required
                        />
                        <button
                            type="button"
                            class="tbg-password-toggle"
                            data-toggle-password="tbg-confirm-password"
                            aria-label="Show confirm password"
                        >
                            Show
                        </button>
                    </div>
                </div>

                <button type="submit" class="tbg-submit-btn" id="tbg-submit-btn">
                    <span id="tbg-submit-label">Update Password</span>
                </button>

                <button
                    type="button"
                    class="tbg-secondary-btn"
                    id="tbg-request-new-reset"
                    hidden
                >
                    Request a New Reset Link
                </button>
            </form>

            <footer class="tbg-auth-footer">
                <button type="button" class="tbg-switch-link" id="tbg-back-signin">
                    Back to Sign In
                </button>
            </footer>
        `;
    }

    private bindEvents(screen: HTMLElement): void {
        const form = screen.querySelector<HTMLFormElement>("#tbg-auth-form");
        const switchBtn = screen.querySelector<HTMLButtonElement>("#tbg-switch-mode");
        const forgotBtn = screen.querySelector<HTMLButtonElement>("#tbg-forgot-link");
        const backSignInBtn = screen.querySelector<HTMLButtonElement>("#tbg-back-signin");
        const signInResendBtn = screen.querySelector<HTMLButtonElement>("#tbg-signin-resend-btn");
        const requestNewResetBtn = screen.querySelector<HTMLButtonElement>("#tbg-request-new-reset");
        const toggleButtons = screen.querySelectorAll<HTMLButtonElement>("[data-toggle-password]");

        toggleButtons.forEach((btn) => {
            btn.addEventListener("click", () => {
                const targetId = btn.getAttribute("data-toggle-password");
                if (!targetId) return;
                const input = screen.querySelector<HTMLInputElement>(`#${targetId}`);
                if (!input) return;

                const isHidden = input.type === "password";
                input.type = isHidden ? "text" : "password";
                btn.textContent = isHidden ? "Hide" : "Show";
                btn.setAttribute("aria-label", isHidden ? "Hide password" : "Show password");
            });
        });

        switchBtn?.addEventListener("click", () => {
            this.switchMode(this.mode === "signin" ? "signup" : "signin");
        });

        forgotBtn?.addEventListener("click", () => {
            const emailInput = screen.querySelector<HTMLInputElement>("#tbg-email");
            const currentEmail = emailInput?.value.trim() ?? this.pendingEmail;
            this.switchMode("forgot-password", { email: currentEmail });
        });

        backSignInBtn?.addEventListener("click", () => {
            this.switchMode("signin");
        });

        requestNewResetBtn?.addEventListener("click", () => {
            this.switchMode("forgot-password");
        });

        signInResendBtn?.addEventListener("click", () => {
            const emailInput = screen.querySelector<HTMLInputElement>("#tbg-email");
            const email = emailInput?.value.trim() || this.pendingEmail;
            void this.handleResendFromSignIn(email);
        });

        form?.addEventListener("submit", (e) => {
            e.preventDefault();
            switch (this.mode) {
                case "signin":
                    void this.handleSignIn(form);
                    break;
                case "signup":
                    void this.handleSignUp(form);
                    break;
                case "verify-email":
                    void this.handleResendVerification(form);
                    break;
                case "forgot-password":
                    void this.handleForgotPassword(form);
                    break;
                case "reset-password":
                    void this.handleResetPassword(form);
                    break;
            }
        });
    }

    private showError(message: string): void {
        if (!this.rootEl) return;
        this.clearSuccess();
        const banner = this.rootEl.querySelector<HTMLElement>("#tbg-error-banner");
        const text = this.rootEl.querySelector<HTMLElement>("#tbg-error-text");
        if (!banner || !text) return;

        text.textContent = message;
        banner.hidden = false;
    }

    private clearError(): void {
        if (!this.rootEl) return;
        const banner = this.rootEl.querySelector<HTMLElement>("#tbg-error-banner");
        const text = this.rootEl.querySelector<HTMLElement>("#tbg-error-text");
        if (!banner || !text) return;

        text.textContent = "";
        banner.hidden = true;
    }

    private showSuccess(message: string): void {
        if (!this.rootEl) return;
        this.clearError();
        const banner = this.rootEl.querySelector<HTMLElement>("#tbg-success-banner");
        const text = this.rootEl.querySelector<HTMLElement>("#tbg-success-text");
        if (!banner || !text) return;

        text.textContent = message;
        banner.hidden = false;
    }

    private clearSuccess(): void {
        if (!this.rootEl) return;
        const banner = this.rootEl.querySelector<HTMLElement>("#tbg-success-banner");
        const text = this.rootEl.querySelector<HTMLElement>("#tbg-success-text");
        if (!banner || !text) return;

        text.textContent = "";
        banner.hidden = true;
    }

    private getSubmitLabels(): { defaultLabel: string; loadingLabel: string } {
        switch (this.mode) {
            case "signup":
                return {
                    defaultLabel: "Create Account",
                    loadingLabel: "Creating account...",
                };
            case "verify-email":
                return {
                    defaultLabel: "Resend Verification Email",
                    loadingLabel: "Sending email...",
                };
            case "forgot-password":
                return {
                    defaultLabel: "Send Reset Link",
                    loadingLabel: "Sending reset link...",
                };
            case "reset-password":
                return {
                    defaultLabel: "Update Password",
                    loadingLabel: "Updating password...",
                };
            case "signin":
            default:
                return {
                    defaultLabel: "Sign In",
                    loadingLabel: "Signing in...",
                };
        }
    }

    private setLoadingState(loading: boolean): void {
        this.isLoading = loading;
        if (!this.rootEl) return;

        const submitBtn = this.rootEl.querySelector<HTMLButtonElement>("#tbg-submit-btn");
        const inputs = this.rootEl.querySelectorAll<HTMLInputElement>(".tbg-input");
        const auxButtons = this.rootEl.querySelectorAll<HTMLButtonElement>(
            "#tbg-switch-mode, #tbg-forgot-link, #tbg-back-signin, #tbg-signin-resend-btn, #tbg-request-new-reset"
        );

        inputs.forEach((input) => {
            input.disabled = loading;
        });

        auxButtons.forEach((btn) => {
            btn.disabled = loading;
        });

        if (submitBtn) {
            submitBtn.disabled = loading;
            const { defaultLabel, loadingLabel } = this.getSubmitLabels();

            if (loading) {
                submitBtn.innerHTML = `
                    <span class="tbg-btn-spinner" aria-hidden="true"></span>
                    <span>${loadingLabel}</span>
                `;
            } else {
                submitBtn.innerHTML = `<span id="tbg-submit-label">${defaultLabel}</span>`;
            }
        }
    }

    private async handleSignIn(form: HTMLFormElement): Promise<void> {
        if (this.isLoading) return;
        this.clearError();
        this.clearSuccess();

        const formData = new FormData(form);
        const email = String(formData.get("email") ?? "").trim();
        const password = String(formData.get("password") ?? "");

        if (!email || !password) {
            this.showError("Please enter both your email and password.");
            return;
        }

        if (!EMAIL_REGEX.test(email)) {
            this.showError("Please enter a valid email address.");
            return;
        }

        this.pendingEmail = email;
        this.setLoadingState(true);

        try {
            const response = await auth.signIn.email({
                email,
                password,
                callbackURL: getEmailVerificationCallbackUrl(),
            });

            if (response.error) {
                if (isUnverifiedEmailError(response.error)) {
                    this.showSignInResendButton = true;
                    const resendBtn = this.rootEl?.querySelector<HTMLButtonElement>(
                        "#tbg-signin-resend-btn"
                    );
                    if (resendBtn) {
                        resendBtn.hidden = false;
                    }
                    this.showError(
                        "Please verify your email address before signing in. Check your inbox or resend the verification email below."
                    );
                } else {
                    this.showError(
                        response.error.message ||
                            "Invalid email or password. Please try again."
                    );
                }
                this.setLoadingState(false);
                return;
            }

            if (response.data?.user) {
                const sessionEmail = response.data.user.email;
                const sessionName = response.data.user.name;

                try {
                    const profile = await getMyProfile();
                    this.callbacks.onSuccess(
                        buildAuthenticatedUser(profile, sessionEmail)
                    );
                    return;
                } catch (profileErr) {
                    if (profileErr instanceof ProfileApiError) {
                        if (profileErr.status === 404) {
                            this.callbacks.onProfileSetupRequired({
                                email: sessionEmail,
                                displayName: sessionName,
                                username: consumePendingSignupUsername(sessionEmail),
                            });
                            return;
                        }

                        if (profileErr.status === 401) {
                            this.showError(
                                "Your session could not be verified. Please sign in again."
                            );
                            this.setLoadingState(false);
                            return;
                        }

                        this.showError(
                            profileErr.message ||
                                "Signed in, but failed to load your player profile. Please try again."
                        );
                        this.setLoadingState(false);
                        return;
                    }

                    const message =
                        profileErr instanceof Error
                            ? profileErr.message
                            : "Signed in, but failed to load your player profile. Please try again.";
                    this.showError(message);
                    this.setLoadingState(false);
                    return;
                }
            }

            this.showError("Unable to complete sign-in. Please try again.");
            this.setLoadingState(false);
        } catch (err) {
            const message =
                err instanceof Error
                    ? err.message
                    : "A network error occurred while signing in.";
            this.showError(message);
            this.setLoadingState(false);
        }
    }

    private async handleResendFromSignIn(email: string): Promise<void> {
        if (this.isLoading) return;
        this.clearError();
        this.clearSuccess();

        if (!email || !EMAIL_REGEX.test(email)) {
            this.showError("Please enter a valid email address to resend verification.");
            return;
        }

        this.setLoadingState(true);
        try {
            const response = await auth.sendVerificationEmail({
                email,
                callbackURL: getEmailVerificationCallbackUrl(),
            });

            if (response.error) {
                this.showError(
                    response.error.message ||
                        "Could not resend verification email. Please try again."
                );
                this.setLoadingState(false);
                return;
            }

            this.setLoadingState(false);
            this.showSuccess(
                `Verification email sent to ${email}. Please check your inbox.`
            );
        } catch (err) {
            const message =
                err instanceof Error
                    ? err.message
                    : "A network error occurred while sending the verification email.";
            this.showError(message);
            this.setLoadingState(false);
        }
    }

    private async handleSignUp(form: HTMLFormElement): Promise<void> {
        if (this.isLoading) return;
        this.clearError();
        this.clearSuccess();

        const formData = new FormData(form);
        const displayName = String(formData.get("displayName") ?? "").trim();
        const username = String(formData.get("username") ?? "").trim();
        const email = String(formData.get("email") ?? "").trim();
        const password = String(formData.get("password") ?? "");
        const confirmPassword = String(formData.get("confirmPassword") ?? "");

        if (!displayName || !username || !email || !password || !confirmPassword) {
            this.showError("All fields are required to create an account.");
            return;
        }

        const profileValidationError = validateProfileInput(displayName, username);
        if (profileValidationError) {
            this.showError(profileValidationError);
            return;
        }

        if (!EMAIL_REGEX.test(email)) {
            this.showError("Please enter a valid email address.");
            return;
        }

        if (password.length < MIN_PASSWORD_LENGTH) {
            this.showError(
                `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`
            );
            return;
        }

        if (password !== confirmPassword) {
            this.showError(
                "Passwords do not match. Please double-check your confirmation."
            );
            return;
        }

        this.setLoadingState(true);

        try {
            const response = await auth.signUp.email({
                name: displayName,
                email,
                password,
                callbackURL: getEmailVerificationCallbackUrl(),
            });

            if (response.error) {
                this.showError(
                    response.error.message ||
                        "Could not create account. Please try again."
                );
                this.setLoadingState(false);
                return;
            }

            const createdUser = response.data?.user;
            const sessionToken = response.data?.token;

            // When email verification is required, Better Auth creates the user
            // with emailVerified: false and returns token: null.
            if (!sessionToken || (createdUser && !createdUser.emailVerified)) {
                savePendingSignupUsername(email, username);
                this.setLoadingState(false);
                this.switchMode("verify-email", { email });
                return;
            }

            if (!createdUser) {
                this.setLoadingState(false);
                this.switchMode("signin", {
                    email,
                    error: "Account created, but session could not be initialized. Please sign in.",
                });
                return;
            }

            const sessionEmail = createdUser.email;

            try {
                const profile = await createMyProfile({
                    username,
                    displayName,
                });
                this.callbacks.onSuccess(
                    buildAuthenticatedUser(profile, sessionEmail)
                );
                return;
            } catch (profileErr) {
                if (profileErr instanceof ProfileApiError) {
                    if (profileErr.status === 401) {
                        this.setLoadingState(false);
                        this.switchMode("signin", {
                            email: sessionEmail,
                            error: "Account created, but your session could not be verified. Please sign in to finish setting up your profile.",
                        });
                        return;
                    }

                    if (
                        profileErr.status === 409 &&
                        profileErr.message.toLowerCase().includes("already exists")
                    ) {
                        try {
                            const existingProfile = await getMyProfile();
                            this.callbacks.onSuccess(
                                buildAuthenticatedUser(existingProfile, sessionEmail)
                            );
                            return;
                        } catch {
                            // Fall through to profile setup with error
                        }
                    }

                    const errorMessage =
                        profileErr.status === 409
                            ? profileErr.message ||
                              "That username is already taken. Please choose another."
                            : profileErr.message ||
                              "Account created, but we could not create your player profile. Please try again.";

                    this.callbacks.onProfileSetupRequired({
                        email: sessionEmail,
                        displayName,
                        username,
                        initialError: errorMessage,
                    });
                    return;
                }

                const message =
                    profileErr instanceof Error
                        ? profileErr.message
                        : "Account created, but a network error occurred while saving your player profile. Please try again.";

                this.callbacks.onProfileSetupRequired({
                    email: sessionEmail,
                    displayName,
                    username,
                    initialError: message,
                });
                return;
            }
        } catch (err) {
            const message =
                err instanceof Error
                    ? err.message
                    : "A network error occurred while creating your account.";
            this.showError(message);
            this.setLoadingState(false);
        }
    }

    private async handleResendVerification(form: HTMLFormElement): Promise<void> {
        if (this.isLoading) return;
        this.clearError();
        this.clearSuccess();

        const formData = new FormData(form);
        const email =
            String(formData.get("email") ?? "").trim() || this.pendingEmail;

        if (!email || !EMAIL_REGEX.test(email)) {
            this.showError("Please enter a valid email address.");
            return;
        }

        this.pendingEmail = email;
        this.setLoadingState(true);

        try {
            const response = await auth.sendVerificationEmail({
                email,
                callbackURL: getEmailVerificationCallbackUrl(),
            });

            if (response.error) {
                this.showError(
                    response.error.message ||
                        "Could not resend verification email. Please try again."
                );
                this.setLoadingState(false);
                return;
            }

            this.setLoadingState(false);
            this.showSuccess(
                "Verification email resent! Please check your inbox and spam folder."
            );
        } catch (err) {
            const message =
                err instanceof Error
                    ? err.message
                    : "A network error occurred while resending the verification email.";
            this.showError(message);
            this.setLoadingState(false);
        }
    }

    private async handleForgotPassword(form: HTMLFormElement): Promise<void> {
        if (this.isLoading) return;
        this.clearError();
        this.clearSuccess();

        const formData = new FormData(form);
        const email = String(formData.get("email") ?? "").trim();

        if (!email) {
            this.showError("Please enter your account email address.");
            return;
        }

        if (!EMAIL_REGEX.test(email)) {
            this.showError("Please enter a valid email address.");
            return;
        }

        this.pendingEmail = email;
        this.setLoadingState(true);

        try {
            const response = await auth.requestPasswordReset({
                email,
                redirectTo: getPasswordResetRedirectUrl(),
            });

            if (response.error) {
                this.showError(
                    response.error.message ||
                        "Unable to send password reset email. Please try again."
                );
                this.setLoadingState(false);
                return;
            }

            this.setLoadingState(false);
            this.showSuccess(
                "If an account exists for that email, a password reset link has been sent. Please check your inbox."
            );
        } catch (err) {
            const message =
                err instanceof Error
                    ? err.message
                    : "A network error occurred while requesting a password reset.";
            this.showError(message);
            this.setLoadingState(false);
        }
    }

    private async handleResetPassword(form: HTMLFormElement): Promise<void> {
        if (this.isLoading) return;
        this.clearError();
        this.clearSuccess();

        if (!this.resetToken) {
            this.showError(formatResetError("INVALID_TOKEN"));
            return;
        }

        const formData = new FormData(form);
        const password = String(formData.get("password") ?? "");
        const confirmPassword = String(formData.get("confirmPassword") ?? "");

        if (!password || !confirmPassword) {
            this.showError("Please enter and confirm your new password.");
            return;
        }

        if (password.length < MIN_PASSWORD_LENGTH) {
            this.showError(
                `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`
            );
            return;
        }

        if (password !== confirmPassword) {
            this.showError(
                "Passwords do not match. Please double-check your confirmation."
            );
            return;
        }

        this.setLoadingState(true);

        try {
            const response = await auth.resetPassword({
                newPassword: password,
                token: this.resetToken,
            });

            if (response.error) {
                const errMsg = response.error.message || "";
                const isTokenErr =
                    response.error.code === "INVALID_TOKEN" ||
                    response.error.code === "TOKEN_EXPIRED" ||
                    errMsg.toLowerCase().includes("token") ||
                    errMsg.toLowerCase().includes("expired");

                if (isTokenErr) {
                    this.showError(formatResetError(response.error.code));
                    const requestNewBtn =
                        this.rootEl?.querySelector<HTMLButtonElement>(
                            "#tbg-request-new-reset"
                        );
                    if (requestNewBtn) {
                        requestNewBtn.hidden = false;
                    }
                } else {
                    this.showError(
                        errMsg || "Unable to reset password. Please try again."
                    );
                }

                this.setLoadingState(false);
                return;
            }

            this.setLoadingState(false);
            this.switchMode("signin", {
                success:
                    "Your password has been updated! Sign in with your new password.",
            });
        } catch (err) {
            const message =
                err instanceof Error
                    ? err.message
                    : "A network error occurred while updating your password.";
            this.showError(message);
            this.setLoadingState(false);
        }
    }
}
