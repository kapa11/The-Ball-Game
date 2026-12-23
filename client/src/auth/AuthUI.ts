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
import { bindPasswordToggles, errorMarkup, fieldMarkup, FieldLock } from "../ui/wallForm";
import { escapeHtml } from "../ui/wallList";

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
    /** Called after moving between the sign-in pages. */
    onModeChange?: (mode: AuthMode) => void;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 8;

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
    private readonly fields = new FieldLock();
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
        this.rootEl
            ?.querySelector<HTMLElement>("input:not([type=hidden]), button")
            ?.focus({ preventScroll: true });
        this.callbacks.onModeChange?.(nextMode);
    }

    private render(): void {
        if (this.rootEl) {
            this.rootEl.remove();
        }

        const screen = document.createElement("main");
        screen.className = "tbg-wall";
        screen.innerHTML = this.getMarkup();

        this.container.appendChild(screen);
        this.rootEl = screen;

        this.bindEvents(screen);
    }

    private getMarkup(): string {
        switch (this.mode) {
            case "signup":
                return this.getSignUpMarkup();
            case "verify-email":
                return this.getVerifyEmailMarkup();
            case "forgot-password":
                return this.getForgotPasswordMarkup();
            case "reset-password":
                return this.getResetPasswordMarkup();
            case "signin":
                return this.getSignInMarkup();
        }
    }

    private getBannersMarkup(): string {
        return `
            ${errorMarkup("tbg-error-banner", "tbg-error-text")}
            <p class="tbg-wall-error" id="tbg-success-banner" role="status" hidden>
                <span id="tbg-success-text"></span>
            </p>
        `;
    }

    private getSignInMarkup(): string {
        return `
            <form class="tbg-wall-column tbg-wall-column--low" id="tbg-auth-form" novalidate>
                <h1 class="tbg-wall-title tbg-wall-title--big">The Ball Game</h1>
                ${this.getEmailMarkup()}
                ${fieldMarkup({
                    id: "tbg-password",
                    name: "password",
                    label: "Password",
                    type: "password",
                    autocomplete: "current-password",
                })}
                ${this.getBannersMarkup()}
                ${this.getSubmitMarkup()}
                <button
                    type="button"
                    class="tbg-wall-quiet"
                    id="tbg-signin-resend-btn"
                    ${this.showSignInResendButton ? "" : "hidden"}
                >Send the email again</button>
                <button type="button" class="tbg-wall-quiet" id="tbg-forgot-link">Forgot password</button>
                <button type="button" class="tbg-wall-quiet" id="tbg-switch-mode">Create an account</button>
            </form>
        `;
    }

    private getSignUpMarkup(): string {
        return `
            <form class="tbg-wall-column tbg-wall-column--wide" id="tbg-auth-form" novalidate>
                <h1 class="tbg-wall-title">Create an account</h1>
                <div class="tbg-wall-pair">
                    ${fieldMarkup({
                        id: "tbg-display-name",
                        name: "displayName",
                        label: "Display name",
                        type: "text",
                        autocomplete: "name",
                        maxLength: MAX_DISPLAY_NAME_LENGTH,
                    })}
                    ${fieldMarkup({
                        id: "tbg-username",
                        name: "username",
                        label: "Username",
                        type: "text",
                        autocomplete: "username",
                        maxLength: 24,
                    })}
                </div>
                ${this.getEmailMarkup()}
                <div class="tbg-wall-pair">${this.getNewPasswordMarkup("Password")}</div>
                ${this.getBannersMarkup()}
                ${this.getSubmitMarkup()}
                <button type="button" class="tbg-wall-quiet" id="tbg-switch-mode">I already have one</button>
            </form>
        `;
    }

    private getVerifyEmailMarkup(): string {
        const email = escapeHtml(this.pendingEmail);
        return `
            <form class="tbg-wall-column tbg-wall-column--low" id="tbg-auth-form" novalidate>
                <h1 class="tbg-wall-title">${email ? "Check your email" : "Verify your email"}</h1>
                ${
                    email
                        ? `
                    <p class="tbg-wall-note">We sent a link to ${email}. Open it to finish creating your account.</p>
                    <p class="tbg-wall-note">It works for 24 hours. If you can’t see it, look in your spam folder.</p>
                    <input type="hidden" name="email" value="${email}" />
                `
                        : this.getEmailMarkup()
                }
                ${this.getBannersMarkup()}
                ${this.getSubmitMarkup()}
                ${this.getBackMarkup()}
            </form>
        `;
    }

    private getForgotPasswordMarkup(): string {
        return `
            <form class="tbg-wall-column tbg-wall-column--low" id="tbg-auth-form" novalidate>
                <h1 class="tbg-wall-title">Forgot password</h1>
                <p class="tbg-wall-note">Enter your email and we’ll send you a link to set a new one.</p>
                ${this.getEmailMarkup()}
                ${this.getBannersMarkup()}
                ${this.getSubmitMarkup()}
                ${this.getBackMarkup()}
            </form>
        `;
    }

    private getResetPasswordMarkup(): string {
        if (!this.resetToken || this.resetTokenError) {
            return `
                <div class="tbg-wall-column tbg-wall-column--low">
                    <h1 class="tbg-wall-title">Reset link unavailable</h1>
                    <p class="tbg-wall-error" id="tbg-error-banner" role="alert">
                        <span id="tbg-error-text">${escapeHtml(formatResetError(this.resetTokenError))}</span>
                    </p>
                    <button type="button" class="tbg-wall-main" id="tbg-request-new-reset">Send a new link</button>
                    ${this.getBackMarkup()}
                </div>
            `;
        }
        return `
            <form class="tbg-wall-column tbg-wall-column--low" id="tbg-auth-form" novalidate>
                <h1 class="tbg-wall-title">Set a new password</h1>
                ${this.getNewPasswordMarkup("New password")}
                ${this.getBannersMarkup()}
                ${this.getSubmitMarkup()}
                <button type="button" class="tbg-wall-quiet" id="tbg-request-new-reset" hidden>Send a new link</button>
                ${this.getBackMarkup()}
            </form>
        `;
    }

    private getEmailMarkup(): string {
        return fieldMarkup({
            id: "tbg-email",
            name: "email",
            label: "Email",
            type: "email",
            autocomplete: "email",
            value: escapeHtml(this.pendingEmail),
        });
    }

    private getNewPasswordMarkup(label: string): string {
        return [
            fieldMarkup({
                id: "tbg-password",
                name: "password",
                label,
                type: "password",
                autocomplete: "new-password",
            }),
            fieldMarkup({
                id: "tbg-confirm-password",
                name: "confirmPassword",
                label: "Confirm password",
                type: "password",
                autocomplete: "new-password",
            }),
        ].join("");
    }

    private getSubmitMarkup(): string {
        return `
            <button type="submit" class="tbg-wall-main" id="tbg-submit-btn">
                <span id="tbg-submit-label">${this.getSubmitLabels().defaultLabel}</span>
            </button>
        `;
    }

    private getBackMarkup(): string {
        return `<button type="button" class="tbg-wall-quiet" id="tbg-back-signin">Back to sign in</button>`;
    }

    private bindEvents(screen: HTMLElement): void {
        const form = screen.querySelector<HTMLFormElement>("#tbg-auth-form");
        const switchBtn = screen.querySelector<HTMLButtonElement>("#tbg-switch-mode");
        const forgotBtn = screen.querySelector<HTMLButtonElement>("#tbg-forgot-link");
        const backSignInBtn = screen.querySelector<HTMLButtonElement>("#tbg-back-signin");
        const signInResendBtn = screen.querySelector<HTMLButtonElement>("#tbg-signin-resend-btn");
        const requestNewResetBtn = screen.querySelector<HTMLButtonElement>("#tbg-request-new-reset");


        bindPasswordToggles(screen);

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
                    defaultLabel: "Create account",
                    loadingLabel: "Creating account...",
                };
            case "verify-email":
                return {
                    defaultLabel: "Send it again",
                    loadingLabel: "Sending...",
                };
            case "forgot-password":
                return {
                    defaultLabel: "Send link",
                    loadingLabel: "Sending...",
                };
            case "reset-password":
                return {
                    defaultLabel: "Save password",
                    loadingLabel: "Saving...",
                };
            case "signin":
            default:
                return {
                    defaultLabel: "Sign in",
                    loadingLabel: "Signing in...",
                };
        }
    }

    private setLoadingState(loading: boolean): void {
        this.isLoading = loading;
        if (!this.rootEl) return;

        const label = this.rootEl.querySelector<HTMLElement>("#tbg-submit-label");
        const { defaultLabel, loadingLabel } = this.getSubmitLabels();
        if (label) label.textContent = loading ? loadingLabel : defaultLabel;
        this.fields.set(this.rootEl.querySelector<HTMLElement>("#tbg-auth-form"), loading);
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
