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
```

A running Gateway loads the plugin as soon as it is installed; otherwise it
loads at the next start. The plugin requires OpenClaw 2026.11.10 or newer. It
registers no prompt hook, so it needs no conversation-access grant.

## Sign in

The plugin declares one MCP server, `composio`, at
`https://connect.composio.dev/mcp` with OAuth. OpenClaw owns the sign-in: it
registers itself with Composio, opens Composio's sign-in page, and keeps the
credential on the Gateway. The plugin never sees a token.

A Gateway administrator signs in from the plugin's page: open **Composio**
under **Plugins** and select **Sign in** under **Accounts**. OpenClaw allows
this sign-in only from Settings opened on the Gateway's own machine or over
HTTPS. `openclaw mcp login` covers only servers in `mcp.servers`, not a
plugin's server.

Composio is one account for the whole Gateway. Once signed in, agents get
Composio's tools for finding tools, checking app connections, and running
actions. Apps you have not connected yet ask you to authorize them the first
time they are used.

## Composio in the Control UI

Open **Pages → Composio** in OpenClaw to check the Gateway's sign-in
status, find example requests, or browse Composio's toolkits. **Open account
settings** takes you to the built-in plugin settings, where an administrator
can sign in or out. A Composio sign-in does not mean every app is connected.

## Upgrading from 0.1

Version 0.1 drove the local Composio CLI through a bundled skill and a prompt
hook. This version uses the hosted MCP server instead, so the Composio CLI is
no longer needed on the Gateway host. After updating, sign in as above. The
old conversation-access setting can be removed:

```bash
openclaw plugins update composio
openclaw config unset plugins.entries.composio.hooks.allowConversationAccess
```

## Inspect the installation

```bash
openclaw plugins inspect composio --runtime --json
```

The inspection should report the plugin as loaded, no hooks, and the
`composio` MCP server.

## License

MIT. See [LICENSE](./LICENSE).
