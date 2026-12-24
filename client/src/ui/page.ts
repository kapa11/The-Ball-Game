/*
  Layouts for the pages that sit around the ball. Each one leaves an empty square where
  the ball goes, so words can't run into it. scene/background.ts measures that square,
  moves the ball there and draws the thin lines.

  data-dim marks words that the wall should be darker behind.
  data-line marks something with a line to the ball, and says which side of the ball it is on:
  left, right, or short for a list row whose line stops at its near end.
  data-on or data-lit lights that line up. Fields light up by themselves.

  Their styles are the .tbg-page rules in style.css.
*/

export interface PageParts {
    /** The top left corner, for the way back. */
    leave?: string;
    /** The top right corner. */
    corner?: string;
    top?: string;
    left?: string;
    right?: string;
    low?: string;
}

/** The ball in the middle, with words above, below and on each side. */
export function frame(parts: PageParts): string {
    const { leave = "", corner = "", top = "", left = "", right = "", low = "" } = parts;
    return `
        <div class="tbg-page-leave">${leave}</div>
        <div class="tbg-page-corner">${corner}</div>
        <div class="tbg-page-top" data-dim>${top}</div>
        <div class="tbg-page-left" data-dim>${left}</div>
        <div class="tbg-page-ball" data-ball aria-hidden="true"></div>
        <div class="tbg-page-right" data-dim>${right}</div>
        <div class="tbg-page-low" data-dim>${low}</div>
    `;
}

/** The ball to the left of the words, to their right, or above them. */
export function beside(ball: "left" | "right" | "above", words: string): string {
    return `
        <div class="tbg-page-ball tbg-page-ball--${ball}" data-ball aria-hidden="true"></div>
        <div class="tbg-page-text tbg-page-text--${ball}" data-dim>${words}</div>
    `;
}

export interface PageField {
    id: string;
    name: string;
    label: string;
    type: "text" | "email" | "password";
    autocomplete: string;
    maxLength?: number;
    /** Already escaped for HTML. */
    value?: string;
    line?: "left" | "right";
}

/** A label and a field, with Show at the end for passwords. */
export function pageField(field: PageField): string {
    const { id, name, label, type, autocomplete, maxLength, value, line } = field;
    const toggle = `
        <button
            type="button"
            class="tbg-page-quiet"
            data-toggle-password="${id}"
            aria-label="Show ${label.toLowerCase()}"
        >Show</button>
    `;
    return `
        <div class="tbg-page-field" ${line ? `data-line="${line}"` : ""}>
            <label for="${id}">${label}</label>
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
    `;
}
