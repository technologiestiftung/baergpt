import { spawnSync } from "node:child_process";
import { confirmOrExit, fail, log } from "../utils/cli.ts";
import { isDryRun, skipInDryRun } from "../utils/dry-run.ts";
import { run } from "../utils/shell.ts";
import { POLL_MS, sleep } from "../utils/sleep.ts";

const REPO = "technologiestiftung/baergpt";

function gh(args: string[]): string {
	return run("gh", [...args, "-R", REPO]);
}

function ghJson<T>(args: string[]): T {
	return JSON.parse(gh(args)) as T;
}

/** Latest release vX.Y.Z -> vX.(Y+1).0 */
export function nextVersion(): string {
	const tag = gh(["release", "view", "--json", "tagName", "-q", ".tagName"]);
	const match = /^v(\d+)\.(\d+)\.(\d+)$/.exec(tag);
	if (!match) {
		fail(`Latest release tag "${tag}" is not vX.Y.Z`);
	}
	return `v${match[1]}.${Number(match[2]) + 1}.0`;
}

export function findOrCreatePr({
	base,
	head,
	title,
	body,
}: {
	base: string;
	head: string;
	title: string;
	body: string;
}): number {
	const open = ghJson<{ number: number }[]>([
		"pr",
		"list",
		"--base",
		base,
		"--head",
		head,
		"--state",
		"open",
		"--json",
		"number",
	]);
	if (open.length > 0) {
		log(`Using open PR #${open[0].number}`);
		return open[0].number;
	}
	if (skipInDryRun(`open PR ${head} -> ${base}: "${title}"`)) {
		return 0;
	}
	const url = gh([
		"pr",
		"create",
		"--base",
		base,
		"--head",
		head,
		"--title",
		title,
		"--body",
		body,
	]);
	log(`Created ${url}`);
	return Number(url.split("/").pop());
}

export function waitForChecks(pr: number) {
	if (isDryRun) {
		showPrStatus(pr);
		return;
	}
	log(`Waiting for checks on PR #${pr} ...`);
	const result = spawnSync(
		"gh",
		[
			"pr",
			"checks",
			String(pr),
			"-R",
			REPO,
			"--watch",
			"--fail-fast",
			"--interval",
			"30",
		],
		{ stdio: "inherit" },
	);
	if (result.status !== 0) {
		fail(`Checks failed on PR #${pr}`);
	}
}

/** Dry run: shows the current checks and review state once. */
function showPrStatus(pr: number) {
	if (pr === 0) {
		log("No PR yet.");
		return;
	}
	spawnSync("gh", ["pr", "checks", String(pr), "-R", REPO], {
		stdio: "inherit",
	});
}

export async function waitForApproval(pr: number) {
	if (isDryRun) {
		if (pr !== 0) {
			const { reviewDecision } = ghJson<{ reviewDecision: string }>([
				"pr",
				"view",
				String(pr),
				"--json",
				"reviewDecision",
			]);
			log(`Review: ${reviewDecision || "none"}`);
		}
		return;
	}
	log(`Waiting for approval on PR #${pr} ...`);
	for (;;) {
		const { reviewDecision } = ghJson<{ reviewDecision: string }>([
			"pr",
			"view",
			String(pr),
			"--json",
			"reviewDecision",
		]);
		if (reviewDecision === "APPROVED") {
			log("Approved.");
			return;
		}
		await sleep(POLL_MS);
	}
}

/** Merges with a merge commit and returns its sha. */
export async function mergePr(pr: number): Promise<string> {
	if (skipInDryRun(`merge PR #${pr} with a merge commit`)) {
		return "dry-run";
	}
	if (getMergeCommit(pr)) {
		log(`PR #${pr} is already merged.`);
	} else {
		gh(["pr", "merge", String(pr), "--merge"]);
	}
	// GitHub can need a moment to report the merge commit.
	for (let attempt = 0; attempt < 10; attempt++) {
		const sha = getMergeCommit(pr);
		if (sha) {
			log(`Merged PR #${pr} (${sha.slice(0, 7)})`);
			return sha;
		}
		await sleep(3_000);
	}
	return fail(`PR #${pr} has no merge commit. Check GitHub, then run again.`);
}

function getMergeCommit(pr: number): string | undefined {
	const { mergeCommit } = ghJson<{ mergeCommit: { oid: string } | null }>([
		"pr",
		"view",
		String(pr),
		"--json",
		"mergeCommit",
	]);
	return mergeCommit?.oid;
}

export function createRelease(version: string, sha: string) {
	if (skipInDryRun(`create release ${version} with generated notes`)) {
		return;
	}
	gh([
		"release",
		"create",
		version,
		"--target",
		sha,
		"--title",
		`Release ${version}`,
		"--generate-notes",
	]);
	log(`Released ${version}`);
}

export async function waitForWorkflowRuns(sha: string) {
	if (skipInDryRun("wait for the workflow runs on the merge commit")) {
		return;
	}
	log(`Waiting for workflow runs on ${sha.slice(0, 7)} ...`);
	const noRunsDeadline = Date.now() + 10 * 60_000;
	for (;;) {
		await sleep(30_000);
		const runs = ghJson<{ name: string; status: string; conclusion: string }[]>(
			["run", "list", "--commit", sha, "--json", "name,status,conclusion"],
		);
		if (runs.length === 0) {
			if (Date.now() > noRunsDeadline) {
				await confirmOrExit("No workflow runs after 10 min. Continue anyway?");
				return;
			}
			log("No workflow runs yet ...");
			continue;
		}
		const pending = runs.filter((r) => r.status !== "completed");
		if (pending.length === 0) {
			const failed = runs.filter(
				(r) => !["success", "skipped"].includes(r.conclusion),
			);
			runs.forEach((r) =>
				log(
					`${r.conclusion === "success" ? "✔" : "•"} ${r.name}: ${r.conclusion}`,
				),
			);
			if (failed.length > 0) {
				await confirmOrExit(
					`${failed.length} run(s) did not succeed. Continue anyway?`,
				);
			}
			return;
		}
		log(
			`${pending.length} run(s) pending: ${pending.map((r) => r.name).join(", ")}`,
		);
	}
}
