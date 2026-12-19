import { auth } from "./auth";
import {
    createMyProfile,
    getMyProfile,
    ProfileApiError,
    type PlayerProfile,
} from "../api/profile";

export interface AuthenticatedUser {
    id: string;
    playerId: string;
    name: string;
    email: string;
    username?: string;
}

export interface ProfileSetupContext {
    email: string;
    displayName?: string;
    username?: string;
    initialError?: string;
}

export const USERNAME_REGEX = /^[a-zA-Z0-9_]{3,24}$/;
export const MAX_DISPLAY_NAME_LENGTH = 32;

export function buildAuthenticatedUser(
    profile: PlayerProfile,
    email: string
): AuthenticatedUser {
    return {
        id: profile.userId,
        playerId: profile.id,
        name: profile.displayName,
        email,
        username: profile.username,
    };
}

export function validateProfileInput(
    displayName: string,
    username: string
): string | null {
    const trimmedDisplayName = displayName.trim();
    const trimmedUsername = username.trim();

    if (!trimmedDisplayName || !trimmedUsername) {
        return "Both display name and username are required.";
    }

    if (
        trimmedDisplayName.length < 1 ||
        trimmedDisplayName.length > MAX_DISPLAY_NAME_LENGTH
    ) {
        return `Display name must be between 1 and ${MAX_DISPLAY_NAME_LENGTH} characters.`;
    }

    if (!USERNAME_REGEX.test(trimmedUsername)) {
        return "Username must be 3–24 characters and contain only letters, numbers, and underscores.";
    }

    return null;
}

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

export interface ProfileSetupCallbacks {
    onSuccess: (user: AuthenticatedUser) => void;
    onAuthExpired: (message: string) => void;
    onSignOut: () => void;
}

export class ProfileSetupUI {
    private readonly container: HTMLElement;
    private readonly context: ProfileSetupContext;
    private readonly callbacks: ProfileSetupCallbacks;
    private rootEl: HTMLElement | null = null;
    private isLoading = false;

    constructor(
        container: HTMLElement,
        context: ProfileSetupContext,
        callbacks: ProfileSetupCallbacks
    ) {
        this.container = container;
        this.context = context;
        this.callbacks = callbacks;
    }

    public mount(): void {
        this.render();
        if (this.context.initialError) {
            this.showError(this.context.initialError);
        }
    }

    public destroy(): void {
        if (this.rootEl) {
            this.rootEl.remove();
            this.rootEl = null;
        }
    }

    private render(): void {
        if (this.rootEl) {
            this.rootEl.remove();
        }

        const initialDisplayName = escapeHtml(this.context.displayName ?? "");
        const initialUsername = escapeHtml(this.context.username ?? "");
        const accountEmail = escapeHtml(this.context.email);

        const screen = document.createElement("div");
        screen.className = "tbg-auth-screen";

        screen.innerHTML = `
            <div class="tbg-pitch-backdrop" aria-hidden="true">
                <div class="tbg-pitch-glow-orb"></div>
                <svg class="tbg-pitch-svg" viewBox="0 0 1200 720" xmlns="http://www.w3.org/2000/svg">
                    <rect x="60" y="40" width="1080" height="640" rx="6" />
                    <line x1="600" y1="40" x2="600" y2="680" />
                    <circle cx="600" cy="360" r="92" />
                    <circle cx="600" cy="360" r="4" fill="rgba(34, 197, 94, 0.25)" />
                    <rect x="60" y="180" width="170" height="360" />
                    <rect x="60" y="265" width="64" height="190" />
                    <path d="M 230 290 A 85 85 0 0 1 230 430" />
                    <rect x="970" y="180" width="170" height="360" />
                    <rect x="1076" y="265" width="64" height="190" />
                    <path d="M 970 290 A 85 85 0 0 0 970 430" />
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
                        <span class="tbg-brand-pill-text">Player Profile Setup</span>
                    </div>
                    <h1 class="tbg-logo">TB<span class="tbg-logo-accent">G</span></h1>
                    <p class="tbg-tagline">Finish setting up your club identity.</p>
                </header>

                <section class="tbg-auth-card" aria-live="polite">
                    <div class="tbg-card-header">
                        <h2 class="tbg-card-title">Complete your player profile</h2>
                        <p class="tbg-card-subtitle">
                            Choose a display name and unique username for ${accountEmail}.
                        </p>
                    </div>

                    <form class="tbg-form" id="tbg-profile-setup-form" novalidate>
                        <div class="tbg-error-banner" id="tbg-error-banner" role="alert" hidden>
                            <svg class="tbg-error-icon" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                                <path fill-rule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-8-5a.75.75 0 01.75.75v4.5a.75.75 0 01-1.5 0v-4.5A.75.75 0 0110 5zm0 10a1 1 0 100-2 1 1 0 000 2z" clip-rule="evenodd" />
                            </svg>
                            <span id="tbg-error-text"></span>
                        </div>

                        <div class="tbg-field">
                            <label class="tbg-label" for="tbg-profile-display-name">Display Name</label>
                            <div class="tbg-input-wrapper">
                                <input
                                    class="tbg-input"
                                    id="tbg-profile-display-name"
                                    name="displayName"
                                    type="text"
                                    autocomplete="name"
                                    maxlength="${MAX_DISPLAY_NAME_LENGTH}"
                                    placeholder="Alex Hunter"
                                    value="${initialDisplayName}"
                                    required
                                />
                            </div>
                        </div>

                        <div class="tbg-field">
                            <label class="tbg-label" for="tbg-profile-username">Username</label>
                            <div class="tbg-input-wrapper">
                                <input
                                    class="tbg-input"
                                    id="tbg-profile-username"
                                    name="username"
                                    type="text"
                                    autocomplete="username"
                                    maxlength="24"
                                    placeholder="alex_10"
                                    value="${initialUsername}"
                                    required
                                />
                            </div>
                        </div>

                        <button type="submit" class="tbg-submit-btn" id="tbg-submit-btn">
                            <span id="tbg-submit-label">Save Player Profile</span>
                        </button>
                    </form>

                    <footer class="tbg-auth-footer">
                        Wrong account?
                        <button type="button" class="tbg-switch-link" id="tbg-profile-signout">
                            Sign Out
                        </button>
                    </footer>
                </section>
            </div>
        `;

        this.container.appendChild(screen);
        this.rootEl = screen;

        const form = screen.querySelector<HTMLFormElement>("#tbg-profile-setup-form");
        const signOutBtn = screen.querySelector<HTMLButtonElement>("#tbg-profile-signout");

        form?.addEventListener("submit", (e) => {
            e.preventDefault();
            void this.handleSubmit(form);
        });

        signOutBtn?.addEventListener("click", async () => {
            if (this.isLoading) return;
            signOutBtn.disabled = true;
            signOutBtn.textContent = "Signing out...";
            try {
                await auth.signOut();
            } finally {
                this.callbacks.onSignOut();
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

        const submitBtn = this.rootEl.querySelector<HTMLButtonElement>("#tbg-submit-btn");
        const inputs = this.rootEl.querySelectorAll<HTMLInputElement>(".tbg-input");
        const signOutBtn = this.rootEl.querySelector<HTMLButtonElement>("#tbg-profile-signout");

        inputs.forEach((input) => {
            input.disabled = loading;
        });

        if (signOutBtn) {
            signOutBtn.disabled = loading;
        }

        if (submitBtn) {
            submitBtn.disabled = loading;
            if (loading) {
                submitBtn.innerHTML = `
                    <span class="tbg-btn-spinner" aria-hidden="true"></span>
                    <span>Saving profile...</span>
                `;
            } else {
                submitBtn.innerHTML = `<span id="tbg-submit-label">Save Player Profile</span>`;
            }
        }
    }

    private async handleSubmit(form: HTMLFormElement): Promise<void> {
        if (this.isLoading) return;
        this.clearError();

        const formData = new FormData(form);
        const displayName = String(formData.get("displayName") ?? "").trim();
        const username = String(formData.get("username") ?? "").trim();

        const validationError = validateProfileInput(displayName, username);
        if (validationError) {
            this.showError(validationError);
            return;
        }

        this.setLoadingState(true);

        try {
            const profile = await createMyProfile({ username, displayName });
            this.callbacks.onSuccess(
                buildAuthenticatedUser(profile, this.context.email)
            );
        } catch (err) {
            if (err instanceof ProfileApiError) {
                if (err.status === 401) {
                    this.callbacks.onAuthExpired(
                        "Your session has expired. Please sign in again."
                    );
                    return;
                }

                if (err.status === 409) {
                    // Distinguish between an existing profile for this user vs a taken username.
                    if (err.message.toLowerCase().includes("already exists")) {
                        try {
                            const existingProfile = await getMyProfile();
                            this.callbacks.onSuccess(
                                buildAuthenticatedUser(existingProfile, this.context.email)
                            );
                            return;
                        } catch {
                            // Fall through to showing the error message
                        }
                    }

                    this.showError(
                        err.message ||
                            "That username is already taken. Please choose another."
                    );
                    this.setLoadingState(false);
                    return;
                }

                this.showError(err.message || "Could not save your player profile.");
                this.setLoadingState(false);
                return;
            }

            const message =
                err instanceof Error
                    ? err.message
                    : "A network error occurred while saving your player profile.";
            this.showError(message);
            this.setLoadingState(false);
        }
    }
}
