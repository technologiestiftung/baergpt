// Stops the Claude workflow when the issue or PR it was called on has text from outside the team.
//
//   node claude-thread-authors.mts <issue or PR number>
//
// Exits 1 when an author is neither on the team nor a trusted bot, and also when GitHub
// cannot be read. Needs GH_TOKEN and GITHUB_REPOSITORY.

const TEAM_ASSOCIATIONS = ["OWNER", "MEMBER", "COLLABORATOR"];
// Not renovate[bot]: its PR bodies quote upstream release notes.
const TRUSTED_BOTS = ["claude[bot]", "coderabbitai[bot]", "vercel[bot]"];
const GITHUB_MAX_PAGE_SIZE = 100;
const DIGITS_ONLY = /^\d+$/;

type ThreadEntry = {
	user: { login: string } | null;
	author_association: string;
};

function stopJob(reason: string): never {
	console.log(`::error::${reason}`);
	process.exit(1);
}

function parseThreadNumber(argument: string | undefined): string {
	if (argument === undefined || !DIGITS_ONLY.test(argument))
		stopJob(`Expected an issue or PR number, got "${argument}".`);
	return argument;
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function parseThreadEntry(value: unknown): ThreadEntry {
	if (!isObject(value)) throw new Error("GitHub returned a malformed entry.");
	const { user, author_association } = value;
	if (typeof author_association !== "string")
		throw new Error("GitHub returned an entry without author_association.");
	if (user === null) return { user, author_association };
	if (!isObject(user) || typeof user.login !== "string")
		throw new Error("GitHub returned an entry without an author login.");
	return { user: { login: user.login }, author_association };
}

async function github(path: string): Promise<unknown> {
	const res = await fetch(`https://api.github.com${path}`, {
		headers: {
			Authorization: `Bearer ${process.env.GH_TOKEN}`,
			Accept: "application/vnd.github+json",
			"X-GitHub-Api-Version": "2022-11-28",
		},
	});
	if (!res.ok)
		throw new Error(`GitHub ${path}: ${res.status} ${await res.text()}`);
	return res.json();
}

async function listAllPages(path: string): Promise<ThreadEntry[]> {
	const entries: ThreadEntry[] = [];
	for (let page = 1; ; page++) {
		const pageEntries = await github(
			`${path}?per_page=${GITHUB_MAX_PAGE_SIZE}&page=${page}`,
		);
		if (!Array.isArray(pageEntries))
			throw new Error(`GitHub ${path}: expected a list.`);
		entries.push(...pageEntries.map(parseThreadEntry));
		if (pageEntries.length < GITHUB_MAX_PAGE_SIZE) return entries;
	}
}

async function readThread(threadNumber: string): Promise<ThreadEntry[]> {
	const repo = `/repos/${process.env.GITHUB_REPOSITORY}`;
	const issueOrPr = await github(`${repo}/issues/${threadNumber}`);
	const openingPost = parseThreadEntry(issueOrPr);
	const comments = await listAllPages(
		`${repo}/issues/${threadNumber}/comments`,
	);
	const isPullRequest = isObject(issueOrPr) && "pull_request" in issueOrPr;
	if (!isPullRequest) return [openingPost, ...comments];

	const reviewComments = await listAllPages(
		`${repo}/pulls/${threadNumber}/comments`,
	);
	const reviews = await listAllPages(`${repo}/pulls/${threadNumber}/reviews`);
	return [openingPost, ...comments, ...reviewComments, ...reviews];
}

function isTrustedAuthor({ user, author_association }: ThreadEntry): boolean {
	const isTeamMember = TEAM_ASSOCIATIONS.includes(author_association);
	const isTrustedBot = user !== null && TRUSTED_BOTS.includes(user.login);
	return isTeamMember || isTrustedBot;
}

async function listOutsideAuthors(threadNumber: string): Promise<string[]> {
	const thread = await readThread(threadNumber);
	const outsideEntries = thread.filter((entry) => !isTrustedAuthor(entry));
	const logins = outsideEntries.map(
		(entry) => entry.user?.login ?? "deleted account",
	);
	return [...new Set(logins)];
}

const threadNumber = parseThreadNumber(process.argv[2]);
const outsideAuthors = await listOutsideAuthors(threadNumber).catch(
	(error: unknown) =>
		stopJob(`Could not check the authors of #${threadNumber}: ${error}`),
);
if (outsideAuthors.length > 0)
	stopJob(
		`Claude does not run on #${threadNumber}: it has text from outside the team (${outsideAuthors.join(", ")}). To use Claude, open a new issue in your own words.`,
	);
console.log(
	`Every author on #${threadNumber} is on the team or a trusted bot.`,
);
