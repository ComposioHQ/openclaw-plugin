# Contributing

`README.md` ships to ClawHub with the plugin, so notes for maintainers live here.

## Development

```bash
npm ci
npm install --global openclaw@2026.11.10
scripts/verify.sh
```

The package has no runtime dependencies; `typescript` and `@types/node` are
devDependencies used to build and typecheck the Control UI, and OpenClaw is
needed only to run the install smoke test. `scripts/verify.sh` runs the
repository and Control UI tests, then installs the exact `npm pack` artifact
into an isolated OpenClaw home and checks that the plugin loads with the
declared MCP server and no hooks.

## Control UI

The Control UI source lives in `src/control-ui/` as TypeScript and CSS.
`npm run build` compiles `src/control-ui/*.ts` with TypeScript 7, copies
`src/control-ui/index.css`, and generates `dist/control-ui/logos.js` from
`assets/icon.png` and `toolkits/icons/*.svg`. `dist/` is build output and is
rebuilt automatically on `npm test` and `npm pack`.

Run `npm run typecheck` to check types and `npm test` to build and run both
repository and Control UI tests. To check the page manually, install the packed
plugin on a test Gateway and open **Pages → Composio**. Verify that **Open
account settings** reaches the native Accounts section.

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
