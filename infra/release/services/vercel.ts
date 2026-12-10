import { config } from "../config.ts";
import { fail, log } from "../utils/cli.ts";
import { skipInDryRun } from "../utils/dry-run.ts";

export async function vercel(method: string, path: string, body?: unknown) {
	const url = new URL(`https://api.vercel.com${path}`);
	url.searchParams.set("teamId", config.vercelTeamId());
	return fetch(url, {
		method,
		headers: {
			Authorization: `Bearer ${config.vercelToken()}`,
			"Content-Type": "application/json",
		},
		body: body ? JSON.stringify(body) : undefined,
	});
}

/** The settings of a project domain that must survive a move. */
type Domain = {
	name: string;
	redirect?: string | null;
	redirectStatusCode?: number | null;
	gitBranch?: string | null;
};

async function getDomain(
	project: string,
	name: string,
): Promise<Domain | null> {
	const response = await vercel(
		"GET",
		`/v9/projects/${project}/domains/${name}`,
	);
	if (response.status === 404) {
		return null;
	}
	if (!response.ok) {
		fail(`Could not read ${name} on ${project}: ${await response.text()}`);
	}
	return (await response.json()) as Domain;
}

/**
 * Moves the configured domains from one Vercel project to another and keeps
 * their redirect and git branch settings. Redirecting domains (www -> apex)
 * are removed first and added last, because Vercel needs the target there.
 */
export async function moveDomains({ from, to }: { from: string; to: string }) {
	const toMove: Domain[] = [];
	for (const name of config.vercelDomains()) {
		if (await getDomain(to, name)) {
			log(`${name} already on ${to}`);
			continue;
		}
		const domain = await getDomain(from, name);
		if (!domain) {
			fail(`${name} is on neither ${from} nor ${to}. Check Vercel.`);
		}
		toMove.push(domain);
	}
	if (toMove.length === 0) {
		return;
	}

	const redirectsFirst = [...toMove].sort(
		(a, b) => Number(Boolean(b.redirect)) - Number(Boolean(a.redirect)),
	);
	const names = toMove.map((d) => d.name).join(", ");
	if (skipInDryRun(`move ${names}: ${from} -> ${to}`)) {
		return;
	}

	for (const domain of redirectsFirst) {
		const removed = await vercel(
			"DELETE",
			`/v9/projects/${from}/domains/${domain.name}`,
		);
		if (!removed.ok) {
			fail(
				`Could not remove ${domain.name} from ${from}: ${await removed.text()}`,
			);
		}
	}

	for (const domain of [...redirectsFirst].reverse()) {
		const added = await vercel("POST", `/v10/projects/${to}/domains`, {
			name: domain.name,
			redirect: domain.redirect ?? undefined,
			redirectStatusCode: domain.redirectStatusCode ?? undefined,
			gitBranch: domain.gitBranch ?? undefined,
		});
		if (!added.ok) {
			fail(
				`${domain.name} was removed from ${from} but could not be added to ${to}. ` +
					`FIX THIS IN VERCEL NOW: ${await added.text()}`,
			);
		}
		log(`${domain.name}: ${from} -> ${to}`);
	}
}
