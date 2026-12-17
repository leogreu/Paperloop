import { beforeEach, describe, expect, test } from "vitest";
import { markdownToHTML, updateMargins } from "@/utils/markdown";
import { ContentEditable } from "@/components/custom/content-editable";
import { placeholder, placeholders, renderDocument, resetFormatting } from "./helpers";

const editable = (attributes: Record<string, string>) => {
    const element = document.createElement("content-editable");
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
    return element;
};

const entries = (element: ContentEditable) => [...element.select!.options].map(option => option.value);

beforeEach(resetFormatting);

describe("parsing", () => {
    test("a list after a colon becomes the choices of a placeholder", () => {
        const field = placeholder(renderDocument(`Dear [Salutation:Ms.|Mr.] [Name],`), "Salutation");

        expect(field?.getAttribute("choices")).toBe("Ms.|Mr.");
        expect(field?.hasAttribute("value")).toBe(true);
        expect(field?.getAttribute("value")).toBe("");
    });

    test("choices may contain spaces", () => {
        expect(placeholder(renderDocument(`[Term:14 days|30 days]`), "Term")?.getAttribute("choices")).toBe("14 days|30 days");
    });

    test("combine with a fallback, a format, and classes", () => {
        const field = placeholder(renderDocument(`[Price??=1200:1200|2400:currency("EUR", "de")]{.font-bold}`), "Price");

        expect(field?.getAttribute("default")).toBe("1200");
        expect(field?.getAttribute("value")).toBe("1200");
        expect(field?.getAttribute("choices")).toBe("1200|2400");
        expect(field?.getAttribute("format")).toBe(`currency("EUR", "de")`);
        expect(field?.classList.contains("font-bold")).toBe(true);
    });

    test("a format alone is no list of choices", () => {
        const root = renderDocument(`[Net:currency] [Date:date("long")]`);

        expect(placeholder(root, "Net")?.hasAttribute("choices")).toBe(false);
        expect(placeholder(root, "Net")?.getAttribute("format")).toBe("currency");
        expect(placeholder(root, "Date")?.getAttribute("format")).toBe(`date("long")`);
    });

    test("a fallback keeps its pipes and colons, unless a colon is followed by a pipe", () => {
        expect(placeholder(renderDocument(`[Note??a|b]`), "Note")?.getAttribute("fallback")).toBe("a|b");
        expect(placeholder(renderDocument(`[Note??Mon|Tue: 9 am]`), "Note")?.getAttribute("fallback")).toBe("Mon|Tue: 9 am");
    });

    test("are shared by every occurrence, defined at the first one", () => {
        const fields = placeholders(renderDocument(`[Plan:Basic|Pro] and again [Plan]`, { Plan: "Pro" }), "Plan");

        expect(fields.map(field => field.getAttribute("choices"))).toEqual(["Basic|Pro", "Basic|Pro"]);
        expect(fields.map(field => field.getAttribute("value"))).toEqual(["Pro", "Pro"]);
    });

    test("leave a calculation alone, whose text may hold pipes and colons", () => {
        const field = placeholder(renderDocument(`[Label=1 ? "a: b|c" : "d"]`), "Label");

        expect(field?.hasAttribute("choices")).toBe(false);
        expect(field?.getAttribute("value")).toBe("a: b|c");
    });

    test("do not split a table cell", () => {
        const root = renderDocument(`| Plan | Note |\n|---|---|\n| [Plan:Basic|Pro] | [Note??a|b] |`);

        expect(root.querySelectorAll("tbody td")).toHaveLength(2);
        expect(placeholder(root, "Plan")?.getAttribute("choices")).toBe("Basic|Pro");
        expect(placeholder(root, "Note")?.getAttribute("fallback")).toBe("a|b");
    });

    test("are not read within code, which merely shows the syntax", () => {
        expect(markdownToHTML("`[Plan:Basic|Pro]`", {})).toContain("<code>[Plan:Basic|Pro]</code>");
    });
});

describe("dropdown", () => {
    test("replaces the text field, with an empty entry first", () => {
        const element = editable({ placeholder: "Plan", choices: "Basic|Pro" });

        expect(element.shadowRoot?.querySelector("[contenteditable]")).toBeNull();
        expect(entries(element)).toEqual(["", "Basic", "Pro"]);
        expect(element.select?.value).toBe("");
        expect(element.select?.options[0].textContent).toBe("Plan");
        expect(element.select?.getAttribute("aria-label")).toBe("Plan");
    });

    test("selects the current value", () => {
        expect(editable({ placeholder: "Plan", choices: "Basic|Pro", value: "Pro" }).select?.value).toBe("Pro");
    });

    test("shows a value that is not among the choices instead of dropping it", () => {
        const element = editable({ placeholder: "Plan", choices: "Basic|Pro", value: "Enterprise" });

        expect(entries(element)).toEqual(["", "Basic", "Pro", "Enterprise"]);
        expect(element.select?.value).toBe("Enterprise");
    });

    test("names its empty entry after the fallback", () => {
        // Like a format, a fallback is read when rendering, so it comes first, as in a parsed document
        expect(editable({ fallback: "Basic", placeholder: "Plan", choices: "Basic|Pro" }).select?.options[0].textContent).toBe("Basic");
    });

    test("formats its entries, while the values stay raw", () => {
        const element = editable({ format: 'currency("EUR", "de")', placeholder: "Price", choices: "1200|2400", value: "2400" });

        expect(entries(element)).toEqual(["", "1200", "2400"]);
        expect(element.select?.selectedOptions[0].textContent)
            .toBe(new Intl.NumberFormat("de", { style: "currency", currency: "EUR" }).format(2400));
    });

    test("takes over the chosen entry as its value", () => {
        const element = editable({ placeholder: "Plan", choices: "Basic|Pro" });
        element.select!.value = "Pro";
        element.select!.dispatchEvent(new Event("input", { bubbles: true, composed: true }));

        expect(element.value).toBe("Pro");
    });

    test("stays a text field without choices", () => {
        const element = editable({ placeholder: "Name", value: "Ada" });

        expect(element.select).toBeNull();
        expect(element.content.textContent).toBe("Ada");
    });
});

describe("text comparisons", () => {
    const markdown = `[Delivery:Standard|Express] takes [Days=Delivery == "Express" ? "one day" : "three days"]`;

    test("follow the chosen entry", () => {
        expect(placeholder(renderDocument(markdown, { Delivery: "Express" }), "Days")?.getAttribute("value")).toBe("one day");
        expect(placeholder(renderDocument(markdown, { Delivery: "Standard" }), "Days")?.getAttribute("value")).toBe("three days");
    });

    test("cannot be resolved while nothing is chosen", () => {
        expect(placeholder(renderDocument(markdown), "Days")?.hasAttribute("value")).toBe(false);
    });

    test("resolve with a preselected entry", () => {
        const root = renderDocument(`[Delivery??=Express:Standard|Express] [Days=Delivery != "Express" ? 3 : 1]`);

        expect(placeholder(root, "Days")?.getAttribute("value")).toBe("1");
    });

    test("treat a number and its text as equal", () => {
        const root = renderDocument(`[Months:12|24] [Long=Months == "24" ? "yes" : "no"]`, { Months: "24" });

        expect(placeholder(root, "Long")?.getAttribute("value")).toBe("yes");
    });

    test("leave comparisons of numbers as they are", () => {
        const root = renderDocument(`[A=0.1+0.2 == 0.3 ? "equal" : "unequal"] [B=Net != 1200 ? "other" : "same"]`, { Net: "1200" });

        expect(placeholder(root, "A")?.getAttribute("value")).toBe("equal");
        expect(placeholder(root, "B")?.getAttribute("value")).toBe("same");
    });
});

describe("margins", () => {
    test("show the chosen entry, without the choices", () => {
        updateMargins(`---\nmargins:\n  top-left: "Plan: [Plan:Basic|Pro]"\n---\n`, { Plan: "Pro" });

        expect(document.documentElement.getAttribute("top-left")).toBe("Plan: Pro");
    });
});
