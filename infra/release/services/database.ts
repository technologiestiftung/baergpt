import { config } from "../config.ts";
import { fail, log } from "../utils/cli.ts";
import { skipInDryRun } from "../utils/dry-run.ts";
import { run } from "../utils/shell.ts";

export function setDbMaintenance(enabled: boolean) {
	if (skipInDryRun(`set DB maintenance mode ${enabled ? "ON" : "OFF"}`)) {
		const current = run("psql", [
			config.databaseUrl(),
			"-tA",
			"-c",
			"select is_enabled from public.maintenance_mode",
		]);
		log(`DB maintenance mode is currently: ${current}`);
		return;
	}
	const result = run("psql", [
		config.databaseUrl(),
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
