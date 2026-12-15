const LATEX_COMMAND_PATTERN = /\\[a-zA-Z]+/;
// Rules out things like Windows paths, which also contain "\word"
const MATH_SYMBOL_PATTERN = /[=^{}]/;

const MATH_DELIMITER_PATTERN = new RegExp(
	[
		// Left untouched: code fences and inline code
		// Indent and ">" allow for fences nested in lists and block quotes
		String.raw`^[ \t>]*(?<fenceMarker>(?<fenceChar>[\`~])\k<fenceChar>{2,})[\s\S]*?(?:^[ \t>]*\k<fenceMarker>\k<fenceChar>*[ \t]*$|(?![\s\S]))`,
		String.raw`(?<ticks>\`+)[\s\S]*?\k<ticks>`,
		String.raw`\$\$(?<dollarMath>[\s\S]*?)\$\$`,
		String.raw`\\\[(?<bracketMath>[\s\S]+?)\\\]`,
		String.raw`\\\((?<parenMath>[\s\S]+?)\\\)`,
		// "[ ... ]" alone on its line(s), as left over when the backslash of
		// "\[ ... \]" got lost; only treated as math if it also looks like math
		// "\S" at both ends of the math keeps the whitespace around it unambiguous,
		// otherwise long whitespace runs without a closing "]" backtrack for ages
		String.raw`^(?<indent>[ \t]*)\[(?:[ \t]+(?:\n[ \t]*)?|\n[ \t]*)(?<bareMath>\S(?:(?:(?!\n[ \t]*\n)[\s\S])*?\S)?)(?:[ \t]+(?:\n[ \t]*)?|\n[ \t]*)\][ \t]*$`,
	].join("|"),
	"gm",
);

// Unescaped "%": "\%" stays, "\\%" (line break, then comment) goes
const TEX_COMMENT_PATTERN = /(?<!\\)((?:\\\\)*)%.*/g;

function toDollarMath(math: string): string {
	return `$$${math
		.replace(TEX_COMMENT_PATTERN, "$1")
		.trim()
		.replace(/\s*\n\s*/g, " ")}$$`;
}

/**
 * LLMs don't always use $$ for math, but also \[ \], \( \) or bare [ ].
 * Rewrites those to single-line $$...$$ so remark-math picks them up.
 *
 * Multi-line $$ math is put on one line too: remark-math only closes a block
 * opened by a line starting with $$ at a later line starting with $$, so
 * "$$\begin{aligned} ... \end{aligned}$$" would swallow the rest of the message.
 * TeX comments are dropped first, as on one line they would swallow the rest
 * of the formula.
 */
export function normalizeMathDelimiters(markdown: string): string {
	return markdown.replace(MATH_DELIMITER_PATTERN, (match, ...args) => {
		const groups = args.at(-1) as Record<string, string | undefined>;
		const math =
			groups.bracketMath ??
			groups.parenMath ??
			(groups.dollarMath?.includes("\n") ? groups.dollarMath : undefined);
		if (math !== undefined) {
			return toDollarMath(math);
		}
		if (
			groups.bareMath !== undefined &&
			LATEX_COMMAND_PATTERN.test(groups.bareMath) &&
			MATH_SYMBOL_PATTERN.test(groups.bareMath)
		) {
			return `${groups.indent ?? ""}${toDollarMath(groups.bareMath)}`;
		}
		return match;
	});
}
