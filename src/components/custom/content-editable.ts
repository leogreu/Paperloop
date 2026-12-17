import { applyFormat, displayValue, encodeHTML } from "@/utils/markdown";

export class ContentEditable extends HTMLElement {
    static observedAttributes = ["value", "placeholder", "choices"];

    value = String();
    placeholder = String();
    choices = String();

    // The formatted representation of a value, without a display-only ? prefix
    format(value: string) {
        const format = this.getAttribute("format");
        const text = displayValue(value);
        return format && text ? applyFormat(text, format) : text;
    }

    // Shown while not editing; the raw value stays in `value`
    get display() {
        return this.format(this.value);
    }

    // The choices of a dropdown ("First|Second"); a value that is not among them, e.g. an imported
    // one, is listed as well, so that it is shown rather than dropped silently
    get list() {
        const list = this.choices.split("|").map(choice => choice.trim()).filter(Boolean);
        return this.value && !list.includes(this.value) ? [...list, this.value] : list;
    }

    // Shown in gray while empty: the formatted fallback if present, the placeholder name otherwise
    get hint() {
        const fallback = this.getAttribute("fallback");
        const format = this.getAttribute("format");
        return fallback ? (format ? applyFormat(fallback, format) : fallback) : this.placeholder;
    }

    get styles() {
        // A dropdown whose empty entry is chosen, the counterpart of an empty text field
        const empty = `select:has(option[value=""]:checked)`;

        return `
            :host {
                display: inline;
            }

            [contenteditable] {
                display: inline;
                outline: none;
                cursor: text;

                /* Keeps line breaks and leading or trailing spaces intact */
                white-space: break-spaces;
            }

            /* Only an empty field forms a box; a filled one wraps along with the surrounding text */
            [contenteditable]:empty {
                display: inline-block;
                min-width: 0.5rem;
                min-height: 0.5rem;
            }

            [contenteditable]:empty:before {
                content: attr(placeholder);
                color: hsl(var(--placeholder));
            }

            :host([underline]) [contenteditable]:not(:empty) {
                text-decoration: underline;
            }

            /* A fallback is printed as it is, so it is underlined like an entered value */
            :host([fallback]) [contenteditable]:empty {
                text-decoration: underline hsl(var(--placeholder));
            }

            /* An empty one prints nothing, so it is only marked as optional, not as an entry */
            :host([fallback=""]) [contenteditable]:empty {
                font-style: italic;
                text-decoration: none;
            }

            :host([readonly]) [contenteditable] {
                cursor: default;
            }

            /* A calculation is not clicked into, so one without a name leaves no gap in the text
               while it cannot be resolved; printing keeps its box */
            @media screen {
                :host([readonly]) [contenteditable]:empty {
                    min-width: 0;
                }
            }

            /* An expression resolving to an empty string is no field to be filled, but simply gone */
            :host([expression][value=""]) {
                display: none;
            }

            span {
                padding: .25rem .5rem;
                background-color: hsl(var(--secondary));
                border-radius: var(--radius);
            }

            /* A dropdown reads like the surrounding text and is as wide as its chosen entry */
            select {
                appearance: none;
                field-sizing: content;
                max-inline-size: 100%;
                margin: 0;
                padding: 0;
                border: none;
                border-radius: 0;
                background: none;
                font: inherit;
                letter-spacing: inherit;
                color: inherit;
                text-decoration: underline;
                cursor: pointer;
            }

            /* The list itself keeps its regular color while the field is still empty */
            option {
                color: CanvasText;
            }

            ${empty} {
                color: hsl(var(--placeholder));
                text-decoration: none;
            }

            :host([fallback]) ${empty} {
                text-decoration: underline;
            }

            :host([fallback=""]) ${empty} {
                font-style: italic;
                text-decoration: none;
            }

            @media print {
                :host([underline]) [contenteditable]:not(:empty),
                :host([fallback]) [contenteditable]:empty {
                    text-decoration: none;
                }

                [contenteditable]:empty {
                    min-width: 7.5rem;
                    background-color: color-mix(in srgb, hsl(var(--placeholder)), white 50%);
                    border-radius: var(--radius);
                    -webkit-print-color-adjust: exact;
                    print-color-adjust: exact;
                }

                /* A zero-width space keeps the line, so the box of a calculation, which is not
                   editable, is as high as that of a field */
                [contenteditable]:empty:before {
                    content: "\\200b";
                }

                /* Fallbacks are printed as normal text instead of a to-be-filled box */
                :host([fallback]) [contenteditable]:empty {
                    min-width: unset;
                    background-color: unset;
                }

                :host([fallback]) [contenteditable]:empty:before {
                    content: attr(placeholder);
                    color: unset;
                }

                /* An empty fallback prints nothing at all, not even the placeholder name */
                :host([fallback=""]) [contenteditable]:empty:before {
                    content: "";
                }

                /* A dropdown prints like a text field: its entry as text, or a box to fill in */
                select, :host([fallback]) ${empty} {
                    text-decoration: none;
                }

                ${empty} {
                    min-width: 7.5rem;
                    color: transparent;
                    background-color: color-mix(in srgb, hsl(var(--placeholder)), white 50%);
                    border-radius: var(--radius);
                    -webkit-print-color-adjust: exact;
                    print-color-adjust: exact;
                }

                :host([fallback]) ${empty} {
                    min-width: unset;
                    color: inherit;
                    background-color: unset;
                }

                :host([fallback=""]) ${empty} {
                    display: none;
                }
            }
        `;
    }

    render() {
        const editable = this.hasAttribute("readonly") ? "false" : "plaintext-only";

        // The empty entry comes first, so the field stays empty until an entry is chosen
        const entry = (choice: string) =>
            `<option value="${encodeHTML(choice)}"${choice === this.value ? " selected" : ""}>${encodeHTML(this.format(choice))}</option>`;
        const field = this.choices
            ? `<select aria-label="${encodeHTML(this.placeholder)}"><option value="">${encodeHTML(this.hint)}</option>${this.list.map(entry).join("")}</select>`
            : `<div placeholder="${encodeHTML(this.hint)}" contenteditable="${editable}">${encodeHTML(this.display)}</div>`;

        // Must not contain whitespace between the elements, which would show as a space in the text
        this.shadowRoot!.innerHTML = `<style>${this.styles}</style>${field}`;
    }

    get content() {
        return this.shadowRoot?.querySelector("div")!;
    }

    // Takes the place of the text field when the placeholder lists choices
    get select() {
        return this.shadowRoot?.querySelector("select");
    }

    constructor() {
        super();
        const shadowRoot = this.attachShadow({ mode: "open" });
        this.addEventListener("input", () => {
            // Unset textContent due to issue with Safari (still containing a <br>)
            this.value = this.select ? this.select.value : this.content.textContent ||= String();
        });

        this.addEventListener("blur", this.highlightTag);

        // Formatted and display-only values are edited raw, like spreadsheet cells
        this.addEventListener("focus", () => {
            if (!this.select && this.content.textContent !== this.value) {
                this.content.textContent = this.value;
                this.moveCaretToEnd();
            }
        });
    }

    // Focuses the field with the caret after its content, e.g. to continue typing after a render
    focusEnd() {
        if (this.select) return this.select.focus();

        this.content.focus();
        this.moveCaretToEnd();
    }

    moveCaretToEnd() {
        const range = document.createRange();
        range.selectNodeContents(this.content);
        range.collapse(false);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
    }

    attributeChangedCallback(name: string, _: string, value: string | null) {
        Reflect.set(this, name, value ?? String());
        this.render();
        this.highlightTag();
    }

    highlightTag() {
        if (this.select) return;

        this.content.innerHTML = encodeHTML(this.display).replace(/(#[^\s]+)/g, "<span>$1</span>");
    }
}

customElements.define("content-editable", ContentEditable);

declare global {
    interface HTMLElementTagNameMap {
        "content-editable": ContentEditable;
    }
}
