import type { Element, Root, RootContent } from "hast";

function isMathInlineElement(node: RootContent): node is Element {
	if (node.type !== "element") {
		return false;
	}
	const className = node.properties.className;
	return Array.isArray(className) && className.includes("math-inline");
}

function forceDisplay(node: Root | RootContent): void {
	if (!("children" in node)) {
		return;
	}
	for (const child of node.children) {
		if (isMathInlineElement(child)) {
			child.properties.className = (child.properties.className as string[]).map(
				(name) => (name === "math-inline" ? "math-display" : name),
			);
		}
		forceDisplay(child);
	}
}

/**
 * Forces all math into a seperate line
 */
export function rehypeForceDisplayMath() {
	return (tree: Root): void => {
		forceDisplay(tree);
	};
}
