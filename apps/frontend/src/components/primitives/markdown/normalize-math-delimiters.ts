const LATEX_COMMAND_PATTERN = /\\[a-zA-Z]+/;
// Rules out things like Windows paths, which also contain "\word"
const MATH_SYMBOL_PATTERN = /[=^{}]/;

const MATH_DELIMITER_PATTERN = new RegExp(
	[
		// Left untouched: code fences and inline code
		String.raw`^ {0,3}(?<fenceMarker>\`{3,}|~{3,})[\s\S]*?(?:^ {0,3}\k<fenceMarker>|(?![\s\S]))`,
		String.raw`(?<ticks>\`+)[\s\S]*?\k<ticks>`,
		String.raw`\$\$(?<dollarMath>[\s\S]*?)\$\$`,
		String.raw`\\\[(?<bracketMath>[\s\S]+?)\\\]`,
		String.raw`\\\((?<parenMath>[\s\S]+?)\\\)`,
		// "[ ... ]" alone on its line(s), as left over when the backslash of
		// "\[ ... \]" got lost; only treated as math if it also looks like math
		String.raw`^(?<indent>[ \t]*)\[(?:[ \t]+|[ \t]*\n)(?<bareMath>(?:(?!\n[ \t]*\n)[\s\S])+?)(?:[ \t]+|\n[ \t]*)\][ \t]*$`,
	].join("|"),
	"gm",
);

function toDollarMath(math: string): string {
	return `$$${math.trim().replace(/\s*\n\s*/g, " ")}$$`;
}

/**
 * LLMs don't always use $$ for math, but also \[ \], \( \) or bare [ ].
 * Rewrites those to single-line $$...$$ so remark-math picks them up.
 *
 * Multi-line $$ math is put on one line too: remark-math only closes a block
 * opened by a line starting with $$ at a later line starting with $$, so
 * "$$\begin{aligned} ... \end{aligned}$$" would swallow the rest of the message.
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
