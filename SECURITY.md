# Security policy

## Reporting a vulnerability

Please report a vulnerability through GitHub's private vulnerability
reporting for this repository: open the repository's **Security** tab and
choose **Report a vulnerability**
(<https://github.com/modemlaugh/claude-agent-keepalive/security/advisories/new>).
Do not open a public issue for it.

## What is in scope

The plugin's code: the `agent-keepalive/` folder, which runs inside Claude
Code. The repository's build and release files (the workflows, the hooks and
the scripts) are in scope too, when they put the plugin's users at risk.

Claude Code itself, and the services it talks to, are not in scope: report
those to their owners.

## Supported versions

Only the latest release is supported. Installs follow the `stable` branch,
which moves to each release.
