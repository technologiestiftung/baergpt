import { config } from "../config.ts";
import { fail, log } from "../utils/cli.ts";
import { skipInDryRun } from "../utils/dry-run.ts";
import { run } from "../utils/shell.ts";
import { POLL_MS, sleep } from "../utils/sleep.ts";

const MAX_SSH_ERRORS = 5;

function ssh(command: string): string {
	const key = config.backupSshKey();
	return run("ssh", [
		...(key ? ["-i", key] : []),
		"-p",
		config.backupSshPort(),
		config.backupSshTarget(),
		command,
	]);
}

function logsDir() {
	return `${config.backupDir()}/logs`;
}

/** The exit code of backup_all.sh is written here when it finishes. */
function exitFile() {
	return `${logsDir()}/release-backup.exit`;
}

/** The pid of the background backup, to see if it still runs. */
function pidFile() {
	return `${logsDir()}/release-backup.pid`;
}

/** Starts backup_all.sh in the background, so it survives the ssh session. */
export function startBackup() {
	const script = `${config.backupDir()}/backup_all.sh`;
	if (skipInDryRun(`start ${script} on the backup server`)) {
		const found = ssh(`test -x ${script} && echo yes || echo no`);
		log(`ssh works, backup_all.sh found: ${found}`);
		return;
	}
	ssh(
		`mkdir -p ${logsDir()} && rm -f ${exitFile()} && ` +
			`nohup bash -c '${script}; echo $? > ${exitFile()}' ` +
			`> /dev/null 2>&1 < /dev/null & echo $! > ${pidFile()}`,
	);
	log(`Backup started. Logs: ${logsDir()}/backup_*.log`);
}

/** Prints the exit code, "running", or "stopped" (gone without exit code). */
function backupStatus(): string {
	return ssh(
		`cat ${exitFile()} 2>/dev/null || ` +
			`{ kill -0 "$(cat ${pidFile()})" 2>/dev/null && echo running || echo stopped; }`,
	);
}

export async function waitForBackup() {
	if (skipInDryRun("wait for the backup to finish")) {
		return;
	}
	const timeoutHours = Number(config.backupTimeoutHours());
	const deadline = Date.now() + timeoutHours * 3_600_000;
	let sshErrors = 0;

	log("Waiting for backup to finish ...");
	for (;;) {
		let status: string;
		try {
			status = backupStatus();
			sshErrors = 0;
		} catch (error) {
			sshErrors++;
			if (sshErrors >= MAX_SSH_ERRORS) {
				fail(
					`ssh to the backup server failed ${sshErrors} times: ${String(error)}`,
				);
			}
			log(`ssh failed (${sshErrors}/${MAX_SSH_ERRORS}), retrying ...`);
			await sleep(POLL_MS);
			continue;
		}

		if (status === "0") {
			log("Backup finished.");
			return;
		}
		if (status === "stopped") {
			fail(
				`Backup stopped without an exit code. Check ${logsDir()} on the server.`,
			);
		}
		if (status !== "running") {
			fail(
				`Backup failed with exit code ${status}. Check ${logsDir()} on the server.`,
			);
		}
		if (Date.now() > deadline) {
			fail(
				`Backup still running after ${timeoutHours} h. Check ${logsDir()} on the server.`,
			);
		}
		await sleep(POLL_MS);
	}
}
