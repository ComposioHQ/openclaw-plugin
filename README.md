# Composio for OpenClaw

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

Connect OpenClaw to [1,000+ apps](https://composio.dev/toolkits) through
[Composio's hosted MCP server](https://docs.composio.dev/docs/composio-connect).
Ask for the outcome; OpenClaw chooses the workflow, while Composio handles tool
discovery, live schemas, app connections, and execution.

## What you can do

- Read email, calendars, tickets, source control, CRM records, and cloud files.
- Create issues, messages, events, tasks, and other app records.
- Connect a missing app account without leaving the active task.

For example:

```text
List my open GitHub pull requests and the Linear issues linked to them.
Draft a summary of today's meetings, then ask before sending it to Slack.
Connect my Notion account and resume the database lookup after I authorize it.
```

## Install

```bash
openclaw plugins install clawhub:@composio/composio
openclaw gateway restart
```

The plugin requires OpenClaw 2026.11.10 or newer. It registers no prompt hook,
so it needs no conversation-access grant.

## Sign in

The plugin declares one MCP server, `composio`, at
`https://connect.composio.dev/mcp` with OAuth. OpenClaw owns the sign-in: it
registers itself with Composio, opens Composio's sign-in page, and keeps the
credential on the Gateway. The plugin never sees a token.

A Gateway administrator signs in from the plugin's page: open **Composio**
under **Plugins** and select **Sign in** under **Accounts**. To sign in from a
terminal, see OpenClaw's [MCP documentation](https://docs.openclaw.ai/cli/mcp).

Composio is one account for the whole Gateway. Once signed in, agents get
Composio's tools for finding tools, checking app connections, and running
actions. Apps you have not connected yet ask you to authorize them the first
time they are used.

## Upgrading from 0.1

Version 0.1 drove the local Composio CLI through a bundled skill and a prompt
hook. This version uses the hosted MCP server instead, so the Composio CLI is
no longer needed on the Gateway host. After updating, sign in as above. The
old conversation-access setting can be removed:

```bash
openclaw plugins update composio
openclaw config unset plugins.entries.composio.hooks.allowConversationAccess
openclaw gateway restart
```

## Inspect the installation

```bash
openclaw plugins inspect composio --runtime --json
```

The inspection should report the plugin as loaded, no hooks, and the
`composio` MCP server.

## Development

```bash
npm install --global openclaw@2026.11.10
scripts/verify.sh
```

The package has no dependencies; OpenClaw is needed only to test it.
`scripts/verify.sh` runs the repository contracts, then installs the exact
`npm pack` artifact into an isolated OpenClaw home and checks that the plugin
loads with the declared MCP server and no hooks.

## Release

`package.json` is the release-version source; `openclaw.plugin.json` must
match it. Pull requests fail when packaged files change without a higher
version, and they run ClawHub's runtime validator and a publish dry-run.

A version bump merged to `main` publishes to ClawHub and creates a matching
GitHub release. A manual dispatch from `main` is available for release
recovery with an explicit changelog.

## License

MIT. See [LICENSE](./LICENSE).
