export const POLL_MS = 60_000;

export function sleep(ms: number) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
