# Security Notice

## Reporting a vulnerability

Please report suspected security vulnerabilities by email to `security@baergpt.berlin` and do not open a public issue for them.

Helpful for handling the report:

- Description of the problem and its possible impact
- Affected component (frontend, admin panel, backend, Supabase) and URL
- Steps to reproduce or a proof of concept
- If available: a suggested fix

We will get back to you within 5 working days. Please give us reasonable time to fix the issue before you publish it.

## Scope

This notice applies to `www.baergpt.berlin`, `admin.baergpt.berlin`, `hilfe.baergpt.berlin` and the backend API.

When testing, please avoid:

- tests against production data
- high-volume automated scanners
- access to data that does not belong to you

For tests in your own environment, `README_DEV.md` describes the local setup.

## Not covered

- Reports that require an already compromised account or device
- Missing HTTP security headers without demonstrated impact
- Denial of service through resource exhaustion

## Contact

Machine-readable contact information:
[https://www.baergpt.berlin/.well-known/security.txt](https://www.baergpt.berlin/.well-known/security.txt)
