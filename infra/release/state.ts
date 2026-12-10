import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { fail } from "./utils/cli.ts";
import { isDryRun } from "./utils/dry-run.ts";

/** Next to this script, whatever folder it runs from. */
export const STATE_FILE = fileURLToPath(
	new URL(".release-state.json", import.meta.url),
);

type State = {
	version?: string;
	releasePr?: number;
	backmergePr?: number;
	mergeSha?: string;
	done: string[];
};

export const state: State = existsSync(STATE_FILE)
	? (JSON.parse(readFileSync(STATE_FILE, "utf8")) as State)
	: { done: [] };

export function saveState() {
	if (isDryRun) {
		return;
	}
	writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`);
}

/** Returns a value an earlier step saved, or stops if it is missing. */
export function need<T>(value: T | undefined, name: string): T {
	if (value === undefined) {
		fail(`Missing ${name} in ${STATE_FILE}`);
	}
	return value;
}
