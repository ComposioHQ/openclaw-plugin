// The plugin's only capability is the MCP server declared in openclaw.plugin.json.
// OpenClaw requires an npm plugin package to name a code entry, so this one registers nothing.
export default {
  id: "composio",
  name: "Composio",
  description: "Connect OpenClaw to 1,000+ apps through Composio's hosted MCP server.",
  register() {},
};
