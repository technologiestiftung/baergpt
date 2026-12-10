import { confirmOrExit, log, out } from "../utils/cli.ts";
import { run } from "../utils/shell.ts";

/** Lists infra/ changes in this release and waits until they are applied. */
export async function checkInfraChanges() {
	run("git", ["fetch", "-q", "origin", "main", "staging"]);
	const changed = run("git", [
		"diff",
		"--name-only",
		"origin/main",
		"origin/staging",
		"--",
		":(top)infra", // repo root, not the current folder
	]);
	if (!changed) {
		log("No changes in infra/.");
		return;
	}
	out(
		changed
			.split("\n")
			.map((file) => `    ${file}`)
			.join("\n"),
	);
	await confirmOrExit(
		"infra/ changed. Apply what is needed now (terraform, ansible, ...). Done?",
	);
}
