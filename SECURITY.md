# Security Policy

## Supported Versions

Security fixes are backported and released on the latest `0.1.x` minor line:

| Version | Supported |
| ------- | --------- |
| Latest `0.1.x` release | Yes |
| Older `0.1.x` releases | Upgrade to latest |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

If you discover a security vulnerability in Zenshi — including sandbox escape, credential/API-key leakage, Electron IPC/preload isolation bypass, plugin host privilege escalation, or update verification issues — please report it privately using one of the following channels:

1. **GitHub Private Vulnerability Reporting (Preferred):**
   Open a private security advisory at https://github.com/Zenshi-dev/zenshi/security/advisories/new
2. **Email:**
   Send an encrypted or plain-text report to `kokozenshii0308@gmail.com` with subject `[SECURITY] Zenshi: <brief summary>`.

Please include:
- The affected Zenshi version and OS/architecture.
- A minimal proof of concept or reproduction steps.
- Any potential impact assessment or suggested mitigation.

## Response Timeline

- **Acknowledgment:** Within 48 hours of receipt.
- **Triage & Assessment:** Within 5 business days.
- **Fix & Coordinated Disclosure:** Patches are prioritized for the next release and credited to the reporter upon request once users have an upgrade path.
