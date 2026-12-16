import { describe, expect, it } from "vitest";
import rehypeKatex from "rehype-katex";
import rehypeStringify from "rehype-stringify";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { withFreshMacros } from "./rehype-katex-fresh-macros.ts";

const plugin = withFreshMacros(rehypeKatex);

function renderVisibleText(markdown: string): string {
	return unified()
		.use(remarkParse)
		.use(remarkMath)
		.use(remarkRehype)
		.use(plugin)
		.use(rehypeStringify)
		.processSync(markdown)
		.toString()
		.replace(/<annotation[\s\S]*?<\/annotation>/g, "")
		.replace(/<[^>]+>/g, "");
}

describe("withFreshMacros", () => {
	it("keeps \\gdef within one message", () => {
		expect(renderVisibleText("$$\\gdef\\foo{XYZ}$$\n\n$$\\foo$$")).toContain(
			"XYZ",
		);
	});

	it("does not carry \\gdef over into later messages", () => {
		renderVisibleText("$$\\gdef\\foo{XYZ}$$");
		expect(renderVisibleText("$$\\foo$$")).not.toContain("XYZ");
	});

	it("does not let a message redefine \\frac for later messages", () => {
		renderVisibleText("$$\\gdef\\frac#1#2{XYZ}$$");
		expect(renderVisibleText("$$\\frac{a}{b}$$")).not.toContain("XYZ");
	});
});
