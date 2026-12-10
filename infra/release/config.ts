import { fail } from "./utils/cli.ts";

function env(name: string, fallback?: string): string {
	const value = process.env[name] || fallback;
	if (!value) {
		fail(`Missing env var ${name}. Run via: npm run release`);
	}
	return value;
}

/** Read lazily, so a step only fails on the env vars it needs. */
export const config = {
	backupSshTarget: () => env("BACKUP_SSH_TARGET"), // user@host
	backupSshPort: () => env("BACKUP_SSH_PORT", "22"),
	backupSshKey: () => process.env.BACKUP_SSH_KEY, // optional path
	backupDir: () => env("BACKUP_DIR", "/home/ubuntu/backup"),
	backupTimeoutHours: () => env("BACKUP_TIMEOUT_HOURS", "4"),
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
	vercelAdminPanelProject: () => env("VERCEL_ADMIN_PANEL_PROJECT"),
	frontendEnv: () => env("FRONTEND_ENV"), // .env file content
	adminPanelEnv: () => env("ADMIN_PANEL_ENV"), // .env file content
	frontendDirectUrl: () => env("FRONTEND_DIRECT_URL"),
	databaseUrl: () => env("PROD_DATABASE_URL"),
	langfuseHost: () => env("LANGFUSE_BASE_URL", "https://cloud.langfuse.com"),
	langfusePublicKey: () => env("LANGFUSE_PUBLIC_KEY"),
	langfuseSecretKey: () => env("LANGFUSE_SECRET_KEY"),
	langfuseSourceLabel: () => env("LANGFUSE_SOURCE_LABEL", "staging"),
	langfuseTargetLabel: () => env("LANGFUSE_TARGET_LABEL", "production"),
};
