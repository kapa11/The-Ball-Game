import { auth } from "../auth/auth";
import type { AuthenticatedUser } from "../auth/AuthUI";
import { MatchHistoryPanel, type HistoryPlace } from "../matches/MatchHistoryPanel";
import { RoomActionsPanel } from "../rooms/RoomActionsPanel";
import type { CreateRoomInput, JoinRoomInput } from "../rooms/roomTypes";
import { background } from "../scene/background";
import { bindArrowKeys, escapeHtml, markChosen } from "../ui/wallList";

type DashboardView = "home" | "create" | "join" | "history";

interface MenuItem {
    name: string;
    hint: string;
    /** Where it leads. Sign out leads nowhere of its own. */
    view: Exclude<DashboardView, "home"> | null;
}

const MENU: readonly MenuItem[] = [
    { name: "Create a room", hint: "Pick a name, a password and a team size.", view: "create" },
    { name: "Join a room", hint: "Use the room name and password a friend gave you.", view: "join" },
    { name: "Match history", hint: "Look back at the matches you have played.", view: "history" },
    { name: "Sign out", hint: "See you next time.", view: null },
];

function greeting(hour = new Date().getHours()): string {
    if (hour >= 5 && hour < 12) return "Good morning";
    if (hour >= 12 && hour < 18) return "Good afternoon";
    return "Good evening";
}

/** The main menu, and the pages it leads to. */
export class DashboardUI {
    private readonly container: HTMLElement;
    private rootEl: HTMLElement | null = null;
    private readonly user: AuthenticatedUser;
    private readonly roomActionsPanel: RoomActionsPanel;
    private readonly matchHistoryPanel: MatchHistoryPanel;
    private readonly onSignOut: () => void;
    private view: DashboardView = "home";
    private choice = 0;
    private isSigningOut = false;

    constructor(
        container: HTMLElement,
        user: AuthenticatedUser,
        callbacks: {
            onCreateRoom: (input: CreateRoomInput) => Promise<void>;
            onJoinRoom: (input: JoinRoomInput) => Promise<void>;
            onSelectMatch: (place: HistoryPlace) => void;
            onSignOut: () => void;
        }
    ) {
        this.container = container;
        this.user = user;
        this.onSignOut = callbacks.onSignOut;
        this.roomActionsPanel = new RoomActionsPanel(
            callbacks.onCreateRoom,
            callbacks.onJoinRoom
        );
        this.matchHistoryPanel = new MatchHistoryPanel(
            user.playerId,
            callbacks.onSelectMatch
        );
    }

    /** Opens on the menu, or back in match history where the player left it. */
    public mount(history?: HistoryPlace): void {
        const screen = document.createElement("main");
        screen.className = "tbg-wall";
        screen.addEventListener("keydown", (event) => {
            if (event.key === "Escape" && this.view !== "home") this.goBack();
        });
        this.container.appendChild(screen);
        this.rootEl = screen;

        if (history) {
            this.choice = MENU.findIndex((item) => item.view === "history");
            this.open("history", history);
        } else {
            this.open("home");
        }
    }

    public destroy(): void {
        this.matchHistoryPanel.destroy();
        if (this.rootEl) {
            this.rootEl.remove();
            this.rootEl = null;
        }
    }

    private goBack(): void {
        // A room is on its way, so stay until it arrives or fails.
        if (this.roomActionsPanel.busy) return;
        this.open("home");
    }

    private open(view: DashboardView, history?: HistoryPlace): void {
        const root = this.rootEl;
        if (!root) return;
        this.matchHistoryPanel.unbind();
        this.view = view;

        if (view === "home") {
            root.innerHTML = this.getMenuMarkup();
            background.show("home", root, { choice: this.choice });
            this.bindMenu(root);
            return;
        }

        if (view === "history") {
            root.innerHTML = this.matchHistoryPanel.getMarkup();
            background.show("history", root);
            this.matchHistoryPanel.bindAndLoad(root, history);
        } else {
            root.innerHTML =
                view === "create"
                    ? this.roomActionsPanel.getCreateMarkup()
                    : this.roomActionsPanel.getJoinMarkup();
            background.show(view, root);
            this.roomActionsPanel.bindEvents(root);
            root.querySelector("input")?.focus({ preventScroll: true });
        }
        root.querySelector("[data-back]")?.addEventListener("click", () => this.goBack());
    }

    private getMenuMarkup(): string {
        const name = this.user.name || this.user.username || this.user.email.split("@")[0];
        const items = MENU.map(
            (item) => `
                <button
                    type="button"
                    class="tbg-wall-item"
                    ${item.view ? "" : `id="tbg-dashboard-signout"`}
                    aria-describedby="tbg-menu-hint"
                >${item.name}</button>
            `
        );
        return `
            <div class="tbg-wall-column tbg-wall-column--low tbg-wall-column--menu">
                <h1 class="tbg-wall-note">${greeting()}, ${escapeHtml(name)}</h1>
                <nav class="tbg-wall-menu" aria-label="Main menu">${items.join("")}</nav>
                <p class="tbg-wall-note tbg-wall-hint" id="tbg-menu-hint"></p>
            </div>
        `;
    }

    private bindMenu(root: HTMLElement): void {
        const items = [...root.querySelectorAll<HTMLButtonElement>(".tbg-wall-item")];
        const hint = root.querySelector<HTMLElement>("#tbg-menu-hint");

        // Pointing at an item or moving to it turns the ball to that item's panel.
        const choose = (index: number) => {
            this.choice = index;
            markChosen(items, index);
            if (hint) hint.textContent = MENU[index].hint;
            background.set({ choice: index });
        };
        items.forEach((item, index) => {
            // Moving the focus too keeps one item chosen, whichever way it was picked.
            item.addEventListener("pointerenter", () => item.focus({ preventScroll: true }));
            item.addEventListener("focus", () => choose(index));
            item.addEventListener("click", () => {
                const { view } = MENU[index];
                if (view) this.open(view);
                else void this.signOut(items, item);
            });
        });
        bindArrowKeys(root.querySelector<HTMLElement>(".tbg-wall-menu"), items);
        choose(this.choice);
        items[this.choice].focus({ preventScroll: true });
    }

    private async signOut(items: HTMLButtonElement[], item: HTMLButtonElement): Promise<void> {
        if (this.isSigningOut) return;
        this.isSigningOut = true;
        for (const other of items) other.disabled = true;
        item.textContent = "Signing out...";
        try {
            await auth.signOut();
        } finally {
            this.onSignOut();
        }
    }
}
