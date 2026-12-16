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

function forceDisplay(node: Root | RootContent): void {
	if (!("children" in node)) {
		return;
	}
	const isTableCell =
		node.type === "element" && (node.tagName === "td" || node.tagName === "th");
	const children: (ElementContent | RootContent)[] = node.children;
	children.forEach((child, index) => {
		if (
			!isTableCell &&
			isMathInlineElement(child) &&
			isLineStart(children[index - 1]) &&
			isLineEnd(children[index + 1])
		) {
			child.properties.className = (child.properties.className as string[]).map(
				(name) => (name === "math-inline" ? "math-display" : name),
			);
		}
		forceDisplay(child);
	});
}

/**
 * Puts math that stands alone on its line into a separate block, math within
 * text or table cells stays inline
 */
export function rehypeForceDisplayMath() {
	return (tree: Root): void => {
		forceDisplay(tree);
	};
}
