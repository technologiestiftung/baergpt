/**
 * Release script: staging -> main, with backup and maintenance mode.
 *
 * Run:   npm run release
 *        (= op run --env-file .op.env.release -- node scripts/release.ts)
 *
 * Progress is saved in .release-state.json. If the script stops, run it
 * again: finished steps are skipped. Delete the file to start a new release.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";

const REPO = "technologiestiftung/baergpt";
const STATE_FILE = ".release-state.json";
const POLL_MS = 60_000;

// ---------------------------------------------------------------- env

function env(name: string, fallback?: string): string {
	const value = process.env[name] ?? fallback;
	if (!value) {
		fail(`Missing env var ${name}. Run via: npm run release`);
	}
	return value;
}

const cfg = {
	backupSshTarget: () => env("BACKUP_SSH_TARGET"), // user@host
	backupSshPort: () => env("BACKUP_SSH_PORT", "22"),
	backupSshKey: () => process.env.BACKUP_SSH_KEY, // optional path
	backupDir: () => env("BACKUP_DIR", "/home/ubuntu/backup"),
	vercelToken: () => env("VERCEL_TOKEN"),
	vercelTeamId: () => env("VERCEL_TEAM_ID"),
	vercelFrontendProject: () =>
		env("VERCEL_FRONTEND_PROJECT", "baergpt-frontend"),
	vercelMaintenanceProject: () =>
		env("VERCEL_MAINTENANCE_PROJECT", "baergpt-maintenance-mode"),
	vercelDomains: () =>
		env("VERCEL_DOMAINS")
			.split(",")
			.map((d) => d.trim())
			.filter(Boolean),
	frontendDirectUrl: () => env("FRONTEND_DIRECT_URL"),
	databaseUrl: () => env("PROD_DATABASE_URL"),
	langfuseHost: () => env("LANGFUSE_BASE_URL", "https://cloud.langfuse.com"),
	langfusePublicKey: () => env("LANGFUSE_PUBLIC_KEY"),
	langfuseSecretKey: () => env("LANGFUSE_SECRET_KEY"),
	langfuseSourceLabel: () => env("LANGFUSE_SOURCE_LABEL", "staging"),
	langfuseTargetLabel: () => env("LANGFUSE_TARGET_LABEL", "production"),
};

// ---------------------------------------------------------------- helpers

type State = {
	version?: string;
	releasePr?: number;
	backmergePr?: number;
	mergeSha?: string;
	done: string[];
};

const state: State = existsSync(STATE_FILE)
	? (JSON.parse(readFileSync(STATE_FILE, "utf8")) as State)
	: { done: [] };

function save() {
	writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`);
}

function fail(message: string): never {
	console.error(`\n✖ ${message}`);
	process.exit(1);
}

function out(message: string) {
	process.stdout.write(`${message}\n`);
}

function need<T>(value: T | undefined, name: string): T {
	if (value === undefined) {
		fail(`Missing ${name} in ${STATE_FILE}`);
	}
	return value;
}

function log(message: string) {
	out(`  ${message}`);
}

const rl = createInterface({ input: process.stdin, output: process.stdout });

async function confirm(question: string): Promise<boolean> {
	const answer = await rl.question(`? ${question} [y/N] `);
	return answer.trim().toLowerCase() === "y";
}

async function confirmOrExit(question: string) {
	if (!(await confirm(question))) {
		fail("Stopped. Run again to continue from this step.");
	}
}

function run(cmd: string, args: string[]): string {
	return execFileSync(cmd, args, { encoding: "utf8" }).trim();
}

function gh(args: string[]): string {
	return run("gh", args);
}

function ghJson<T>(args: string[]): T {
	return JSON.parse(gh(args)) as T;
}

function sleep(ms: number) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------- github

function nextVersion(): string {
	const tag = gh([
		"release",
		"view",
		"-R",
		REPO,
		"--json",
		"tagName",
		"-q",
		".tagName",
	]);
	const match = /^v(\d+)\.(\d+)\.(\d+)$/.exec(tag);
	if (!match) {
		fail(`Latest release tag "${tag}" is not vX.Y.Z`);
	}
	return `v${match[1]}.${Number(match[2]) + 1}.0`;
}

function findOrCreatePr({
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
		"-R",
		REPO,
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
	const url = gh([
		"pr",
		"create",
		"-R",
		REPO,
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

function waitForChecks(pr: number) {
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

async function waitForApproval(pr: number) {
	log(`Waiting for approval on PR #${pr} ...`);
	for (;;) {
		const { reviewDecision } = ghJson<{ reviewDecision: string }>([
			"pr",
			"view",
			String(pr),
			"-R",
			REPO,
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

function mergePr(pr: number): string {
	gh(["pr", "merge", String(pr), "-R", REPO, "--merge"]);
	const { mergeCommit } = ghJson<{ mergeCommit: { oid: string } }>([
		"pr",
		"view",
		String(pr),
		"-R",
		REPO,
		"--json",
		"mergeCommit",
	]);
	log(`Merged PR #${pr} (${mergeCommit.oid.slice(0, 7)})`);
	return mergeCommit.oid;
}

async function waitForWorkflowRuns(sha: string) {
	log(`Waiting for workflow runs on ${sha.slice(0, 7)} ...`);
	await sleep(30_000); // runs need a moment to appear
	for (;;) {
		const runs = ghJson<{ name: string; status: string; conclusion: string }[]>(
			[
				"run",
				"list",
				"-R",
				REPO,
				"--commit",
				sha,
				"--json",
				"name,status,conclusion",
			],
		);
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
		await sleep(POLL_MS);
	}
}

// ---------------------------------------------------------------- backup

function ssh(command: string): string {
	const key = cfg.backupSshKey();
	return run("ssh", [
		...(key ? ["-i", key] : []),
		"-p",
		cfg.backupSshPort(),
		cfg.backupSshTarget(),
		command,
	]);
}

function backupExitFile() {
	return `${cfg.backupDir()}/logs/release-backup.exit`;
}

function startBackup() {
	const dir = cfg.backupDir();
	const exitFile = backupExitFile();
	ssh(
		`mkdir -p ${dir}/logs && rm -f ${exitFile} && ` +
			`nohup bash -c '${dir}/backup_all.sh; echo $? > ${exitFile}' ` +
			`> /dev/null 2>&1 < /dev/null &`,
	);
	log(`Backup started. Logs: ${dir}/logs/backup_*.log`);
}

async function waitForBackup() {
	log("Waiting for backup to finish ...");
	for (;;) {
		const code = ssh(`cat ${backupExitFile()} 2>/dev/null || echo running`);
		if (code === "0") {
			log("Backup finished.");
			return;
		}
		if (code !== "running") {
			fail(
				`Backup failed with exit code ${code}. Check ${cfg.backupDir()}/logs on the server.`,
			);
		}
		await sleep(POLL_MS);
	}
}

// ---------------------------------------------------------------- vercel

async function vercel(method: string, path: string, body?: unknown) {
	const url = new URL(`https://api.vercel.com${path}`);
	url.searchParams.set("teamId", cfg.vercelTeamId());
	const response = await fetch(url, {
		method,
		headers: {
			Authorization: `Bearer ${cfg.vercelToken()}`,
			"Content-Type": "application/json",
		},
		body: body ? JSON.stringify(body) : undefined,
	});
	return response;
}

async function projectHasDomain(
	project: string,
	domain: string,
): Promise<boolean> {
	const response = await vercel(
		"GET",
		`/v9/projects/${project}/domains/${domain}`,
	);
	return response.ok;
}

async function moveDomains(from: string, to: string) {
	for (const domain of cfg.vercelDomains()) {
		if (await projectHasDomain(to, domain)) {
			log(`${domain} already on ${to}`);
			continue;
		}
		const removed = await vercel(
			"DELETE",
			`/v9/projects/${from}/domains/${domain}`,
		);
		if (!removed.ok) {
			fail(`Could not remove ${domain} from ${from}: ${await removed.text()}`);
		}
		const added = await vercel("POST", `/v10/projects/${to}/domains`, {
			name: domain,
		});
		if (!added.ok) {
			fail(
				`${domain} was removed from ${from} but could not be added to ${to}. ` +
					`FIX THIS IN VERCEL NOW: ${await added.text()}`,
			);
		}
		log(`${domain}: ${from} -> ${to}`);
	}
}

// ---------------------------------------------------------------- database

function setDbMaintenance(enabled: boolean) {
	const result = run("psql", [
		cfg.databaseUrl(),
		"-v",
		"ON_ERROR_STOP=1",
		"-tA",
		"-c",
		`update public.maintenance_mode set is_enabled = ${enabled}, updated_at = now() returning is_enabled`,
	]);
	if (result !== String(enabled)) {
		fail(`DB maintenance flag not set (psql returned "${result}")`);
	}
	log(`DB maintenance mode: ${enabled ? "ON" : "OFF"}`);
}

// ---------------------------------------------------------------- langfuse

type LangfusePrompt = { name: string; version: number; labels: string[] };

async function langfuse(method: string, path: string, body?: unknown) {
	const auth = Buffer.from(
		`${cfg.langfusePublicKey()}:${cfg.langfuseSecretKey()}`,
	).toString("base64");
	const response = await fetch(`${cfg.langfuseHost()}/api/public${path}`, {
		method,
		headers: {
			Authorization: `Basic ${auth}`,
			"Content-Type": "application/json",
		},
		body: body ? JSON.stringify(body) : undefined,
	});
	return response;
}

async function getPromptByLabel(
	name: string,
	label: string,
): Promise<LangfusePrompt | null> {
	const response = await langfuse(
		"GET",
		`/v2/prompts/${encodeURIComponent(name)}?label=${encodeURIComponent(label)}`,
	);
	return response.ok ? ((await response.json()) as LangfusePrompt) : null;
}

async function promotePrompts() {
	const source = cfg.langfuseSourceLabel();
	const target = cfg.langfuseTargetLabel();

	const names: string[] = [];
	for (let page = 1; ; page++) {
		const response = await langfuse("GET", `/v2/prompts?page=${page}&limit=50`);
		if (!response.ok) {
			fail(`Langfuse list failed: ${await response.text()}`);
		}
		const { data, meta } = (await response.json()) as {
			data: { name: string }[];
			meta: { totalPages: number };
		};
		names.push(...data.map((p) => p.name));
		if (page >= meta.totalPages) {
			break;
		}
	}

	const candidates: { name: string; from?: number; to: LangfusePrompt }[] = [];
	for (const name of names) {
		const sourcePrompt = await getPromptByLabel(name, source);
		if (!sourcePrompt) {
			continue;
		}
		const targetPrompt = await getPromptByLabel(name, target);
		if (targetPrompt?.version !== sourcePrompt.version) {
			candidates.push({ name, from: targetPrompt?.version, to: sourcePrompt });
		}
	}

	if (candidates.length === 0) {
		log(`All "${source}" prompts already have "${target}".`);
		return;
	}

	for (const { name, from, to } of candidates) {
		if (
			!(await confirm(`Promote "${name}" v${from ?? "-"} -> v${to.version}?`))
		) {
			continue;
		}
		const labels = [...new Set([...to.labels, target])];
		const response = await langfuse(
			"PATCH",
			`/v2/prompts/${encodeURIComponent(name)}/versions/${to.version}`,
			{ newLabels: labels },
		);
		if (!response.ok) {
			fail(`Promoting ${name} failed: ${await response.text()}`);
		}
		log(`✔ ${name} v${to.version} is now "${target}"`);
	}
}

// ---------------------------------------------------------------- infra

async function checkInfraChanges() {
	run("git", ["fetch", "-q", "origin", "main", "staging"]);
	const changed = run("git", [
		"diff",
		"--name-only",
		"origin/main",
		"origin/staging",
		"--",
		"infra",
	]);
	if (!changed) {
		log("No changes in infra/.");
		return;
	}
	out(
		changed
			.split("\n")
			.map((f) => `    ${f}`)
			.join("\n"),
	);
	await confirmOrExit(
		"infra/ changed. Apply what is needed now (terraform, ansible, ...). Done?",
	);
}

// ---------------------------------------------------------------- steps

const steps: { id: string; title: string; run: () => Promise<void> | void }[] =
	[
		{
			id: "version",
			title: "Pick version",
			run: async () => {
				const version = nextVersion();
				await confirmOrExit(`Release ${version}?`);
				state.version = version;
			},
		},
		{
			id: "release-pr",
			title: "Open release PR staging -> main",
			run: () => {
				state.releasePr = findOrCreatePr({
					base: "main",
					head: "staging",
					title: `Release ${state.version}`,
					body: `Release ${state.version}`,
				});
			},
		},
		{ id: "backup-start", title: "Start backup", run: startBackup },
		{
			id: "release-pr-ready",
			title: "Wait for checks and approval",
			run: async () => {
				waitForChecks(need(state.releasePr, "releasePr"));
				await waitForApproval(need(state.releasePr, "releasePr"));
			},
		},
		{
			id: "maintenance-on",
			title: "Maintenance mode ON",
			run: async () => {
				await confirmOrExit("Switch prod to maintenance mode now?");
				await moveDomains(
					cfg.vercelFrontendProject(),
					cfg.vercelMaintenanceProject(),
				);
				setDbMaintenance(true);
			},
		},
		{ id: "backup-wait", title: "Wait for backup", run: waitForBackup },
		{ id: "infra", title: "Infra changes", run: checkInfraChanges },
		{ id: "langfuse", title: "Promote Langfuse prompts", run: promotePrompts },
		{
			id: "merge",
			title: "Merge release PR",
			run: async () => {
				await confirmOrExit(`Merge PR #${state.releasePr} into main?`);
				state.mergeSha = mergePr(need(state.releasePr, "releasePr"));
			},
		},
		{
			id: "github-release",
			title: "Create GitHub release",
			run: () => {
				gh([
					"release",
					"create",
					need(state.version, "version"),
					"-R",
					REPO,
					"--target",
					need(state.mergeSha, "mergeSha"),
					"--title",
					`Release ${state.version}`,
					"--generate-notes",
				]);
				log(`Released ${state.version}`);
			},
		},
		{
			id: "deploy-wait",
			title: "Wait for deploy workflows",
			run: () => waitForWorkflowRuns(need(state.mergeSha, "mergeSha")),
		},
		{
			id: "backmerge",
			title: "Backmerge main -> staging",
			run: () => {
				state.backmergePr = findOrCreatePr({
					base: "staging",
					head: "main",
					title: `chore: backmerge ${state.version} into staging`,
					body: `Backmerge release ${state.version} from main into staging.`,
				});
				save();
				waitForChecks(state.backmergePr);
				mergePr(state.backmergePr);
			},
		},
		{
			id: "db-maintenance-off",
			title: "DB maintenance mode OFF",
			run: () => setDbMaintenance(false),
		},
		{
			id: "sanity-check",
			title: "Sanity check",
			run: async () => {
				const response = await fetch(cfg.frontendDirectUrl());
				log(`${cfg.frontendDirectUrl()} -> HTTP ${response.status}`);
				await confirmOrExit("Log in there and check the app. Everything OK?");
			},
		},
		{
			id: "maintenance-off",
			title: "Move domains back to frontend",
			run: () =>
				moveDomains(
					cfg.vercelMaintenanceProject(),
					cfg.vercelFrontendProject(),
				),
		},
	];

async function main() {
	for (const [i, step] of steps.entries()) {
		const label = `[${i + 1}/${steps.length}] ${step.title}`;
		if (state.done.includes(step.id)) {
			out(`✔ ${label} (done)`);
			continue;
		}
		out(`\n▶ ${label}`);
		await step.run();
		state.done.push(step.id);
		save();
	}
	out(
		`\n🎉 ${state.version} released. Delete ${STATE_FILE} before the next release.`,
	);
	rl.close();
}

await main();
