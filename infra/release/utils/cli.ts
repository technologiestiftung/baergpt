import { createInterface } from "node:readline/promises";
import { isDryRun } from "./dry-run.ts";

const prompt = createInterface({
	input: process.stdin,
	output: process.stdout,
});

export function out(message: string) {
	process.stdout.write(`${message}\n`);
}

export function log(message: string) {
	out(`  ${message}`);
}

export function fail(message: string): never {
	console.error(`\n✖ ${message}`);
	process.exit(1);
}

/** Answers yes in dry-run mode: the writes after it are skipped anyway. */
export async function confirm(question: string): Promise<boolean> {
	if (isDryRun) {
		out(`? ${question} [dry-run: yes]`);
		return true;
	}
	const answer = await prompt.question(`? ${question} [y/N] `);
	return answer.trim().toLowerCase() === "y";
}

export async function confirmOrExit(question: string) {
	if (!(await confirm(question))) {
		fail("Stopped. Run again to continue from this step.");
	}
}

export function closePrompt() {
	prompt.close();
}
