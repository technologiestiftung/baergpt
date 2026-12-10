import { config } from "../config.ts";
import { confirm, fail, log } from "../utils/cli.ts";
import { skipInDryRun } from "../utils/dry-run.ts";

type Prompt = { name: string; version: number; labels: string[] };

async function langfuse(method: string, path: string, body?: unknown) {
	const auth = Buffer.from(
		`${config.langfusePublicKey()}:${config.langfuseSecretKey()}`,
	).toString("base64");
	return fetch(`${config.langfuseHost()}/api/public${path}`, {
		method,
		headers: {
			Authorization: `Basic ${auth}`,
			"Content-Type": "application/json",
		},
		body: body ? JSON.stringify(body) : undefined,
	});
}

async function listPromptNames(): Promise<string[]> {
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
			return names;
		}
	}
}

async function getPromptByLabel(
	name: string,
	label: string,
): Promise<Prompt | null> {
	const response = await langfuse(
		"GET",
		`/v2/prompts/${encodeURIComponent(name)}?label=${encodeURIComponent(label)}`,
	);
	if (response.status === 404) {
		return null; // no version has this label
	}
	if (!response.ok) {
		fail(`Reading ${name} (${label}) failed: ${await response.text()}`);
	}
	return (await response.json()) as Prompt;
}

async function addLabel(prompt: Prompt, label: string) {
	const response = await langfuse(
		"PATCH",
		`/v2/prompts/${encodeURIComponent(prompt.name)}/versions/${prompt.version}`,
		{ newLabels: [label] }, // added to the version's existing labels
	);
	if (!response.ok) {
		fail(`Promoting ${prompt.name} failed: ${await response.text()}`);
	}
}

/** Asks per prompt whether to move the target label to the source label's version. */
export async function promotePrompts() {
	const source = config.langfuseSourceLabel();
	const target = config.langfuseTargetLabel();

	const candidates: { current?: number; next: Prompt }[] = [];
	for (const name of await listPromptNames()) {
		const sourcePrompt = await getPromptByLabel(name, source);
		if (!sourcePrompt) {
			continue;
		}
		const targetPrompt = await getPromptByLabel(name, target);
		if (targetPrompt?.version !== sourcePrompt.version) {
			candidates.push({ current: targetPrompt?.version, next: sourcePrompt });
		}
	}

	if (candidates.length === 0) {
		log(`All "${source}" prompts already have "${target}".`);
		return;
	}

	for (const { current, next } of candidates) {
		if (
			!(await confirm(
				`Promote "${next.name}" v${current ?? "-"} -> v${next.version}?`,
			))
		) {
			continue;
		}
		if (skipInDryRun(`label ${next.name} v${next.version} as "${target}"`)) {
			continue;
		}
		await addLabel(next, target);
		log(`✔ ${next.name} v${next.version} is now "${target}"`);
	}
}
