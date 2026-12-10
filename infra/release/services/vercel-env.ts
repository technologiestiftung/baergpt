import { confirmOrExit, fail, log } from "../utils/cli.ts";
import { parseDotenv } from "../utils/dotenv.ts";
import { isDryRun, skipInDryRun } from "../utils/dry-run.ts";
import { vercel } from "./vercel.ts";

const TARGET = "production";

type VercelEnv = { id: string; key: string; target: string[]; value?: string };

async function listProductionEnvs(project: string): Promise<VercelEnv[]> {
	const response = await vercel("GET", `/v10/projects/${project}/env`);
	if (!response.ok) {
		fail(`Could not list env vars of ${project}: ${await response.text()}`);
	}
	const { envs } = (await response.json()) as { envs: VercelEnv[] };
	return envs.filter((env) => env.target.includes(TARGET));
}

/** Returns the decrypted value, or undefined for "sensitive" vars. */
async function readValue(
	project: string,
	id: string,
): Promise<string | undefined> {
	const response = await vercel("GET", `/v1/projects/${project}/env/${id}`);
	if (!response.ok) {
		fail(
			`Could not read env var ${id} of ${project}: ${await response.text()}`,
		);
	}
	const { value } = (await response.json()) as { value?: string };
	return value;
}

async function request(method: string, path: string, body?: unknown) {
	const response = await vercel(method, path, body);
	if (!response.ok) {
		fail(`Vercel ${method} ${path} failed: ${await response.text()}`);
	}
}

/**
 * Compares a .env file from 1Password with the production env vars of a
 * Vercel project, shows the difference (no values), and pushes 1Password's
 * values after confirmation.
 */
export async function syncVercelEnv({
	project,
	dotenv,
}: {
	project: string;
	dotenv: string;
}) {
	const wanted = parseDotenv(dotenv);
	const existing = await listProductionEnvs(project);

	const added = [...wanted.keys()].filter(
		(key) => !existing.some((env) => env.key === key),
	);
	const removed = existing.filter((env) => !wanted.has(env.key));
	const changed: VercelEnv[] = [];
	const unreadable: string[] = [];
	for (const env of existing.filter((e) => wanted.has(e.key))) {
		const value = await readValue(project, env.id);
		if (value === undefined) {
			unreadable.push(env.key);
		} else if (value !== wanted.get(env.key)) {
			changed.push(env);
		}
	}

	added.forEach((key) => log(`+ ${key}`));
	changed.forEach((env) => log(`~ ${env.key}`));
	removed.forEach((env) => log(`- ${env.key}`));
	unreadable.forEach((key) => log(`? ${key} (sensitive, cannot compare)`));

	if (added.length + changed.length + removed.length === 0) {
		log(`${project}: production env vars match 1Password.`);
		return;
	}

	// Changing a var that is also used by preview would change staging too.
	const shared = [...changed, ...removed].filter(
		(env) => env.target.length > 1,
	);
	if (shared.length > 0) {
		const message =
			`${project}: ${shared.map((e) => e.key).join(", ")} also target ` +
			`non-production envs. Split them in Vercel first, then run again.`;
		if (isDryRun) {
			log(`⚠ ${message}`);
			return;
		}
		fail(message);
	}

	await confirmOrExit(`Apply these changes to ${project} (production)?`);

	if (skipInDryRun(`apply these changes to ${project}`)) {
		return;
	}

	for (const key of added) {
		await request("POST", `/v10/projects/${project}/env`, {
			key,
			value: wanted.get(key),
			type: "encrypted",
			target: [TARGET],
		});
	}
	for (const env of changed) {
		await request("PATCH", `/v9/projects/${project}/env/${env.id}`, {
			value: wanted.get(env.key),
		});
	}
	for (const env of removed) {
		await request("DELETE", `/v9/projects/${project}/env/${env.id}`);
	}
	log(`${project}: production env vars updated.`);
}
