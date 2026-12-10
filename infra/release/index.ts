/**
 * Release script: staging -> main, with backup and maintenance mode.
 *
 * Run:   npm run release
 *        (= op run --env-file .op.env.release -- node index.ts, in infra/release)
 *
 * Preview: npm run release:dry-run (reads everything, changes nothing)
 *
 * Progress is saved in .release-state.json. If the script stops, run it
 * again: finished steps are skipped. Delete the file to start a new release.
 */
import { STATE_FILE, saveState, state } from "./state.ts";
import { steps } from "./steps.ts";
import { closePrompt, out } from "./utils/cli.ts";
import { isDryRun } from "./utils/dry-run.ts";

if (isDryRun) {
	out("DRY RUN: nothing will be changed.");
}

for (const [i, step] of steps.entries()) {
	const label = `[${i + 1}/${steps.length}] ${step.title}`;
	if (state.done.includes(step.id)) {
		out(`✔ ${label} (done)`);
		continue;
	}
	out(`\n▶ ${label}`);
	await step.run();
	state.done.push(step.id);
	saveState();
}

out(
	isDryRun
		? `\nDry run done. Nothing was changed.`
		: `\n🎉 ${state.version} released. Delete ${STATE_FILE} before the next release.`,
);
closePrompt();
