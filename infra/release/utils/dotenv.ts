/** Parses a .env file: skips empty lines and comments, strips `export` and quotes. */
export function parseDotenv(content: string): Map<string, string> {
	const vars = new Map<string, string>();
	for (const rawLine of content.split(/\r?\n/)) {
		const line = rawLine.trim().replace(/^export\s+/, "");
		if (!line || line.startsWith("#")) {
			continue;
		}
		const separator = line.indexOf("=");
		if (separator === -1) {
			continue;
		}
		const key = line.slice(0, separator).trim();
		const value = line.slice(separator + 1).trim();
		vars.set(key, value.replace(/^(["'])(.*)\1$/, "$2"));
	}
	return vars;
}
