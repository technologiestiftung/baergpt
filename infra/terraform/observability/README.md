# STACKIT Observability alerting (Terraform)

Alert rules for the Supabase VMs' telemetry (host metrics + Kong logs) that the OTel
collector ships to STACKIT Observability (see `infra/supabase/MONITORING.md`).

STACKIT's Grafana is read-only, so alerts live in the Prometheus/Alertmanager layer.
This module manages the alert **rules**. The **receiver** (email, via Brevo) is set
out-of-band by `set-email-receiver.sh`, because receivers live inside the
`observability_instance` — which we keep hand-managed so a bad apply can't replace the
live pipeline. Slack isn't supported by STACKIT's Alertmanager.

## Layout

| File                      | What it manages                                                                               |
| ------------------------- | --------------------------------------------------------------------------------------------- |
| `versions.tf`             | Terraform + provider pin; S3 remote-state backend                                             |
| `provider.tf`             | `stackit` provider, region `eu01`, env-based auth                                             |
| `variables.tf`            | ids, `target_source`, thresholds; validations incl. the workspace guard                       |
| `locals.tf`               | `shared_alerts_enabled`: groups covering every environment                                    |
| `alerts_metrics.tf`       | host down / disk / memory / CPU on both VMs (PromQL); `production` workspace only             |
| `alerts_logs.tf`          | Kong 5xx ratio (LogQL)                                                                        |
| `alerts_anon_egress.tf`   | Tor/Mullvad blocklist stale / blocked share too high (LogQL)                                  |
| `alerts_login_mail.tf`    | login codes not sent: GoTrue timeouts and failed mail sends (LogQL); `production` only        |
| `alerts_ske.tf`           | SKE cluster health, certificate expiry, Envoy 5xx, rejected pods; `production` workspace only |
| `alerts_security.tf`      | attack signatures and scripts past auth on Kong, Render (`render_backend_resource`) and Envoy |
| `set-email-receiver.sh`   | one-time API call to set the email receiver + route                                           |
| `.op.env.observability.*` | 1Password `op://` refs for `op run` auth (real files gitignored)                              |
| `*.tfvars.example`        | copy → `staging.tfvars` / `production.tfvars` (gitignored)                                    |

## Apply

Auth is injected from 1Password via `op run` (like the ansible playbooks); the
`.op.env.observability.<env>` files hold `op://` references only. `project_id`,
`instance_id`, and `target_source` (`supabase-<env>`) come from `<env>.tfvars`.

**Every** terraform command needs the `op run` wrapper, `init` and `workspace` included:
the S3 backend authenticates with `AWS_*` from the env-file and has no metadata-service
fallback, so an unwrapped `init` fails with "No valid credential sources found".

```sh
OP="op run --env-file .op.env.observability.staging --"

$OP terraform init                       # commit the generated .terraform.lock.hcl
$OP terraform workspace select staging   # pick the env's state (see Workspaces)
$OP terraform plan  -var-file=staging.tfvars
$OP terraform apply -var-file=staging.tfvars
```

## Email receiver (one-time, per instance)

Set the receiver + route alerts are delivered to — either in the Portal (Alerting →
Alert config → add an Email receiver named `email` + a route to it), or the script:

```sh
set -a; source <(op read "op://<vault>/<note>/notesPlain"); set +a
./set-email-receiver.sh
```

`smarthost` must be `host:port` (e.g. `smtp-relay.brevo.com:587`); `from` must be a
Brevo-verified sender. Env keys are documented in the script header.

## Remote state

State lives in the `baergpt-tfstate` STACKIT Object Storage bucket (S3 backend in
`versions.tf`). The bucket and its S3 credentials are created by hand; the backend
authenticates with `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` from the env-file,
separately from the provider's SA key.

## Workspaces (staging vs production)

Each environment is a named **workspace** — the same config, a separate state file
(`env:/<workspace>/…`); `default` is intentionally empty. A workspace only selects
_which state_; the _values_ come from `-var-file`. Every run sets two dials that must
agree, and `variables.tf` validates `terraform.workspace == var.env` — a mismatched run
fails before it can write to the wrong state.

Groups that cover every environment (`supabase-host` for both VMs, and the SKE groups)
are created from the `production` workspace only, so they exist once. The `staging`
workspace keeps only staging's log rules. Apply `production` from a branch that contains
every shared group; otherwise the apply deletes the groups that branch lacks.

```sh
OP="op run --env-file .op.env.observability.staging --"

$OP terraform workspace show                 # which env am I in?
$OP terraform workspace select staging       # switch state
$OP terraform apply -var-file=staging.tfvars
```

New env: `$OP terraform workspace new production`, add `production.tfvars` (`env = "production"`),
then apply. `variables.tf` validates that `env` is a known environment and that
`target_source` is `supabase-<env>`, so a typo fails at plan time rather than applying
rules that silently never fire.

## Verify queries before trusting alerts

A rule whose query matches nothing applies cleanly and never fires, so check each
environment in Grafana → Explore before relying on it.

- `count by (source) (system_memory_usage_bytes)` — the environment appears, spelled exactly
  as `target_source`.
- `count by (state) (system_memory_usage_bytes{source="supabase-<env>"})` — `used`, `free`,
  `cached` and `buffered` all present, and their sum ≈ the VM's RAM. A sum above real RAM
  means slab is double-counted and `MemoryHigh` fires late.
- `count by (mode, mountpoint) (system_filesystem_usage_bytes{source="supabase-<env>"})` —
  data mounts are `mode="rw"`. Run the `DiskAlmostFull` ratio itself too: a mount already
  over the threshold fires on apply.
- `{service_name="supabase-<env>"}` on Loki — access lines match `|~ "\" 5\\d\\d "`. The 5xx
  ratio has no series when there are no 5xx, so an empty graph is healthy.
- `{source="render", resource="<render_backend_resource>"} | logfmt | statusCode!=""` on Loki —
  returns request lines; `path` and `method` are labels, `userAgent` and `clientIP` are in the line.
- `{service_name="ske-envoy-gateway-system"} |= "httproute/<namespace>/backend/" | json` on Loki —
  lines carry `route_name`, `method`, `response_code`, `x_envoy_origin_path` and `user_agent`.
- Security rules are silent until something matches. After changing one, send a matching request
  and check that the email names that rule and source. Kong: `GET /rest/v1/` with the anon key on
  staging. Backend: a path containing `interact.sh`, on the staging backend for the SKE rules
  (applied from the `production` workspace) or on production for the Render rules, which have no
  staging group.
- `infra/incident/incident.py alert <Name>` shows the lines a security rule matched. It reads the
  rule lists in `alerts_security.tf` by their layout: run it once after restructuring that file.
- `{service_name="supabase-<env>-anon-egress"} |= "\"status\": \"ok\""` on Loki — one line per
  hourly refresh. **Deploy the collector change before applying `alerts_anon_egress.tf`**: with
  no such line in the last 3h, `AnonEgressBlocklistStale` fires on apply.
- `{service_name="supabase-<env>-anon-egress"} |~ "\" 403 "` — one line per blocked request.
  Send one request via Tor (`torsocks curl https://<supabase-host>/`) to see it arrive.
- ``{service_name="supabase-production-auth", level="error"} != `not in the list of allowed` | json | path="/otp" | status >= 500``
  on Loki — the lines `LoginMailFailing` counts: failed login-code requests, without the
  addresses the allowlist refused. Graph `sum(count_over_time(<that query> [15m]))` over the
  retention period and keep `login_mail_failures_max_15m` above a day without a mail outage.

Prove delivery once per instance: add a throwaway `expression = "vector(1)"`, `for = "0s"`
rule, apply, confirm the mail lands, delete, re-apply.

## Gotchas

- **No `up` metric** — metrics are pushed, not scraped, so host-down uses `absent(...)`,
  which fires _because_ nothing matches. Every other rule does the opposite: no matching
  series looks exactly like a healthy one.
- **Receiver name must equal the route's receiver.**
- **Commit `.terraform.lock.hcl`** so everyone uses the same provider version.
- **Editing any rule replaces the whole group** — `rules` forces replacement, so a one-word
  change plans as `1 to add, 1 to destroy` and leaves a sub-second gap in evaluation.
- **A dead logs pipeline is only caught indirectly** — metrics and logs ship independently, so
  `HostOrCollectorDown` can stay silent while the Kong rule goes blind. Kong traffic is too
  quiet for `absent_over_time`, but the blocklist refresh writes a line every hour, so
  `AnonEgressBlocklistStale` also fires when log shipping stops (within 3h).
- **No state locking** — STACKIT doesn't honor S3 conditional-write locks
  ([stackitcloud/terraform-provider-stackit#1534]), so `use_lockfile` is off. Don't run
  concurrent applies against one workspace.

[stackitcloud/terraform-provider-stackit#1534]: https://github.com/stackitcloud/terraform-provider-stackit/issues/1534
