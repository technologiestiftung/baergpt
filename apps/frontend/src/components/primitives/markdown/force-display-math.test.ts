import { describe, expect, it } from "vitest";
import rehypeStringify from "rehype-stringify";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { rehypeForceDisplayMath } from "./force-display-math.ts";

function render(markdown: string): string {
	return unified()
		.use(remarkParse)
		.use(remarkGfm)
		.use(remarkMath, { singleDollarTextMath: false })
		.use(remarkRehype)
		.use(rehypeForceDisplayMath)
		.use(rehypeStringify)
		.processSync(markdown)
		.toString();
}

function countDisplay(html: string): number {
	return html.match(/math-display/g)?.length ?? 0;
}

describe("rehypeForceDisplayMath", () => {
	it("displays math that is alone in its paragraph", () => {
		expect(countDisplay(render("$$x = 1$$"))).toBe(1);
	});

	it("displays math alone on its line within a paragraph", () => {
		expect(countDisplay(render("Formel:\n$$x = 1$$\nDabei"))).toBe(1);
	});

	it("keeps math within text inline", () => {
		const html = render("- $$k_s$$: Koeffizient, $$0 \\le k_s \\le 1$$");
		expect(countDisplay(html)).toBe(0);
		expect(html.match(/math-inline/g)).toHaveLength(2);
	});

	it("keeps math alone in a table cell inline", () => {
		const html = render(
			"| Variable | Bedeutung |\n|---|---|\n| $$k_s$$ | Koeffizient |",
		);
		expect(countDisplay(html)).toBe(0);
	});

	it("keeps math nested in a table cell inline", () => {
		const html = render(
			"| a | b |\n|---|---|\n| **$$k_s$$** | [$$n$$](https://example.com) |",
		);
		expect(countDisplay(html)).toBe(0);
	});

	it("keeps formatted math inline when text follows it", () => {
		expect(countDisplay(render("- **$$k_s$$**: Koeffizient"))).toBe(0);
		expect(countDisplay(render("[$$k_s$$](https://example.com) Link"))).toBe(0);
	});

	it("displays formatted math that fills its line", () => {
		expect(countDisplay(render("**$$E = mc^2$$**"))).toBe(1);
		expect(countDisplay(render("Formel:\n*$$x = 1$$*\nDabei"))).toBe(1);
	});
});
