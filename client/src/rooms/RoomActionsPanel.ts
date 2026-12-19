import type {
    CreateRoomInput,
    JoinRoomInput,
    MaxPlayersOption,
} from "./roomTypes";

const ALLOWED_MAX_PLAYERS: readonly MaxPlayersOption[] = [2, 4, 6];

export class RoomActionsPanel {
    private readonly onCreateRoom: (input: CreateRoomInput) => Promise<void>;
    private readonly onJoinRoom: (input: JoinRoomInput) => Promise<void>;
    private isBusy = false;

    constructor(
        onCreateRoom: (input: CreateRoomInput) => Promise<void>,
        onJoinRoom: (input: JoinRoomInput) => Promise<void>
    ) {
        this.onCreateRoom = onCreateRoom;
        this.onJoinRoom = onJoinRoom;
    }

    public getMarkup(): string {
        return `
            <div class="tbg-dashboard-grid">
                <!-- Create a Room Card -->
                <article class="tbg-panel-card tbg-panel-card--create">
                    <div class="tbg-panel-card-header">
                        <div class="tbg-panel-icon tbg-panel-icon--green" aria-hidden="true">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <path stroke-linecap="round" stroke-linejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
                            </svg>
                        </div>
                        <div>
                            <span class="tbg-panel-eyebrow">Host Match</span>
                            <h2 class="tbg-panel-title">Create a Room</h2>
                        </div>
                    </div>

                    <p class="tbg-panel-description">
                        Set up a private pitch, choose a room name and password, and invite friends to join your lobby.
                    </p>

                    <form class="tbg-form" id="tbg-create-room-form" novalidate>
                        <div class="tbg-error-banner" id="tbg-create-error" role="alert" hidden>
                            <svg class="tbg-error-icon" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                                <path fill-rule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-8-5a.75.75 0 01.75.75v4.5a.75.75 0 01-1.5 0v-4.5A.75.75 0 0110 5zm0 10a1 1 0 100-2 1 1 0 000 2z" clip-rule="evenodd" />
                            </svg>
                            <span id="tbg-create-error-text"></span>
                        </div>

                        <div class="tbg-field">
                            <label class="tbg-label" for="tbg-room-name">Room Name</label>
                            <div class="tbg-input-wrapper">
                                <input
                                    class="tbg-input"
                                    id="tbg-room-name"
                                    name="roomName"
                                    type="text"
                                    maxlength="36"
                                    autocomplete="off"
                                    placeholder="Champions Arena"
                                    required
                                />
                            </div>
                        </div>

                        <div class="tbg-form-row">
                            <div class="tbg-field">
                                <label class="tbg-label" for="tbg-create-password">Room Password</label>
                                <div class="tbg-input-wrapper">
                                    <input
                                        class="tbg-input tbg-input--with-toggle"
                                        id="tbg-create-password"
                                        name="password"
                                        type="password"
                                        maxlength="32"
                                        placeholder="Set passkey"
                                        required
                                    />
                                    <button
                                        type="button"
                                        class="tbg-password-toggle"
                                        data-toggle-password="tbg-create-password"
                                        aria-label="Show password"
                                    >
                                        Show
                                    </button>
                                </div>
                            </div>

                            <div class="tbg-field">
                                <label class="tbg-label" for="tbg-max-players">Max Players</label>
                                <div class="tbg-input-wrapper">
                                    <select class="tbg-input tbg-select" id="tbg-max-players" name="maxPlayers">
                                        <option value="2">2 Players (1v1)</option>
                                        <option value="4" selected>4 Players (2v2)</option>
                                        <option value="6">6 Players (3v3)</option>
                                    </select>
                                </div>
                            </div>
                        </div>

                        <button type="submit" class="tbg-submit-btn" id="tbg-create-submit-btn">
                            <span>Create Room</span>
                        </button>
                    </form>
                </article>

                <!-- Join a Room Card -->
                <article class="tbg-panel-card tbg-panel-card--join">
                    <div class="tbg-panel-card-header">
                        <div class="tbg-panel-icon tbg-panel-icon--teal" aria-hidden="true">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <path stroke-linecap="round" stroke-linejoin="round" d="M15.75 9V5.25A2.25 2.25 0 0013.5 3h-6a2.25 2.25 0 00-2.25 2.25v13.5A2.25 2.25 0 007.5 21h6a2.25 2.25 0 002.25-2.25V15m3 0l3-3m0 0l-3-3m3 3H9" />
                            </svg>
                        </div>
                        <div>
                            <span class="tbg-panel-eyebrow">Private Lobby</span>
                            <h2 class="tbg-panel-title">Join a Room</h2>
                        </div>
                    </div>

                    <p class="tbg-panel-description">
                        Have an invite from a friend? Enter the room name and room password to join their private lobby.
                    </p>

                    <form class="tbg-form" id="tbg-join-room-form" novalidate>
                        <div class="tbg-error-banner" id="tbg-join-error" role="alert" hidden>
                            <svg class="tbg-error-icon" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                                <path fill-rule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-8-5a.75.75 0 01.75.75v4.5a.75.75 0 01-1.5 0v-4.5A.75.75 0 0110 5zm0 10a1 1 0 100-2 1 1 0 000 2z" clip-rule="evenodd" />
                            </svg>
                            <span id="tbg-join-error-text"></span>
                        </div>

                        <div class="tbg-field">
                            <label class="tbg-label" for="tbg-join-name">Room Name</label>
                            <div class="tbg-input-wrapper">
                                <input
                                    class="tbg-input"
                                    id="tbg-join-name"
                                    name="roomName"
                                    type="text"
                                    maxlength="36"
                                    autocomplete="off"
                                    placeholder="Champions Arena"
                                    required
                                />
                            </div>
                        </div>

                        <div class="tbg-field">
                            <label class="tbg-label" for="tbg-join-password">Room Password</label>
                            <div class="tbg-input-wrapper">
                                <input
                                    class="tbg-input tbg-input--with-toggle"
                                    id="tbg-join-password"
                                    name="password"
                                    type="password"
                                    maxlength="32"
                                    placeholder="Enter room passkey"
                                    required
                                />
                                <button
                                    type="button"
                                    class="tbg-password-toggle"
                                    data-toggle-password="tbg-join-password"
                                    aria-label="Show password"
                                >
                                    Show
                                </button>
                            </div>
                        </div>

                        <button type="submit" class="tbg-submit-btn tbg-submit-btn--secondary" id="tbg-join-submit-btn">
                            <span>Join Room</span>
                        </button>
                    </form>
                </article>
            </div>
        `;
    }

    public bindEvents(root: HTMLElement): void {
        const createForm = root.querySelector<HTMLFormElement>("#tbg-create-room-form");
        const joinForm = root.querySelector<HTMLFormElement>("#tbg-join-room-form");
        const toggleButtons = root.querySelectorAll<HTMLButtonElement>("[data-toggle-password]");

        toggleButtons.forEach((btn) => {
            btn.addEventListener("click", () => {
                const targetId = btn.getAttribute("data-toggle-password");
                if (!targetId) return;
                const input = root.querySelector<HTMLInputElement>(`#${targetId}`);
                if (!input) return;

                const isHidden = input.type === "password";
                input.type = isHidden ? "text" : "password";
                btn.textContent = isHidden ? "Hide" : "Show";
                btn.setAttribute("aria-label", isHidden ? "Hide password" : "Show password");
            });
        });

        createForm?.addEventListener("submit", (e) => {
            e.preventDefault();
            void this.handleCreateSubmit(root, createForm);
        });

        joinForm?.addEventListener("submit", (e) => {
            e.preventDefault();
            void this.handleJoinSubmit(root, joinForm);
        });
    }

    private async handleCreateSubmit(
        root: HTMLElement,
        form: HTMLFormElement
    ): Promise<void> {
        if (this.isBusy) return;
        this.setBannerError(root, "create", null);

        const formData = new FormData(form);
        const roomName = String(formData.get("roomName") ?? "").trim();
        const password = String(formData.get("password") ?? "").trim();
        const rawMax = Number(formData.get("maxPlayers") ?? 4);

        if (roomName.length < 3 || roomName.length > 36) {
            this.setBannerError(
                root,
                "create",
                "Room name must be between 3 and 36 characters."
            );
            return;
        }

        if (password.length < 3 || password.length > 32) {
            this.setBannerError(
                root,
                "create",
                "Room password must be between 3 and 32 characters."
            );
            return;
        }

        const maxPlayers: MaxPlayersOption = ALLOWED_MAX_PLAYERS.includes(
            rawMax as MaxPlayersOption
        )
            ? (rawMax as MaxPlayersOption)
            : 4;

        this.setSubmitting(root, "create", true);
        try {
            await this.onCreateRoom({
                roomName,
                password,
                maxPlayers,
            });
        } catch (err) {
            this.setBannerError(
                root,
                "create",
                err instanceof Error ? err.message : "Unable to create room."
            );
            this.setSubmitting(root, "create", false);
        }
    }

    private async handleJoinSubmit(
        root: HTMLElement,
        form: HTMLFormElement
    ): Promise<void> {
        if (this.isBusy) return;
        this.setBannerError(root, "join", null);

        const formData = new FormData(form);
        const roomName = String(formData.get("roomName") ?? "").trim();
        const password = String(formData.get("password") ?? "").trim();

        if (!roomName) {
            this.setBannerError(root, "join", "Please enter the room name.");
            return;
        }

        if (!password) {
            this.setBannerError(
                root,
                "join",
                "Please enter the room password to join this private room."
            );
            return;
        }

        this.setSubmitting(root, "join", true);
        try {
            await this.onJoinRoom({
                roomName,
                password,
            });
        } catch (err) {
            this.setBannerError(
                root,
                "join",
                err instanceof Error ? err.message : "Unable to join room."
            );
            this.setSubmitting(root, "join", false);
        }
    }

    private setSubmitting(
        root: HTMLElement,
        target: "create" | "join",
        loading: boolean
    ): void {
        this.isBusy = loading;

        const createBtn = root.querySelector<HTMLButtonElement>("#tbg-create-submit-btn");
        const joinBtn = root.querySelector<HTMLButtonElement>("#tbg-join-submit-btn");

        if (createBtn) {
            createBtn.disabled = loading;
            createBtn.innerHTML =
                loading && target === "create"
                    ? `<span class="tbg-btn-spinner" aria-hidden="true"></span><span>Creating...</span>`
                    : `<span>Create Room</span>`;
        }

        if (joinBtn) {
            joinBtn.disabled = loading;
            joinBtn.innerHTML =
                loading && target === "join"
                    ? `<span class="tbg-btn-spinner" aria-hidden="true"></span><span>Joining...</span>`
                    : `<span>Join Room</span>`;
        }
    }

    private setBannerError(
        root: HTMLElement,
        target: "create" | "join",
        message: string | null
    ): void {
        const banner = root.querySelector<HTMLElement>(`#tbg-${target}-error`);
        const text = root.querySelector<HTMLElement>(`#tbg-${target}-error-text`);
        if (!banner || !text) return;

        if (!message) {
            text.textContent = "";
            banner.hidden = true;
        } else {
            text.textContent = message;
            banner.hidden = false;
        }
    }
}
