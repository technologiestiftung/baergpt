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

	it("leaves code and existing $$ math alone", () => {
		const input =
			"```latex\n\\[ x \\]\n[ \\alpha ]\n```\n`\\(y\\)` $$\\[ z \\]$$";
		expect(normalizeMathDelimiters(input)).toBe(input);
	});
});
