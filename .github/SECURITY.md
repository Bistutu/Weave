# Security Policy

## Architecture & Security Model

Weave is designed to be **100% local-first**:

- All workspace data (projects, tasks, notes, version history, trash, and image attachments) is stored locally in SQLite.
- The embedded Go backend binds strictly to the loopback interface (`127.0.0.1`) and enforces per-session authentication tokens for API requests and resource endpoints.
- Optional AI Agent integration (MCP) runs locally over stdio, is **disabled by default**, is scoped to a single explicitly selected project (read-only unless write access is toggled on), and revokes its session credential immediately when disabled or when Weave exits.

## Supported Versions

Security fixes are applied to the latest minor release on the `main` branch. Users are encouraged to stay on the most recent release from [GitHub Releases](https://github.com/Bistutu/Weave/releases).

| Version | Supported |
| --- | --- |
| Latest release (`0.7.x`) | Yes |
| Older releases | No |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub Issues, discussions, or pull requests.**

Instead, please report them privately through GitHub's built-in private vulnerability reporting:

- **[Submit a Private Security Advisory](https://github.com/Bistutu/Weave/security/advisories/new)**

When submitting a report, please include as much of the following as possible:

- Affected Weave version, operating system, and architecture
- Clear description of the vulnerability and potential security impact (for example, loopback auth bypass, MCP scope escalation, XSS/injection in the WebView, or path traversal in backup/import)
- Step-by-step reproduction instructions or a minimal proof of concept
- Any suggested mitigations or fixes, if you have them

## Response Timeline

- **Acknowledgment**: We aim to acknowledge receipt of private security advisories within **3 business days**.
- **Triage & Assessment**: We will investigate, confirm severity, and work with you on a remediation plan.
- **Disclosure**: Once a fix is released, we will coordinate publication of the advisory and credit reporters who wish to be acknowledged.
