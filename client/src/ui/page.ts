/*
  Layouts for the pages that sit around the ball. Each one leaves an empty square where
  the ball goes, so words can't run into it. scene/background.ts measures that square,
  moves the ball there and draws the thin lines.

  data-dim marks words that the wall should be darker behind.
  data-line marks something with a line to the ball, and says which side of the ball it is on:
  left, right, short for a list row whose line stops at its near end, or level for a row
  on the right with a line of its own, marked data-level, that the ball's line leads into.
  data-on or data-lit lights that line up. Fields light up by themselves.
  data-team makes it orange (the server's red team) or blue.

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
    /** Below, on each side. */
    lowLeft?: string;
    lowRight?: string;
}

/** The ball in the middle, with words above, below and on each side. */
export function frame(parts: PageParts): string {
    const { leave = "", corner = "", top = "", left = "", right = "", low = "" } = parts;
    const { lowLeft = "", lowRight = "" } = parts;
    return `
        <div class="tbg-page-leave">${leave}</div>
        <div class="tbg-page-corner">${corner}</div>
        <div class="tbg-page-top" data-dim>${top}</div>
        <div class="tbg-page-left" data-dim>${left}</div>
        <div class="tbg-page-ball" data-ball aria-hidden="true"></div>
        <div class="tbg-page-right" data-dim>${right}</div>
        ${lowLeft && `<div class="tbg-page-low-left" data-dim>${lowLeft}</div>`}
        <div class="tbg-page-low" data-dim>${low}</div>
        ${lowRight && `<div class="tbg-page-low-right" data-dim>${lowRight}</div>`}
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
    /** A secret is hidden like a password, but browsers don't take it for the player's own login. */
    type: "text" | "email" | "password" | "secret";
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
                type="${type === "secret" ? "text" : type}"
                ${type === "secret" ? `class="tbg-page-secret" autocapitalize="off" spellcheck="false"` : ""}
                autocomplete="${autocomplete}"
                ${maxLength ? `maxlength="${maxLength}"` : ""}
                ${value ? `value="${value}"` : ""}
                required
            />
            ${type === "password" || type === "secret" ? toggle : ""}
        </div>
    `;
}
