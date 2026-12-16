import type { Element, ElementContent, Root, RootContent } from "hast";

function isMathInlineElement(node: RootContent): node is Element {
	if (node.type !== "element") {
		return false;
	}
	const className = node.properties.className;
	return Array.isArray(className) && className.includes("math-inline");
}

function isLineStart(previous: ElementContent | RootContent | undefined) {
	return (
		previous === undefined ||
		(previous.type === "element" && previous.tagName === "br") ||
		(previous.type === "text" && /\n[ \t]*$/.test(previous.value))
	);
}

function isLineEnd(next: ElementContent | RootContent | undefined) {
	return (
		next === undefined ||
		(next.type === "element" && next.tagName === "br") ||
		(next.type === "text" && /^[ \t]*\n/.test(next.value))
	);
}

// Formatting around math, like "**$$x$$**", doesn't start a new line
const INLINE_TAGS = new Set([
	"a",
	"b",
	"del",
	"em",
	"i",
	"mark",
	"s",
	"span",
	"strong",
	"sub",
	"sup",
	"u",
]);

interface Context {
	inTableCell: boolean;
	atLineStart: boolean;
	atLineEnd: boolean;
}

function forceDisplay(node: Root | RootContent, context: Context): void {
	if (!("children" in node)) {
		return;
	}
	const isElement = node.type === "element";
	const inTableCell =
		context.inTableCell ||
		(isElement && (node.tagName === "td" || node.tagName === "th"));
	const isInline = isElement && INLINE_TAGS.has(node.tagName);
	const children: (ElementContent | RootContent)[] = node.children;
	children.forEach((child, index) => {
		const atLineStart =
			isInline && index === 0
				? context.atLineStart
				: isLineStart(children[index - 1]);
		const atLineEnd =
			isInline && index === children.length - 1
				? context.atLineEnd
				: isLineEnd(children[index + 1]);
		if (
			!inTableCell &&
			isMathInlineElement(child) &&
			atLineStart &&
			atLineEnd
		) {
			child.properties.className = (child.properties.className as string[]).map(
				(name) => (name === "math-inline" ? "math-display" : name),
			);
		}
		forceDisplay(child, { inTableCell, atLineStart, atLineEnd });
	});
}

/**
 * Puts math that stands alone on its line into a separate block, math within
 * text or table cells stays inline
 */
export function rehypeForceDisplayMath() {
	return (tree: Root): void => {
		forceDisplay(tree, {
			inTableCell: false,
			atLineStart: true,
			atLineEnd: true,
		});
	};
}
