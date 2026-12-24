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
import { background } from "../scene/background";
import {
    buildAuthenticatedUser,
    describeError,
    MAX_DISPLAY_NAME_LENGTH,
    USERNAME_TAKEN,
    validateProfileInput,
    type AuthenticatedUser,
    type ProfileSetupContext,
} from "./ProfileSetupUI";
import { beside, frame, pageField } from "../ui/page";
import { bindPasswordToggles, FieldLock } from "../ui/form";
import { escapeHtml } from "../ui/list";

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

const EMAIL_NOT_SENT = "The email couldn’t be sent. Please try again.";
const PASSWORDS_DIFFER = "The passwords don’t match.";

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
    /** Forgot password shows that the link was sent, in place of the form. */
    private resetSent = false;
    /** Check your email was reached by creating an account. The server doesn't say when the email already has one. */
    private signedUp = false;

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
        this.resetSent = false;

        this.render();
        document.addEventListener("keydown", this.onKeyDown);

        if (options.initialError) {
            this.showError(options.initialError);
        }
        if (options.initialSuccess) {
            this.showSuccess(options.initialSuccess);
        }
    }

    public destroy(): void {
        document.removeEventListener("keydown", this.onKeyDown);
        if (this.rootEl) {
            this.rootEl.remove();
            this.rootEl = null;
        }
    }

    /** Escape goes back to sign in. */
    private readonly onKeyDown = (event: KeyboardEvent): void => {
        if (event.key !== "Escape" || event.isComposing || this.mode === "signin") return;
        this.switchMode("signin");
    };

    private switchMode(
        nextMode: AuthMode,
        options?: {
            email?: string;
            signedUp?: boolean;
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
        this.resetSent = false;
        this.signedUp = options?.signedUp ?? false;
        this.render();
        if (options?.error) {
            this.showError(options.error);
        }
        if (options?.success) {
            this.showSuccess(options.success);
        }
        this.focusFirst();
    }

    /** Shows the same page again after what it has to say has changed. */
    private refresh(): void {
        this.render();
        this.focusFirst();
    }

    private focusFirst(): void {
        this.rootEl
            ?.querySelector<HTMLElement>("input:not([type=hidden]), button")
            ?.focus({ preventScroll: true });
    }

    private render(): void {
        if (this.rootEl) {
            this.rootEl.remove();
        }

        const screen = document.createElement("main");
        screen.className = `tbg-page tbg-page--loose tbg-page--${this.mode}`;
        screen.innerHTML = this.getMarkup();

        this.container.appendChild(screen);
        this.rootEl = screen;

        this.bindEvents(screen);
        background.show("loose", screen);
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
            <p id="tbg-error-banner" role="alert" hidden><span id="tbg-error-text"></span></p>
            <p id="tbg-success-banner" role="status" hidden><span id="tbg-success-text"></span></p>
        `;
    }

    private getSignInMarkup(): string {
        return this.getFormMarkup(
            beside(
                "left",
                `
                <h1 class="tbg-page-title--big">The Ball Game</h1>
                ${this.getEmailMarkup("right")}
                ${pageField({
                    id: "tbg-password",
                    name: "password",
                    label: "Password",
                    type: "password",
                    autocomplete: "current-password",
                    line: "right",
                })}
                ${this.getBannersMarkup()}
                ${this.getSubmitMarkup()}
                <div class="tbg-page-links">
                    <button type="button" class="tbg-page-quiet" id="tbg-signin-resend-btn" hidden>Send the email again</button>
                    <button type="button" class="tbg-page-quiet" id="tbg-switch-mode">Create an account</button>
                    <button type="button" class="tbg-page-quiet" id="tbg-forgot-link">Forgot password</button>
                </div>
                `
            )
        );
    }

    private getSignUpMarkup(): string {
        return this.getFormMarkup(
            frame({
                top: "<h1>Create an account</h1>",
                left: [
                    pageField({
                        id: "tbg-display-name",
                        name: "displayName",
                        label: "Display name",
                        type: "text",
                        autocomplete: "name",
                        maxLength: MAX_DISPLAY_NAME_LENGTH,
                        line: "left",
                    }),
                    pageField({
                        id: "tbg-username",
                        name: "username",
                        label: "Username",
                        type: "text",
                        autocomplete: "off",
                        maxLength: 24,
                        line: "left",
                    }),
                    this.getEmailMarkup("left"),
                ].join(""),
                right:
                    this.getNewPasswordMarkup("Password", "right") +
                    this.getConfirmPasswordMarkup(),
                low: `
                    ${this.getBannersMarkup()}
                    ${this.getSubmitMarkup()}
                    <div class="tbg-page-links">
                        <button type="button" class="tbg-page-quiet" id="tbg-switch-mode">I already have one</button>
                    </div>
                `,
            })
        );
    }

    private getVerifyEmailMarkup(): string {
        const email = escapeHtml(this.pendingEmail);
        // Without an address, the player came from a link that failed.
        const words = email
            ? `
                <h1>Check your email</h1>
                <p class="tbg-page-note">We sent a link to ${email}. Open it to finish creating your account.</p>
                <p class="tbg-page-note">It works for 24 hours. If you can’t see it, look in your spam folder.${this.signedUp ? " If you’ve signed up with this email before, sign in instead." : ""}</p>
                <input type="hidden" name="email" value="${email}" />
            `
            : `
                <h1>That link didn’t work</h1>
                <p class="tbg-page-note">It may be old or already used. Enter your email and we’ll send a new one.</p>
                ${this.getEmailMarkup()}
            `;
        return this.getFormMarkup(
            beside(
                "above",
                words + this.getBannersMarkup() + this.getSubmitMarkup() + this.getBackMarkup()
            )
        );
    }

    private getForgotPasswordMarkup(): string {
        if (this.resetSent) {
            return beside(
                "right",
                `
                <h1>Check your email</h1>
                <p class="tbg-page-note">If ${escapeHtml(this.pendingEmail)} has an account, a link to set a new password is on its way. It works for 1 hour.</p>
                <button type="button" class="tbg-page-main" id="tbg-back-signin">Back to sign in</button>
                <div class="tbg-page-links">
                    <button type="button" class="tbg-page-quiet" id="tbg-request-new-reset">Use a different email</button>
                </div>
                `
            );
        }
        return this.getFormMarkup(
            beside(
                "right",
                `
                <h1>Forgot password</h1>
                <p class="tbg-page-note">Enter your email and we’ll send you a link to set a new one.</p>
                ${this.getEmailMarkup("left")}
                ${this.getBannersMarkup()}
                ${this.getSubmitMarkup()}
                ${this.getBackMarkup()}
                `
            )
        );
    }

    private getResetPasswordMarkup(): string {
        if (!this.resetToken || this.resetTokenError) {
            return beside(
                "right",
                `
                <h1>This link has expired</h1>
                <p class="tbg-page-note">Links to set a new password work once, for 1 hour.</p>
                <button type="button" class="tbg-page-main" id="tbg-request-new-reset">Send a new link</button>
                ${this.getBackMarkup()}
                `
            );
        }
        return this.getFormMarkup(
            frame({
                top: "<h1>Set a new password</h1>",
                left: this.getNewPasswordMarkup("New password", "left"),
                right: this.getConfirmPasswordMarkup(),
                low: this.getBannersMarkup() + this.getSubmitMarkup() + this.getBackMarkup(),
            })
        );
    }

    private getFormMarkup(content: string): string {
        return `<form class="tbg-page-form" id="tbg-auth-form" novalidate>${content}</form>`;
    }

    private getEmailMarkup(line?: "left" | "right"): string {
        return pageField({
            id: "tbg-email",
            name: "email",
            label: "Email",
            type: "email",
            // The email is what players sign in with, so password managers should save it as the username.
            autocomplete: "username",
            value: escapeHtml(this.pendingEmail),
            line,
        });
    }

    private getNewPasswordMarkup(label: string, line: "left" | "right"): string {
        return pageField({
            id: "tbg-password",
            name: "password",
            label,
            type: "password",
            autocomplete: "new-password",
            line,
        });
    }

    private getConfirmPasswordMarkup(): string {
        return pageField({
            id: "tbg-confirm-password",
            name: "confirmPassword",
            label: "Confirm password",
            type: "password",
            autocomplete: "new-password",
            line: "right",
        });
    }

    private getSubmitMarkup(): string {
        return `
            <button type="submit" class="tbg-page-main" id="tbg-submit-btn">
                <span id="tbg-submit-label">${this.getSubmitLabels().defaultLabel}</span>
            </button>
        `;
    }

    private getBackMarkup(): string {
        return `
            <div class="tbg-page-links">
                <button type="button" class="tbg-page-quiet" id="tbg-back-signin">Back to sign in</button>
            </div>
        `;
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

    /** Red, unless it only says what to do next. */
    private showError(message: string, look: "wrong" | "calm" = "wrong"): void {
        if (!this.rootEl) return;
        this.clearSuccess();
        const banner = this.rootEl.querySelector<HTMLElement>("#tbg-error-banner");
        const text = this.rootEl.querySelector<HTMLElement>("#tbg-error-text");
        if (!banner || !text) return;

        text.textContent = message;
        banner.toggleAttribute("data-calm", look === "calm");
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
                    defaultLabel: this.pendingEmail ? "Send it again" : "Send a new link",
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
        background.set({ busy: loading });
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
                    const resendBtn = this.rootEl?.querySelector<HTMLButtonElement>(
                        "#tbg-signin-resend-btn"
                    );
                    if (resendBtn) {
                        resendBtn.hidden = false;
                    }
                    this.showError(
                        "Verify your email before you sign in. The link is in your inbox.",
                        "calm"
                    );
                } else {
                    this.showError(
                        response.error.code === "INVALID_EMAIL_OR_PASSWORD"
                            ? "Wrong email or password."
                            : response.error.message || "Could not sign in. Please try again."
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

                    const message = describeError(profileErr);
                    this.showError(message);
                    this.setLoadingState(false);
                    return;
                }
            }

            this.showError("Unable to complete sign-in. Please try again.");
            this.setLoadingState(false);
        } catch (err) {
            this.showError(describeError(err));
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

            this.setLoadingState(false);
            if (response.error) {
                this.showError(EMAIL_NOT_SENT);
                return;
            }
            this.switchMode("verify-email", { email });
        } catch {
            this.showError(EMAIL_NOT_SENT);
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
            this.showError(PASSWORDS_DIFFER);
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
                this.switchMode("verify-email", { email, signedUp: true });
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
                            ? USERNAME_TAKEN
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

                const message = describeError(profileErr);

                this.callbacks.onProfileSetupRequired({
                    email: sessionEmail,
                    displayName,
                    username,
                    initialError: message,
                });
                return;
            }
        } catch (err) {
            this.showError(describeError(err));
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

        this.setLoadingState(true);

        try {
            const response = await auth.sendVerificationEmail({
                email,
                callbackURL: getEmailVerificationCallbackUrl(),
            });

            this.setLoadingState(false);
            if (response.error) {
                this.showError(EMAIL_NOT_SENT);
                return;
            }
            if (this.pendingEmail) {
                this.showSuccess("Sent again.");
                return;
            }
            // The first link failed. Now there is a new one, so say where it went.
            this.pendingEmail = email;
            this.refresh();
        } catch {
            this.showError(EMAIL_NOT_SENT);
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

            this.setLoadingState(false);
            if (response.error) {
                this.showError(EMAIL_NOT_SENT);
                return;
            }
            this.resetSent = true;
            this.refresh();
        } catch {
            this.showError(EMAIL_NOT_SENT);
            this.setLoadingState(false);
        }
    }

    private async handleResetPassword(form: HTMLFormElement): Promise<void> {
        if (this.isLoading) return;
        this.clearError();
        this.clearSuccess();

        // Without one the form isn't shown.
        if (!this.resetToken) return;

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
            this.showError(PASSWORDS_DIFFER);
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
                    this.resetTokenError = response.error.code || "INVALID_TOKEN";
                    this.setLoadingState(false);
                    this.refresh();
                    return;
                }

                this.showError(errMsg || "Unable to reset password. Please try again.");
                this.setLoadingState(false);
                return;
            }

            this.setLoadingState(false);
            this.switchMode("signin", {
                success:
                    "Your password is updated. Sign in with the new one.",
            });
        } catch (err) {
            this.showError(describeError(err));
            this.setLoadingState(false);
        }
    }
}
