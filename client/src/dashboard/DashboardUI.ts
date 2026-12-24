import { auth } from "../auth/auth";
import type { AuthenticatedUser } from "../auth/AuthUI";
import { MatchHistoryPanel, type HistoryPlace } from "../matches/MatchHistoryPanel";
import { RoomActionsPanel } from "../rooms/RoomActionsPanel";
import type { CreateRoomInput, JoinRoomInput } from "../rooms/roomTypes";
import { background } from "../scene/background";
import { bindPointing, escapeHtml, markChosen, showFocus } from "../ui/list";
import { frame } from "../ui/page";

type DashboardView = "home" | "create" | "join" | "history";

interface MenuItem {
    name: string;
    /** Where it leads. Sign out leads nowhere of its own. */
    view: Exclude<DashboardView, "home"> | null;
}

const MENU: readonly MenuItem[] = [
    { name: "Create a room", view: "create" },
    { name: "Join a room", view: "join" },
    { name: "Match history", view: "history" },
    { name: "Sign out", view: null },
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
            callbacks.onSelectMatch,
            () => this.open("create")
        );
    }

    /** True once the player has chosen Sign out. */
    public get signingOut(): boolean {
        return this.isSigningOut;
    }

    /** Opens on the menu, or back in match history where the player left it. */
    public mount(history?: HistoryPlace): void {
        const screen = document.createElement("main");
        // On the document, so keys also work after a click on the wall.
        document.addEventListener("keydown", this.onKeyDown);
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
        document.removeEventListener("keydown", this.onKeyDown);
        this.matchHistoryPanel.destroy();
        if (this.rootEl) {
            this.rootEl.remove();
            this.rootEl = null;
        }
    }

    private readonly onKeyDown = (event: KeyboardEvent): void => {
        if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key === "Escape") {
            if (this.view !== "home") this.goBack();
            return;
        }
        if (event.key === "Tab") showFocus(true);
        if (this.view !== "home" && this.view !== "history") return;
        if (!["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
        if (this.view === "home") {
            this.moveInMenu(event.key);
        } else {
            if (event.key === "ArrowLeft" || event.key === "ArrowRight") return;
            this.matchHistoryPanel.move(event.key === "ArrowDown" ? 1 : -1);
        }
        showFocus(true);
        event.preventDefault();
    };

    /** The menu is two by two beside the ball, and one column on narrow screens. */
    private moveInMenu(key: string): void {
        const { choice } = this;
        const items = this.rootEl?.querySelectorAll<HTMLElement>(".tbg-page-item");
        const narrow = window.matchMedia("(max-width: 45rem)").matches;
        const forward = key === "ArrowDown" || key === "ArrowRight";
        const beside: Record<string, number> = {
            ArrowDown: choice | 2,
            ArrowUp: choice & 1,
            ArrowLeft: choice & 2,
            ArrowRight: choice | 1,
        };
        const next = narrow ? (choice + (forward ? 1 : 3)) % 4 : beside[key];
        items?.forEach((item) => {
            if (item.dataset.item === String(next)) item.focus({ preventScroll: true });
        });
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
        showFocus(false);
        root.className = `tbg-page tbg-page--${view}`;

        if (view === "home") {
            root.innerHTML = this.getMenuMarkup();
            background.show("home", root, { choice: this.choice });
            this.bindMenu(root);
            return;
        }

        if (view === "history") {
            root.innerHTML = this.matchHistoryPanel.getMarkup();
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
        const item = (index: number, side: "left" | "right") => `
            <button
                type="button"
                class="tbg-page-item"
                data-item="${index}"
                style="--item: ${index}"
                data-line="${side}"
                data-dim
                ${MENU[index].view ? "" : `id="tbg-dashboard-signout"`}
            >${MENU[index].name}</button>
        `;
        return frame({
            top: `<h1 class="tbg-page-note">${greeting()}, ${escapeHtml(name)}</h1>`,
            left: item(0, "left") + item(2, "left"),
            right: item(1, "right") + item(3, "right"),
        });
    }

    private bindMenu(root: HTMLElement): void {
        const items = [
            ...root.querySelectorAll<HTMLButtonElement>(".tbg-page-item"),
        ].sort((a, b) => Number(a.dataset.item) - Number(b.dataset.item));

        // Pointing at an item or moving to it turns the ball to that item's panel.
        const choose = (index: number) => {
            this.choice = index;
            markChosen(items, index);
            background.set({ choice: index });
        };
        items.forEach((item, index) => {
            item.addEventListener("focus", () => choose(index));
            item.addEventListener("click", () => {
                const { view } = MENU[index];
                if (view) this.open(view);
                else void this.signOut(items, item);
            });
        });
        bindPointing(items);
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
