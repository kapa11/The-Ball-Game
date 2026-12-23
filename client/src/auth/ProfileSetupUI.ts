import { auth } from "./auth";
import {
    createMyProfile,
    getMyProfile,
    ProfileApiError,
    type PlayerProfile,
} from "../api/profile";
import { errorMarkup, fieldMarkup, FieldLock } from "../ui/wallForm";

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
    private readonly fields = new FieldLock();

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

        const screen = document.createElement("main");
        screen.className = "tbg-wall";

        screen.innerHTML = `
            <form class="tbg-wall-column" id="tbg-profile-setup-form" novalidate>
                <h1 class="tbg-wall-title">Player setup</h1>
                <p class="tbg-wall-note">Choose how other players will see you. You are signed in as ${accountEmail}.</p>
                ${fieldMarkup({
                    id: "tbg-profile-display-name",
                    name: "displayName",
                    label: "Display name",
                    type: "text",
                    autocomplete: "name",
                    maxLength: MAX_DISPLAY_NAME_LENGTH,
                    value: initialDisplayName,
                })}
                ${fieldMarkup({
                    id: "tbg-profile-username",
                    name: "username",
                    label: "Username",
                    type: "text",
                    autocomplete: "username",
                    maxLength: 24,
                    value: initialUsername,
                })}
                ${errorMarkup("tbg-error-banner", "tbg-error-text")}
                <button type="submit" class="tbg-wall-main" id="tbg-submit-btn">
                    <span id="tbg-submit-label">Save player</span>
                </button>
                <button type="button" class="tbg-wall-quiet" id="tbg-profile-signout">
                    Sign out
                </button>
            </form>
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
            // Also stops the form being saved while signing out.
            this.isLoading = true;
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

        const label = this.rootEl.querySelector<HTMLElement>("#tbg-submit-label");
        if (label) label.textContent = loading ? "Saving..." : "Save player";
        this.fields.set(this.rootEl.querySelector<HTMLElement>("#tbg-profile-setup-form"), loading);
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
