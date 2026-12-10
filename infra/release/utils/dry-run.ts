/** `--dry-run`: read everything, change nothing. */
export const isDryRun = process.argv.includes("--dry-run");

/**
 * Call before a write. In dry-run mode it prints what would happen and
 * returns true, so the caller skips the write.
 */
export function skipInDryRun(action: string): boolean {
	if (isDryRun) {
		process.stdout.write(`  [dry-run] would ${action}\n`);
	}
	return isDryRun;
}
