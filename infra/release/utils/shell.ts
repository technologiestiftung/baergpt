import { execFileSync } from "node:child_process";

export function run(cmd: string, args: string[]): string {
	return execFileSync(cmd, args, { encoding: "utf8" }).trim();
}
