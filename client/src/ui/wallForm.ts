/*
  Form pieces for the pages whose words sit straight on the wall, with no card.
  Their styles are the .tbg-wall rules in style.css.
*/

export interface WallField {
    id: string;
    name: string;
    label: string;
    type: "text" | "email" | "password";
    autocomplete: string;
    maxLength?: number;
    /** Already escaped for HTML. */
    value?: string;
}

/** A label, a field on a thin line, and Show at the end of the line for passwords. */
export function fieldMarkup(field: WallField): string {
    const { id, name, label, type, autocomplete, maxLength, value } = field;
    const toggle = `
        <button
            type="button"
            class="tbg-wall-show"
            data-toggle-password="${id}"
            aria-label="Show ${label.toLowerCase()}"
        >Show</button>
    `;
    return `
        <div class="tbg-wall-field">
            <label for="${id}">${label}</label>
            <div class="tbg-wall-line">
                <input
                    id="${id}"
                    name="${name}"
                    type="${type}"
                    autocomplete="${autocomplete}"
                    ${maxLength ? `maxlength="${maxLength}"` : ""}
                    ${value ? `value="${value}"` : ""}
                    required
                />
                ${type === "password" ? toggle : ""}
            </div>
        </div>
    `;
}

/** Hidden until there is something to say. */
export function errorMarkup(id: string, textId: string): string {
    return `
        <p class="tbg-wall-error" id="${id}" role="alert" hidden>
            <span id="${textId}"></span>
        </p>
    `;
}

export function bindPasswordToggles(root: HTMLElement): void {
    root.querySelectorAll<HTMLButtonElement>("[data-toggle-password]").forEach((button) => {
        const input = root.querySelector<HTMLInputElement>(`#${button.dataset.togglePassword}`);
        const name = button.getAttribute("aria-label")?.replace("Show ", "") ?? "password";
        button.addEventListener("click", () => {
            if (!input) return;
            const show = input.type === "password";
            input.type = show ? "text" : "password";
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
