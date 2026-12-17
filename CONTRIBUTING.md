# Contributing

`README.md` ships to ClawHub with the plugin, so notes for maintainers live here.

## Development

```bash
npm install --global openclaw@2026.11.10
scripts/verify.sh
```

The package has no dependencies; OpenClaw is needed only to test it.
`scripts/verify.sh` runs the repository contracts, then installs the exact
`npm pack` artifact into an isolated OpenClaw home and checks that the plugin
loads with the declared MCP server and no hooks.

## Control UI

The browser module and stylesheet in `dist/control-ui/` are plain source files,
served directly by OpenClaw without a build step. Keep images local to this
asset directory. The Composio mark comes from `assets/icon.png` and the app
marks from `toolkits/icons/`. Run `npm test` to check registration, status
refreshes and the package inventory. To check the page manually, install the
packed plugin on a test Gateway and open **Pages → Composio**. Verify
that **Open account settings** reaches the native Accounts section.

## Release

`package.json` is the release-version source; `openclaw.plugin.json` must
match it. Pull requests fail when packaged files change without a higher
version, and they run ClawHub's runtime validator and a publish dry-run. A
version bump merged to `main` publishes that version to ClawHub.

## Toolkit plugins

`toolkits/` holds the catalog and logos for Composio's per-toolkit ClawHub
plugins, such as `@composio/gmail`, which CI builds and publishes. See
[toolkits/README.md](toolkits/README.md) for how to change, add and publish
them.
