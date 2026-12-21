import type rehypeKatex from "rehype-katex";

type RehypeKatex = typeof rehypeKatex;

/**
 * KaTeX writes "\gdef" definitions into the macros object it gets, so a shared
 * object would carry them over into every later message. Each transformation
 * gets its own, which the formulas of that message share.
 */
export function withFreshMacros(katex: RehypeKatex) {
	return function rehypeKatexWithFreshMacros(): ReturnType<RehypeKatex> {
		return (tree, file) => {
			katex({ macros: { "\\frac": "\\dfrac" } })(tree, file);
		};
	};
}
