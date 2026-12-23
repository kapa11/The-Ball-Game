import { auth } from "./auth";
import {
    createMyProfile,
    getMyProfile,
    ProfileApiError,
    type PlayerProfile,
} from "../api/profile";
import { background } from "../scene/background";
import { frame, pageField } from "../ui/page";
import { FieldLock } from "../ui/wallForm";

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
export const USERNAME_TAKEN = "That username is taken. Try another.";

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

/** What to say when a request failed. A lost connection only gives a technical message, so it gets our own. */
export function describeError(err: unknown): string {
    return err instanceof Error && !(err instanceof TypeError) && err.message
        ? err.message
        : "The game’s server can’t be reached. Please try again.";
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

        const screen = document.createElement("main");
        screen.className = "tbg-page tbg-page--loose";

        const content = frame({
            corner: `<button type="button" class="tbg-page-quiet" id="tbg-profile-signout">Sign out</button>`,
            top: "<h1>Set up your player</h1>",
            left: pageField({
                id: "tbg-profile-display-name",
                name: "displayName",
                label: "Display name",
                type: "text",
                autocomplete: "name",
                maxLength: MAX_DISPLAY_NAME_LENGTH,
                value: initialDisplayName,
                line: "left",
            }),
            right: pageField({
                id: "tbg-profile-username",
                name: "username",
                label: "Username",
                type: "text",
                autocomplete: "off",
                maxLength: 24,
                value: initialUsername,
                line: "right",
            }),
            low: `
                <p id="tbg-error-banner" role="alert" hidden><span id="tbg-error-text"></span></p>
                <button type="submit" class="tbg-page-main" id="tbg-submit-btn">
                    <span id="tbg-submit-label">Save</span>
                </button>
            `,
        });
        screen.innerHTML = `
            <form class="tbg-page-form" id="tbg-profile-setup-form" novalidate>${content}</form>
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

        background.show("loose", screen);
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
        if (label) label.textContent = loading ? "Saving..." : "Save";
        this.fields.set(this.rootEl.querySelector<HTMLElement>("#tbg-profile-setup-form"), loading);
        background.set({ busy: loading });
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

                    this.showError(USERNAME_TAKEN);
                    this.setLoadingState(false);
                    return;
                }

                this.showError(err.message || "Could not save your player profile.");
                this.setLoadingState(false);
                return;
            }

            this.showError(describeError(err));
            this.setLoadingState(false);
        }
    }
}
