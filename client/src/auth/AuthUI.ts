import { auth } from "./auth";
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

export type { AuthenticatedUser, ProfileSetupContext };

type AuthMode = "signin" | "signup";

export interface AuthUICallbacks {
    onSuccess: (user: AuthenticatedUser) => void;
    onProfileSetupRequired: (context: ProfileSetupContext) => void;
    /** Called after switching between signing in and creating an account. */
    onModeChange?: (mode: AuthMode) => void;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 8;

export class AuthUI {
    private container: HTMLElement;
    private rootEl: HTMLElement | null = null;
    private mode: AuthMode = "signin";
    private isLoading = false;
    private readonly fields = new FieldLock();
    private callbacks: AuthUICallbacks;

    constructor(container: HTMLElement, callbacks: AuthUICallbacks) {
        this.container = container;
        this.callbacks = callbacks;
    }

    public mount(initialMode: AuthMode = "signin", initialError?: string): void {
        this.mode = initialMode;
        this.render();
        if (initialError) {
            this.showError(initialError);
        }
    }

    public destroy(): void {
        if (this.rootEl) {
            this.rootEl.remove();
            this.rootEl = null;
        }
    }

    private switchMode(nextMode: AuthMode): void {
        if (this.isLoading || this.mode === nextMode) return;
        this.mode = nextMode;
        this.render();
        this.rootEl?.querySelector("input")?.focus({ preventScroll: true });
        this.callbacks.onModeChange?.(nextMode);
    }

    private render(): void {
        if (this.rootEl) {
            this.rootEl.remove();
        }

        const screen = document.createElement("main");
        screen.className = "tbg-wall";
        screen.innerHTML = this.mode === "signin" ? this.getSignInMarkup() : this.getSignUpMarkup();

        this.container.appendChild(screen);
        this.rootEl = screen;

        this.bindEvents(screen);
    }

    private getSignInMarkup(): string {
        return `
            <form class="tbg-wall-column tbg-wall-column--low" id="tbg-auth-form" novalidate>
                <h1 class="tbg-wall-title tbg-wall-title--big">The Ball Game</h1>
                ${fieldMarkup({
                    id: "tbg-email",
                    name: "email",
                    label: "Email",
                    type: "email",
                    autocomplete: "email",
                })}
                ${fieldMarkup({
                    id: "tbg-password",
                    name: "password",
                    label: "Password",
                    type: "password",
                    autocomplete: "current-password",
                })}
                ${errorMarkup("tbg-error-banner", "tbg-error-text")}
                <button type="submit" class="tbg-wall-main" id="tbg-submit-btn">
                    <span id="tbg-submit-label">Sign in</span>
                </button>
                <button type="button" class="tbg-wall-quiet" id="tbg-switch-mode">
                    Create an account
                </button>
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
                ${fieldMarkup({
                    id: "tbg-email",
                    name: "email",
                    label: "Email",
                    type: "email",
                    autocomplete: "email",
                })}
                <div class="tbg-wall-pair">
                    ${fieldMarkup({
                        id: "tbg-password",
                        name: "password",
                        label: "Password",
                        type: "password",
                        autocomplete: "new-password",
                    })}
                    ${fieldMarkup({
                        id: "tbg-confirm-password",
                        name: "confirmPassword",
                        label: "Password again",
                        type: "password",
                        autocomplete: "new-password",
                    })}
                </div>
                ${errorMarkup("tbg-error-banner", "tbg-error-text")}
                <button type="submit" class="tbg-wall-main" id="tbg-submit-btn">
                    <span id="tbg-submit-label">Create account</span>
                </button>
                <button type="button" class="tbg-wall-quiet" id="tbg-switch-mode">
                    I already have one
                </button>
            </form>
        `;
    }

    private bindEvents(screen: HTMLElement): void {
        const form = screen.querySelector<HTMLFormElement>("#tbg-auth-form");
        const switchBtn = screen.querySelector<HTMLButtonElement>("#tbg-switch-mode");

        bindPasswordToggles(screen);

        switchBtn?.addEventListener("click", () => {
            this.switchMode(this.mode === "signin" ? "signup" : "signin");
        });

        form?.addEventListener("submit", (e) => {
            e.preventDefault();
            if (this.mode === "signin") {
                void this.handleSignIn(form);
            } else {
                void this.handleSignUp(form);
            }
        });
    }

    private showError(message: string): void {
        if (!this.rootEl) return;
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

    private setLoadingState(loading: boolean): void {
        this.isLoading = loading;
        if (!this.rootEl) return;

        const label = this.rootEl.querySelector<HTMLElement>("#tbg-submit-label");
        if (label) {
            const ready = this.mode === "signin" ? "Sign in" : "Create account";
            const busy = this.mode === "signin" ? "Signing in..." : "Creating account...";
            label.textContent = loading ? busy : ready;
        }
        this.fields.set(this.rootEl.querySelector<HTMLElement>("#tbg-auth-form"), loading);
    }

    private async handleSignIn(form: HTMLFormElement): Promise<void> {
        if (this.isLoading) return;
        this.clearError();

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

        this.setLoadingState(true);

        try {
            const response = await auth.signIn.email({
                email,
                password,
            });

            if (response.error) {
                this.showError(
                    response.error.message || "Invalid email or password. Please try again."
                );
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

    private async handleSignUp(form: HTMLFormElement): Promise<void> {
        if (this.isLoading) return;
        this.clearError();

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
            this.showError("Passwords do not match. Please double-check your confirmation.");
            return;
        }

        this.setLoadingState(true);

        try {
            const response = await auth.signUp.email({
                name: displayName,
                email,
                password,
            });

            if (response.error) {
                this.showError(
                    response.error.message || "Could not create account. Please try again."
                );
                this.setLoadingState(false);
                return;
            }

            if (!response.data?.user) {
                this.setLoadingState(false);
                this.switchMode("signin");
                this.showError(
                    "Account created, but session could not be initialized. Please sign in."
                );
                return;
            }

            const sessionEmail = response.data.user.email;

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
                        this.switchMode("signin");
                        this.showError(
                            "Account created, but your session could not be verified. Please sign in to finish setting up your profile."
                        );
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
}
