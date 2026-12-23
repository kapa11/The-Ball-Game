import type {
    CreateRoomInput,
    JoinRoomInput,
    MaxPlayersOption,
} from "./roomTypes";
import { background } from "../scene/background";
import { bindPasswordToggles, errorMarkup, fieldMarkup, FieldLock } from "../ui/wallForm";

const ALLOWED_MAX_PLAYERS: readonly MaxPlayersOption[] = [2, 4, 6];
const DEFAULT_MAX_PLAYERS: MaxPlayersOption = 4;

export class RoomActionsPanel {
    private readonly onCreateRoom: (input: CreateRoomInput) => Promise<void>;
    private readonly onJoinRoom: (input: JoinRoomInput) => Promise<void>;
    private isBusy = false;
    private readonly fields = new FieldLock();

    constructor(
        onCreateRoom: (input: CreateRoomInput) => Promise<void>,
        onJoinRoom: (input: JoinRoomInput) => Promise<void>
    ) {
        this.onCreateRoom = onCreateRoom;
        this.onJoinRoom = onJoinRoom;
    }

    /** True while a room is being created or joined. */
    public get busy(): boolean {
        return this.isBusy;
    }

    public getCreateMarkup(): string {
        const sizes = ALLOWED_MAX_PLAYERS.map(
            (players) => `
                <button
                    type="button"
                    class="tbg-wall-pick"
                    data-players="${players}"
                    aria-pressed="${players === DEFAULT_MAX_PLAYERS}"
                >${players / 2} v ${players / 2}</button>
            `
        );
        return `
            <form class="tbg-wall-column" id="tbg-create-room-form" novalidate>
                <h1 class="tbg-wall-title">Create a room</h1>
                ${fieldMarkup({
                    id: "tbg-room-name",
                    name: "roomName",
                    label: "Room name",
                    type: "text",
                    autocomplete: "off",
                    maxLength: 36,
                })}
                ${fieldMarkup({
                    id: "tbg-create-password",
                    name: "password",
                    label: "Password",
                    type: "password",
                    // Stops the browser filling in the player's own account password.
                    autocomplete: "new-password",
                    maxLength: 32,
                })}
                <fieldset class="tbg-wall-sizes">
                    <legend>Team size</legend>
                    <input type="hidden" id="tbg-max-players" name="maxPlayers" value="${DEFAULT_MAX_PLAYERS}" />
                    ${sizes.join("")}
                </fieldset>
                ${errorMarkup("tbg-create-error", "tbg-create-error-text")}
                <div class="tbg-wall-row">
                    <button type="submit" class="tbg-wall-main" id="tbg-create-submit-btn">Create room</button>
                    <button type="button" class="tbg-wall-quiet" data-back>Back</button>
                </div>
            </form>
        `;
    }

    public getJoinMarkup(): string {
        return `
            <form class="tbg-wall-column tbg-wall-column--low" id="tbg-join-room-form" novalidate>
                <h1 class="tbg-wall-title">Join a room</h1>
                ${fieldMarkup({
                    id: "tbg-join-name",
                    name: "roomName",
                    label: "Room name",
                    type: "text",
                    autocomplete: "off",
                    maxLength: 36,
                })}
                ${fieldMarkup({
                    id: "tbg-join-password",
                    name: "password",
                    label: "Password",
                    type: "password",
                    autocomplete: "new-password",
                    maxLength: 32,
                })}
                ${errorMarkup("tbg-join-error", "tbg-join-error-text")}
                <div class="tbg-wall-row">
                    <button type="submit" class="tbg-wall-main" id="tbg-join-submit-btn">Join room</button>
                    <button type="button" class="tbg-wall-quiet" data-back>Back</button>
                </div>
            </form>
        `;
    }

    /** Connects whichever of the two forms is on the page. */
    public bindEvents(root: HTMLElement): void {
        const createForm = root.querySelector<HTMLFormElement>("#tbg-create-room-form");
        const joinForm = root.querySelector<HTMLFormElement>("#tbg-join-room-form");
        bindPasswordToggles(root);
        if (createForm) this.bindSizes(createForm);

        createForm?.addEventListener("submit", (e) => {
            e.preventDefault();
            void this.handleCreateSubmit(root, createForm);
        });

        joinForm?.addEventListener("submit", (e) => {
            e.preventDefault();
            void this.handleJoinSubmit(root, joinForm);
        });
    }

    /** The team size buttons fill in the form's maxPlayers, and the ball lifts a panel for each player. */
    private bindSizes(form: HTMLFormElement): void {
        const field = form.querySelector<HTMLInputElement>("#tbg-max-players");
        const buttons = form.querySelectorAll<HTMLButtonElement>("[data-players]");
        const pick = (players: number) => {
            if (field) field.value = String(players);
            buttons.forEach((button) => {
                button.setAttribute("aria-pressed", String(Number(button.dataset.players) === players));
            });
            background.set({ teamSize: players / 2 });
        };
        buttons.forEach((button) => {
            button.addEventListener("click", () => pick(Number(button.dataset.players)));
        });
        pick(DEFAULT_MAX_PLAYERS);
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
        const rawMax = Number(formData.get("maxPlayers") ?? DEFAULT_MAX_PLAYERS);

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
            : DEFAULT_MAX_PLAYERS;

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

        const button = root.querySelector<HTMLButtonElement>(`#tbg-${target}-submit-btn`);
        if (button) {
            const ready = target === "create" ? "Create room" : "Join room";
            const busy = target === "create" ? "Creating..." : "Joining...";
            button.textContent = loading ? busy : ready;
        }
        this.fields.set(root.querySelector<HTMLElement>(`#tbg-${target}-room-form`), loading);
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
