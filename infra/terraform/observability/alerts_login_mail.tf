# LogQL alert rule over the GoTrue (auth) logs (infra/supabase/MONITORING.md, "Auth (GoTrue)"),
# stream label service_name = supabase-<env>-auth. Production only.
#
# GoTrue sends the login code inside the /otp request, so a slow mail provider answers 504 and
# a refusing one 500. An address outside the allowlist also answers 500 and is filtered out.
# The alert mail goes through the same provider, so it can arrive late or not at all.

resource "stackit_observability_logalertgroup" "login_mail" {
  count = var.env == "production" ? 1 : 0

  project_id  = var.project_id
  instance_id = var.instance_id
  name        = "production-login-mail"
  interval    = "60s"

  rules = [
    {
      alert = "LoginMailFailing"
      expression = trimspace(<<-EOT
        sum(count_over_time({service_name="${var.target_source}-auth", level="error"} != `not in the list of allowed` | json | path="/otp" | status >= 500 [15m])) > ${var.login_mail_failures_max_15m}
      EOT
      )
      for = "0s"
      labels = {
        severity = "critical"
        source   = var.target_source
      }
      annotations = {
        summary     = "Login codes are not being sent on ${var.target_source}"
        description = "{{ $value }} login-code requests failed in 15m (504 = mail provider too slow, 500 = it refused): users cannot log in. Check status.brevo.com and the Brevo transactional log. Query: see README."
      }
    },
  ]

  lifecycle {
    precondition {
      condition     = var.login_mail_failures_max_15m != null
      error_message = "Set login_mail_failures_max_15m in production.tfvars."
    }
  }
}
