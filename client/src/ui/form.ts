/** Show and Hide at the end of password fields. */
export function bindPasswordToggles(root: HTMLElement): void {
    root.querySelectorAll<HTMLButtonElement>("[data-toggle-password]").forEach((button) => {
        const input = root.querySelector<HTMLInputElement>(`#${button.dataset.togglePassword}`);
        const name = button.getAttribute("aria-label")?.replace("Show ", "") ?? "password";
        button.addEventListener("click", () => {
            if (!input) return;
            const show = button.textContent === "Show";
            if (input.matches(".tbg-page-secret")) input.toggleAttribute("data-shown", show);
            else input.type = show ? "text" : "password";
            button.textContent = show ? "Hide" : "Show";
            button.setAttribute("aria-label", `${show ? "Hide" : "Show"} ${name}`);
        });
    });
}

/** Locks a form's fields while it is being sent, and gives the keyboard back afterwards. */
export class FieldLock {
    private focused: HTMLElement | null = null;

    public set(form: HTMLElement | null, locked: boolean): void {
        if (!form) return;
        if (locked && document.activeElement instanceof HTMLElement) {
            this.focused = form.contains(document.activeElement) ? document.activeElement : null;
        }
        form.querySelectorAll<HTMLInputElement | HTMLButtonElement>("input, button").forEach(
            (control) => {
                control.disabled = locked;
            }
        );
        if (!locked) {
            this.focused?.focus({ preventScroll: true });
            this.focused = null;
        }
    }
}
