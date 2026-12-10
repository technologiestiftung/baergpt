import { config } from "./config.ts";
import { startBackup, waitForBackup } from "./services/backup.ts";
import { setDbMaintenance } from "./services/database.ts";
import {
	createRelease,
	findOrCreatePr,
	mergePr,
	nextVersion,
	waitForApproval,
	waitForChecks,
	waitForWorkflowRuns,
} from "./services/github.ts";
import { checkInfraChanges } from "./services/infra.ts";
import { promotePrompts } from "./services/langfuse.ts";
import { moveDomains } from "./services/vercel.ts";
import { syncVercelEnv } from "./services/vercel-env.ts";
import { need, saveState, state } from "./state.ts";
import { confirmOrExit, log } from "./utils/cli.ts";

export type Step = {
	/** Saved in the state file when the step is done. Do not rename. */
	id: string;
	title: string;
	run: () => Promise<void> | void;
};

export const steps: Step[] = [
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
			const version = need(state.version, "version");
			state.releasePr ??= findOrCreatePr({
				base: "main",
				head: "staging",
				title: `Release ${version}`,
				body: `Release ${version}`,
			});
		},
	},
	{ id: "backup-start", title: "Start backup", run: startBackup },
	{
		id: "release-pr-ready",
		title: "Wait for checks and approval",
		run: async () => {
			const pr = need(state.releasePr, "releasePr");
			waitForChecks(pr);
			await waitForApproval(pr);
		},
	},
	{ id: "backup-wait", title: "Wait for backup", run: waitForBackup },
	{
		id: "maintenance-on",
		title: "Maintenance mode ON",
		run: async () => {
			await confirmOrExit("Switch prod to maintenance mode now?");
			await moveDomains({
				from: config.vercelFrontendProject(),
				to: config.vercelMaintenanceProject(),
			});
			setDbMaintenance(true);
		},
	},
	{ id: "infra", title: "Infra changes", run: checkInfraChanges },
	{ id: "langfuse", title: "Promote Langfuse prompts", run: promotePrompts },
	{
		// Before the merge: Vite reads env vars at build time.
		id: "vercel-env",
		title: "Sync frontend and admin panel env vars from 1Password",
		run: async () => {
			await syncVercelEnv({
				project: config.vercelFrontendProject(),
				dotenv: config.frontendEnv(),
			});
			await syncVercelEnv({
				project: config.vercelAdminPanelProject(),
				dotenv: config.adminPanelEnv(),
			});
		},
	},
	{
		id: "merge",
		title: "Merge release PR",
		run: async () => {
			const pr = need(state.releasePr, "releasePr");
			await confirmOrExit(`Merge PR #${pr} into main?`);
			state.mergeSha = await mergePr(pr);
		},
	},
	{
		id: "github-release",
		title: "Create GitHub release",
		run: () =>
			createRelease(
				need(state.version, "version"),
				need(state.mergeSha, "mergeSha"),
			),
	},
	{
		id: "deploy-wait",
		title: "Wait for deploy workflows",
		run: () => waitForWorkflowRuns(need(state.mergeSha, "mergeSha")),
	},
	{
		id: "backmerge",
		title: "Backmerge main -> staging",
		run: async () => {
			const version = need(state.version, "version");
			// Saved before merging: after the merge the PR is no longer open.
			state.backmergePr ??= findOrCreatePr({
				base: "staging",
				head: "main",
				title: `chore: backmerge ${version} into staging`,
				body: `Backmerge release ${version} from main into staging.`,
			});
			saveState();
			waitForChecks(state.backmergePr);
			await mergePr(state.backmergePr);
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
			const url = config.frontendDirectUrl();
			const response = await fetch(url);
			log(`${url} -> HTTP ${response.status}`);
			await confirmOrExit("Log in there and check the app. Everything OK?");
		},
	},
	{
		id: "maintenance-off",
		title: "Move domains back to frontend",
		run: () =>
			moveDomains({
				from: config.vercelMaintenanceProject(),
				to: config.vercelFrontendProject(),
			}),
	},
];
