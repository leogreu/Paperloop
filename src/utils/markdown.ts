import markdownit from "markdown-it";
import attrs from "markdown-it-attrs";
import { all, create } from "mathjs/number";
import { parse } from "yaml";

// == and != compare text as text, e.g. Salutation == "Mr.", which mathjs would otherwise try to
// read as numbers and fail; a number and its text still count as equal
const math = create(all);
const { equal, unequal } = math;
const textual = (a: unknown, b: unknown) => typeof a === "string" || typeof b === "string";
math.import({
    equal: (a: never, b: never) => textual(a, b) ? String(a) === String(b) : equal(a, b),
    unequal: (a: never, b: never) => textual(a, b) ? String(a) !== String(b) : unequal(a, b)
}, { override: true });
const { evaluate, format } = math;

const md = markdownit({
    html: true,
    breaks: true
}).use(attrs);

const frontmatter = /^---\s*\n([\s\S]*?)\n---/;

// Mirrors the placeholder syntax: = always follows the expression, ??= only sets the initial state.
// Optionally consumes the line break after a standalone marker so it attaches to the following paragraph or heading
const optionals = /\[\?([^\s=?\]]+)(?:(\?\?)?=([^\]\r\n]+?))?\][ \t]*(?:\r?\n(#{1,6}[ \t]+)|\r?\n(?=[ \t]*\S))?/g;

// Shared trailing part with an optional display-only format suffix, closing bracket, and attribute
// block; only known function names count as formats, so colons can occur in expressions and fallbacks
const formats = "currency|number|date";
const suffix = String.raw`(?::((?:${formats})\([^\]\r\n]*\)|${formats}))?\](?!\()(?:\{([^}]*)\})?`;
// The name may be omitted when the result is only rendered and not referenced elsewhere
const computed = new RegExp(String.raw`\[([^\s=?\]]*)=([^\]\r\n]+?)${suffix}`, "g");
// A list of choices ([Name:First|Second]) turns the field into a dropdown; it takes at least one |,
// which sets it apart from a format, and may be followed by one
const choices = String.raw`(?::([^\]|:\r\n]*(?:\|[^\]|:\r\n]*)+))?`;
// An empty fallback ([Name??]) marks an optional field, which prints nothing while it is empty
const placeholders = new RegExp(String.raw`\[([^\s:?\]]+)(?:\?\?(=?)([^\]\r\n]*?))?${choices}${suffix}`, "g");

// A line carrying [#Counter=From..To] is repeated once per counter value, with the lower bound
// defaulting to 1 ([#Counter=To]); {Counter} or {Counter-1} insert the value anywhere in the line
const repetitions = /\[#([^\s=?\]{}]+)=(?:([^\]\r\n]+?)\.\.)?([^\]\r\n]+?)\][ \t]*/;
// Caps the rows a mistyped bound can produce, e.g. 1000 instead of 10
const repetitionLimit = 100;
// A trailing _* stands for every Name_<number> of the document, e.g. sum(Total_*)
const wildcards = /(?<![\p{L}\p{N}_])([\p{L}\p{N}_]+)_\*/gu;

export const encodeHTML = (value: string) => md.utils.escapeHtml(value);

// Additionally encodes line breaks, which would otherwise break inline HTML during markdown parsing,
// and pipes, which would split a table cell
export const encodeAttribute = (value: string) => encodeHTML(value).replace(/\r\n?|\n/g, "&#10;").replace(/\|/g, "&#124;");

// Turns a trailing {.foo .bar} attribute block into a class list (e.g. "foo bar")
const parseClasses = (attributes?: string) => (attributes ?? String())
    .split(/\s+/)
    .map(token => token.replace(/^\./, String()))
    .filter(Boolean)
    .join(" ");

// Serializes attributes, skipping undefined ones
const renderAttributes = (properties: Record<string, string | undefined>) => Object.entries(properties)
    .flatMap(([key, value]) => value !== undefined ? `${key}="${encodeAttribute(value)}"` : [])
    .join(" ");

// Emits a <content-editable> element with the given attributes
const renderEditable = (attributes: string | undefined, properties: Record<string, string | undefined>, flags: string) => {
    const classes = ["not-prose", parseClasses(attributes)].filter(Boolean).join(" ");
    return `<content-editable ${renderAttributes({ class: classes, ...properties })} ${flags}></content-editable>`;
};

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The names a repetition bound or block condition references; entering one changes the document structure,
// so the document has to be rendered anew rather than only recalculated
export const repetitionInputs = new Set<string>();

// Expands repeated lines on the plain text, so every copy is ordinary markdown whose placeholders,
// calculations, and optional blocks work as if written by hand
const expandRepetitions = (text: string, values: Record<string, string>) => {
    // Bounds are resolved before any placeholder is rendered, so fallbacks are read off the text
    // directly and count as in updateComputed; calculated names are not available here
    const scope = valueScope(values);
    for (const [, key, assign, fallback] of text.matchAll(placeholders)) {
        if (fallback !== undefined) scope[key] ??= assign && values[key] === undefined ? toNumber(fallback) : 0;
    }

    const resolve = (expression: string) => {
        for (const name of expression.match(/[\p{L}_][\p{L}\p{N}_]*/gu) ?? []) repetitionInputs.add(name);
        try {
            return Math.floor(Number(evaluate(expression, scope)));
        } catch {
            return NaN;
        }
    };

    // A marker within a code span merely shows the syntax, so its line stays as it is
    return text.split("\n").flatMap(line => {
        const match = line.match(repetitions);
        if (!match || (line.slice(0, match.index).match(/`/g)?.length ?? 0) % 2) return line;

        const [, counter, from = "1", to] = match;
        const start = resolve(from);
        const count = Math.min(resolve(to) - start + 1, repetitionLimit);

        // An unresolvable bound (e.g., an empty input) yields no rows at all, just like a count below one
        if (!(count > 0)) return [];

        const template = line.replace(repetitions, String());
        const insertions = new RegExp(String.raw`\{${escapeRegExp(counter)}\s*(?:([+-])\s*(\d+)\s*)?\}`, "g");
        return Array.from({ length: count }, (_, index) => template.replace(insertions, (_, sign, offset) =>
            String(start + index + (sign === "-" ? -1 : 1) * Number(offset ?? 0))
        ));
    }).join("\n");
};

// Lists every matching name in numeric order and comma-separated, as arguments for sum(), max() or
// mean(); without any match, the wildcard stands for 0, as these functions require an argument
const expandWildcards = (expression: string, names: string[]) => expression.replace(wildcards, (_, base) => {
    const pattern = new RegExp(`^${escapeRegExp(base)}_\\d+$`);
    const ordinal = (name: string) => Number(name.slice(base.length + 1));
    const matches = names.filter(name => pattern.test(name)).sort((a, b) => ordinal(a) - ordinal(b));

    return matches.length ? matches.join(", ") : "0";
});

export const markdownToHTML = (value: string, values: Record<string, string>) => {
    formatting = parseFrontmatter(value)?.formatting ?? {};
    repetitionInputs.clear();

    // Must run first, as every later pass relies on the repeated lines being plain markdown; code spans
    // and blocks merely show the syntax, so they are set aside until all passes have run
    const code: string[] = [];
    const expanded = expandRepetitions(value.replace(frontmatter, String()), values)
        .replace(/^```[\s\S]*?^```|`[^`\n]*`/gm, match => `\u0000${code.push(match) - 1}\u0000`);
    const names = [...new Set([...expanded.matchAll(/\[([^\s=?:\]]+)/g)].map(([, name]) => name))];

    // TODO: Evaluate whether to create markdown-it plugin
    const fallbacks: Record<string, [string, string]> = {};
    const expressions: Record<string, [string, string]> = {};
    const calculations: Record<string, string> = {};
    const lists: Record<string, string> = {};
    const replaced = expanded
        // Must run before the placeholder pass, which would otherwise consume [?name] tokens
        .replace(optionals, (_, key, assign, expression, heading) => {
            // An expression applies to every occurrence of its toggle, defined at the first one
            if (expression) expressions[key] = [assign, expression];
            else [assign, expression] = expressions[key] ?? [assign, expression];
            for (const name of expression?.match(/[\p{L}_][\p{L}\p{N}_]*/gu) ?? []) repetitionInputs.add(name);

            const attributes = renderAttributes({
                class: "optional-toggle not-prose",
                "data-optional": key,
                "data-expression": expression,
                checked: values[`?${key}`] === "true" ? "checked" : undefined,
                // A single = always follows the expression, while ??= only sets the initial state
                disabled: expression && !assign ? "disabled" : undefined
            });

            return `${heading ?? String()}<input type="checkbox" ${attributes}> `;
        })
        // Must also run before the placeholder pass, which would otherwise consume spaceless expressions
        .replace(computed, (_, key, expression, format, attributes) => {
            expression = expandWildcards(expression, names);
            if (key) calculations[key] = expression;
            return renderEditable(attributes, { expression, placeholder: key, format }, "readonly");
        })
        .replace(placeholders, (_, key, assign, fallback, choices, format, attributes) => {
            // A calculated name shows its result at every occurrence, and stays read-only there
            const expression = calculations[key];
            if (expression) return renderEditable(attributes, { expression, placeholder: key, format }, "readonly");

            // A fallback applies to every occurrence of its placeholder, defined at the first one
            if (fallback !== undefined) fallbacks[key] = [assign, fallback];
            else [assign, fallback] = fallbacks[key] ?? [assign, fallback];

            // And so do the choices, so that every occurrence offers the same dropdown
            choices = lists[key] ??= choices;

            return renderEditable(attributes, {
                value: values[key] ?? (assign ? fallback : String()),
                placeholder: key,
                [assign ? "default" : "fallback"]: fallback,
                choices,
                format
            }, "underline");
        });

    return md.render(replaced.replace(/\u0000(\d+)\u0000/g, (_, index) => code[Number(index)]));
};

// Defaults for the format suffixes, so a document states its currency and language only once;
// namespaced under `formatting` to not collide with frontmatter of other markdown-based tools
let formatting: { currency?: string, decimals?: number, locale?: string } = {};

const formatCurrency = (value: number, currency = formatting.currency ?? "USD", locale = formatting.locale ?? navigator.language) => new Intl.NumberFormat(locale, {
    style: "currency",
    currency
}).format(value);

const formatNumber = (value: number, decimals = formatting.decimals ?? 2, locale = formatting.locale ?? navigator.language) => new Intl.NumberFormat(locale, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
}).format(value);

const formatDate = (value: string, style: Intl.DateTimeFormatOptions["dateStyle"] = "medium", locale = formatting.locale ?? navigator.language) => {
    // A date-only value is parsed as UTC midnight, so anchor it to local time to avoid an off-by-one
    return new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00` : value).toLocaleDateString(locale, { dateStyle: style });
};

// Parses numeric input incl. a decimal comma (e.g. "1,5"); non-numeric input is returned as-is
const toNumber = (value: string) => {
    const normalized = value.trim().replace(/^(-?\d+),(\d+)$/, "$1.$2");
    const numeric = Number(normalized);
    return normalized && !isNaN(numeric) ? numeric : value;
};

// A value prefixed with ? (e.g. "?2400") is shown and printed like a fallback, but counts as zero
// like one, so an optional price can be adjusted per document without entering any total
const displayOnly = /^\s*\?/;
export const displayValue = (value: string) => value.replace(displayOnly, String());

// mathjs passes functions values rather than names, so optional(Name) is evaluated as optional("Name")
const quoteOptional = (expression: string) => expression.replace(/optional\(\s*([\p{L}\p{N}_]+)\s*\)/gu, `optional("$1")`);

// optional(Name) counts a placeholder only while it is optional: with an entry starting with ?, or while
// empty with its ?? fallback (read like an entry "?fallback"); entered regularly or omitted, it counts as zero
const optionalValue = (root: ParentNode, values: Record<string, string>, omitted = new Set<string>()) => (key: string) => {
    const fallback = root.querySelector(`[placeholder="${key}"][fallback]`)?.getAttribute("fallback") ?? String();
    const value = values[key]?.trim() ? values[key] : `?${fallback}`;
    return displayOnly.test(value) && !omitted.has(key) ? toNumber(displayValue(value)) || 0 : 0;
};

// The base scope shared by calculations: the document values as numbers, plus the now() function,
// which returns the current instant as a full ISO timestamp (the :date suffix renders it for the reader)
const valueScope = (values: Record<string, string>) => {
    const scope: Record<string, unknown> = {
        now: () => new Date().toISOString()
    };

    for (const [key, value] of Object.entries(values)) {
        if (value.trim() && !key.startsWith("?")) scope[key] = displayOnly.test(value) ? 0 : toNumber(value);
    }

    return scope;
};

// Renders a raw expression result, cleaning up the float noise mathjs can produce
const renderResult = (result: unknown) =>
    typeof result === "number" ? format(result, { precision: 14 }) : String(result ?? String());

// Applies a format suffix (e.g. currency("EUR", "de")) to a value, which is bound as first argument
export const applyFormat = (value: unknown, expression: string) => {
    const text = renderResult(value);
    const input = toNumber(text);

    try {
        // Every format leaves a value it cannot read as it is, rather than rendering an error
        const result = evaluate(expression, {
            currency: (code?: string, locale?: string) =>
                typeof input === "number" ? formatCurrency(input, code, locale) : text,
            number: (decimals?: number, locale?: string) =>
                typeof input === "number" ? formatNumber(input, decimals, locale) : text,
            date: (style?: Intl.DateTimeFormatOptions["dateStyle"], locale?: string) =>
                typeof input === "number" || isNaN(Date.parse(text)) ? text : formatDate(text, style, locale)
        });
        return String(typeof result === "function" ? result() : result);
    } catch {
        return text;
    }
};

// Resolves derived optional toggles, whose expressions evaluate to a boolean (e.g. "not other"),
// and lifts every toggle state to the block it governs; must run before updateComputed and
// updateNumbering, which read the resulting classes
export const updateOptional = (root: ParentNode, values: Record<string, string>) => {
    // Resolved before any block is excluded, so optional() reads values regardless of blocks
    const scope: Record<string, unknown> = { optional: optionalValue(root, values) };
    const derived: HTMLInputElement[] = [];

    // A = expression (which renders as disabled) always applies, a ??= one only until set explicitly;
    // all other states are known upfront, so expressions can reference them anywhere in the document
    for (const input of root.querySelectorAll<HTMLInputElement>("input.optional-toggle")) {
        const { optional = String(), expression } = input.dataset;
        if (expression && (input.disabled || values[`?${optional}`] === undefined)) derived.push(input);
        else scope[optional] = input.checked;
    }

    // Resolved in document order, so expressions can reference earlier derived toggles
    for (const input of derived) {
        let state = false;
        try {
            state = Boolean(evaluate(quoteOptional(input.dataset.expression ?? String()), scope));
        } catch {
            // Unresolvable (e.g., toggles defined further down): keep excluded
        }

        input.checked = state;
        scope[input.dataset.optional ?? String()] = state;
    }

    for (const input of root.querySelectorAll<HTMLInputElement>("input.optional-toggle")) {
        const block = input.closest("li, tr") ?? input.closest("p, h1, h2, h3, h4, h5, h6");
        if (!block) continue;

        // A marker in a heading toggles the whole section, up to the next same- or higher-level heading
        const section = [block];
        if (/^H[1-6]$/.test(block.tagName)) {
            let sibling = block.nextElementSibling;
            while (sibling && !(/^H[1-6]$/.test(sibling.tagName) && sibling.tagName <= block.tagName)) {
                section.push(sibling);
                sibling = sibling.nextElementSibling;
            }
        }

        // Blocks start out included after each render, so a block is excluded as soon as any toggle
        // governing it is off — an inner one therefore still applies within a section
        for (const element of section) {
            element.setAttribute("data-optional", input.dataset.optional ?? String());
            if (!input.checked) element.classList.add("excluded");
        }
    }
};

// Evaluates [Name=Expression] elements in document order, so later expressions can reference earlier results
export const updateComputed = (root: ParentNode, values: Record<string, string>) => {
    const scope = valueScope(values);

    // A name whose every occurrence sits in an excluded block does not apply to the document, so it
    // counts as zero, whether entered, defaulted, or calculated; one included occurrence suffices to
    // count (requires updateOptional to have run before)
    const included = new Set<string>();
    const excluded = new Set<string>();
    for (const element of root.querySelectorAll("content-editable[placeholder]")) {
        const key = element.getAttribute("placeholder");
        if (key) (element.closest(".excluded") ? excluded : included).add(key);
    }
    const omitted = new Set([...excluded].filter(key => !included.has(key)));
    for (const key of omitted) scope[key] = 0;

    // Optional toggles are in scope as booleans, while placeholders of the same name take precedence,
    // as they are already in the scope
    for (const input of root.querySelectorAll<HTMLInputElement>("input.optional-toggle")) {
        scope[input.dataset.optional ?? String()] ??= input.checked;
    }

    // Optional placeholders (declared via ??) count as zero while empty; defaults count as entered
    for (const element of root.querySelectorAll("content-editable[fallback], content-editable[default]")) {
        const key = element.getAttribute("placeholder") ?? String();
        const preset = element.getAttribute("default");
        scope[key] ??= preset !== null && values[key] === undefined ? toNumber(preset) : 0;
    }

    scope.optional ??= optionalValue(root, values, omitted);
    for (const element of root.querySelectorAll("content-editable[expression]")) {
        const key = element.getAttribute("placeholder") ?? String();
        let value: string | null = null;
        try {
            // An omitted calculation is still evaluated for display in its faded block, but counts as zero
            const result = evaluate(quoteOptional(element.getAttribute("expression") ?? String()), scope);
            if (!omitted.has(key)) scope[key] = result;
            value = renderResult(result);
        } catch {
            // Unresolvable (e.g., empty inputs): drop the value, so the name is shown instead
        }

        // Store the raw result (the display getter applies any format suffix), and only when
        // changed; an expression resolving to an empty string keeps the attribute and renders nothing
        if (element.getAttribute("value") === value) continue;
        if (value === null) element.removeAttribute("value");
        else element.setAttribute("value", value);
    }
};

// Finds the first non-empty text node, which numbering prefixes are read from and written to
const firstText = (element: Element) => [...element.childNodes].find(
    (node): node is Text => node.nodeType === Node.TEXT_NODE && Boolean(node.textContent?.trim())
);

const numbered = /^(\s*)(\d+(?:\.\d+)*)(\.?)\s/;

// Renumbers headings and table rows with numeric prefixes; excluded blocks are skipped and lose
// their number, so the visible numbering always matches the printed output. Only applies where
// optional blocks are actually involved, leaving purely static numbering untouched
export const updateNumbering = (root: ParentNode) => {
    const counters: Record<number, number> = {};
    if (root.querySelector(":is(h1, h2, h3, h4, h5, h6)[data-optional]")) {
        for (const heading of root.querySelectorAll("h1, h2, h3, h4, h5, h6")) {
            const text = firstText(heading);
            const match = text?.textContent?.match(numbered);
            if (!text || !match) continue;

            const level = Number(heading.tagName[1]);
            for (const key of Object.keys(counters)) if (Number(key) > level) delete counters[Number(key)];

            if (heading.classList.contains("excluded")) {
                text.textContent = text.textContent!.replace(numbered, `${match[1]}#${match[3]} `);
            } else {
                counters[level] = (counters[level] ?? 0) + 1;
                const components = Object.keys(counters).map(Number).sort((a, b) => a - b).map(key => counters[key]);
                text.textContent = text.textContent!.replace(numbered, `${match[1]}${components.join(".")}${match[3]} `);
            }
        }
    }

    for (const body of root.querySelectorAll("tbody")) {
        if (!body.querySelector("[data-optional]")) continue;

        let count = 0;
        for (const row of body.querySelectorAll("tr")) {
            const cell = row.querySelector("td");
            const text = cell && firstText(cell);
            const match = text?.textContent?.match(/^(\s*)(\d+)(\.?)\s*$/);
            if (!text || !match) continue;

            text.textContent = row.classList.contains("excluded")
                ? `${match[1]}#${match[3]}`
                : `${match[1]}${++count}${match[3]}`;
        }
    }
};

// Mirrors the @page margin boxes of the stylesheet, where bottom-center is taken by the page number
const boxes = ["top-left", "top-center", "top-right", "bottom-left", "bottom-right"];

// Header and footer are rendered by the @page margin boxes, which read attributes off <html>; their
// placeholders are resolved here and set on the root element right before printing
export const updateMargins = (value: string, values: Record<string, string>) => {
    const margins = parseFrontmatter(value)?.margins ?? {};
    const scope = valueScope(values);

    for (const key of boxes) {
        const text = margins[key];
        if (text == null) {
            document.documentElement.removeAttribute(key);
            continue;
        }

        // Calculations are resolved first, as the placeholder pass would otherwise consume them
        document.documentElement.setAttribute(key, String(text)
            .replace(computed, (_, _name, expression, format) => {
                try {
                    const result = evaluate(expression, scope);
                    return format ? applyFormat(result, format) : renderResult(result);
                } catch {
                    return String();
                }
            })
            .replace(placeholders, (_, name, _assign, fallback, _choices, format) => {
                const resolved = displayValue(values[name] ?? String()) || fallback || String();
                return format ? applyFormat(resolved, format) : resolved;
            }));
    }
};

const parseFrontmatter = (value: string) => {
    const [_, match] = value.match(frontmatter) ?? [];
    try {
        return match && parse(match);
    } catch {
        // Invalid YAML, e.g. while it is still being typed: treated as no frontmatter at all
    }
};

// Reads document values from JSON, e.g. as prepared by an agent: a flat object whose numbers and
// booleans are taken as their text, so {"Net": 1200, "?extended": true} works as well
export const parseValues = (text: string) => {
    const input: unknown = JSON.parse(text);
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
        throw new TypeError("Values must be a JSON object");
    }

    return Object.fromEntries(Object.entries(input).map(([key, value]) => {
        if (!["string", "number", "boolean"].includes(typeof value)) {
            throw new TypeError(`Value of "${key}" must be a string, number, or boolean`);
        }
        return [key, String(value)];
    }));
};

export const updateRender: {
    setValue?: (value: string) => void,
    setValues?: (values: Record<string, string>) => void
} = {};
