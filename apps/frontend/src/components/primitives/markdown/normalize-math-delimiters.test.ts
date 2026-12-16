import { describe, expect, it } from "vitest";
import { normalizeMathDelimiters } from "./normalize-math-delimiters.ts";

describe("normalizeMathDelimiters", () => {
	it("converts bare brackets containing LaTeX", () => {
		const input = String.raw`[ B(\lambda, T) = \frac{2hc^2}{\lambda^5} \cdot \frac{1}{e^{\frac{hc}{\lambda kT}} - 1} ]`;
		expect(normalizeMathDelimiters(input)).toBe(
			String.raw`$$B(\lambda, T) = \frac{2hc^2}{\lambda^5} \cdot \frac{1}{e^{\frac{hc}{\lambda kT}} - 1}$$`,
		);
	});

	it("converts multi-line bare brackets", () => {
		const input = "Formel:\n\n[\n  E = \\frac{1}{2} m v^2\n]\n\nText";
		expect(normalizeMathDelimiters(input)).toBe(
			"Formel:\n\n$$E = \\frac{1}{2} m v^2$$\n\nText",
		);
	});

	it("keeps the indentation of bare brackets in lists", () => {
		const input = "- Punkt\n  [ x = \\sqrt{2} ]";
		expect(normalizeMathDelimiters(input)).toBe("- Punkt\n  $$x = \\sqrt{2}$$");
	});

	it("allows brackets inside bare bracket math", () => {
		expect(normalizeMathDelimiters("[ \\sqrt[3]{x} = y ]")).toBe(
			"$$\\sqrt[3]{x} = y$$",
		);
	});

	it("converts \\[ \\] and \\( \\)", () => {
		expect(normalizeMathDelimiters("a \\[ x^2 \\] b \\(y\\) c")).toBe(
			"a $$x^2$$ b $$y$$ c",
		);
	});

	it("converts $ math", () => {
		expect(
			normalizeMathDelimiters(
				"- $k_s$: Koeffizient, $0 \\le k_s \\le 1$, Vektor $L$",
			),
		).toBe("- $$k_s$$: Koeffizient, $$0 \\le k_s \\le 1$$, Vektor $$L$$");
	});

	it("leaves prices and shell variables alone", () => {
		const input =
			"Kostet $5 und $10, oder $5-$10, also 5$ bis 10$. Pfad: $HOME/$USER, \\$x\\$";
		expect(normalizeMathDelimiters(input)).toBe(input);
	});

	it("puts multi-line $$ math on one line", () => {
		const input =
			"$$\\begin{aligned}\na &= b \\\\\nc &= d\n\\end{aligned}$$\n\nMore text here.";
		expect(normalizeMathDelimiters(input)).toBe(
			"$$\\begin{aligned} a &= b \\\\ c &= d \\end{aligned}$$\n\nMore text here.",
		);
	});

	it("puts $$ math with fences on their own lines on one line", () => {
		expect(normalizeMathDelimiters("$$\nx = 1\n$$\n\nText")).toBe(
			"$$x = 1$$\n\nText",
		);
	});

	it("leaves brackets without LaTeX alone", () => {
		const input = "[ Hinweis ]\n- [ ] Aufgabe\n[Link](https://example.com)";
		expect(normalizeMathDelimiters(input)).toBe(input);
	});

	it("leaves bracketed Windows paths alone", () => {
		const input = "[ C:\\Users\\anna\\my_file.txt ]";
		expect(normalizeMathDelimiters(input)).toBe(input);
	});

	it("converts bare brackets with trailing spaces before the closing line", () => {
		expect(normalizeMathDelimiters("[  \n  x = \\sqrt{2}  \n  ]")).toBe(
			"$$x = \\sqrt{2}$$",
		);
	});

	it("rejects a bare bracket without closing bracket promptly", () => {
		const start = performance.now();
		const input = `[${" ".repeat(20_000)}\\alpha = 1`;
		expect(normalizeMathDelimiters(input)).toBe(input);
		expect(performance.now() - start).toBeLessThan(500);
	});

	it("drops TeX comments before joining lines", () => {
		const input = "$$\na = b % Kommentar\n+ c \\% d \\\\% Zeile\n+ e\n$$";
		expect(normalizeMathDelimiters(input)).toBe("$$a = b + c \\% d \\\\ + e$$");
	});

	it("ignores fence-like lines with text after the marker", () => {
		const input = "```\n```python\n\\[ x \\]\n```";
		expect(normalizeMathDelimiters(input)).toBe(input);
	});

	it("closes fences with longer marker runs", () => {
		expect(normalizeMathDelimiters("```\n\\[ x \\]\n````\n\\[ y \\]")).toBe(
			"```\n\\[ x \\]\n````\n$$y$$",
		);
	});

	it("leaves fences nested in lists and block quotes alone", () => {
		const input =
			"1. Schritt\n\n    ~~~\n    \\[ x \\]\n    ~~~\n\n> ```\n> \\(y\\)\n> ```";
		expect(normalizeMathDelimiters(input)).toBe(input);
	});

	it("ends unclosed fences with their block quote or list item", () => {
		expect(normalizeMathDelimiters("> ```\n> \\(y\\)\nDanach \\(z\\)")).toBe(
			"> ```\n> \\(y\\)\nDanach $$z$$",
		);
		expect(
			normalizeMathDelimiters("- Punkt\n\n  ```\n  \\(y\\)\n\nDanach \\(z\\)"),
		).toBe("- Punkt\n\n  ```\n  \\(y\\)\n\nDanach $$z$$");
	});

	it("keeps blank lines inside nested fences protected", () => {
		const input =
			"> ```\n>\n> \\(y\\)\n> ```\n\n- a\n\n  ```\n\n  \\(y\\)\n  ```";
		expect(normalizeMathDelimiters(input)).toBe(input);
	});

	it("leaves unclosed top-level fences alone up to the end", () => {
		const input = "```\n\\(y\\)\n\nText \\(z\\)";
		expect(normalizeMathDelimiters(input)).toBe(input);
	});

	it("leaves code and existing $$ math alone", () => {
		const input =
			"```latex\n\\[ x \\]\n[ \\alpha ]\n```\n`\\(y\\)` $$\\[ z \\]$$";
		expect(normalizeMathDelimiters(input)).toBe(input);
	});
});
