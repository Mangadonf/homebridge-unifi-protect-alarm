# Security policy

## Supported versions

Only the latest release receives security fixes.

## Reporting a vulnerability

Please **do not open a public issue**. Use GitHub's private reporting instead:
**Security → Report a vulnerability** on this repository
(https://github.com/Mangadonf/homebridge-unifi-protect-alarm/security/advisories/new).

Include the plugin version, Homebridge and Node.js versions, your UniFi Protect version, and steps to reproduce.
Never include your API key, passwords or unredacted logs.

You should get a first answer within 7 days.

## How this project protects you

- The plugin only talks to your own console, using the official integration API and an API key. It sends nothing anywhere else.
- The console certificate can be pinned (`tlsFingerprint`), so the API key is never sent to an impostor.
- Single runtime dependency (`ws`), locked in `package-lock.json`; install scripts are disabled.
- Releases are built by GitHub Actions with npm trusted publishing (no long-lived token) and signed provenance, then staged: npm scans each one for malware and the maintainer approves it with 2FA. Check it with `npm audit signatures`.
- Every GitHub Action is pinned to a full commit SHA; workflows run with least-privilege permissions; CodeQL, Dependabot and OpenSSF Scorecard run continuously.
