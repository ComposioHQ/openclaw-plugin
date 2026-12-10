# Toolkit plugins

Composio publishes one ClawHub plugin per toolkit, `@composio/<toolkit slug>`, so OpenClaw users can add a single app. A plugin has no code: it declares one MCP server, Composio's hosted endpoint for that toolkit, `https://connect.composio.dev/mcp/<slug>`, which the user signs in to with OAuth.

A toolkit is in the catalog for one of two reasons:

- **managed:** Composio manages the toolkit's OAuth app, so the user connects their own account without setting anything up.
- **instant:** Composio can run the toolkit's Instant tools on its own provider account, paid from the user's Composio credits. The user can still connect their own account for the other tools or their own plan, and it then takes over.

## Files

- **`catalog.json`:** one entry per published plugin: slug, display name, access type, ClawHub category, Composio's description of the toolkit, and the trademark owner when the plugin's NOTICE should name one.
- **`excluded.json`:** toolkits that qualify but are not published, each with the reason.
- **`icons/`:** each toolkit's logo as Composio serves it (`<slug>.svg`) and the 512 px icon rendered from it (`<slug>.png`).
- **`examples/`:** two plugins exactly as they are published, apart from the placeholder version 0.0.0: [Gmail](examples/gmail/), a managed toolkit, and [Tavily](examples/tavily/), an Instant one. They are never published.

Apart from the examples, plugin folders are not committed. `scripts/toolkit_plugins.py build` renders them, and versions come from ClawHub: a plugin whose rendered files differ from its latest published version gets the next patch version, and a new plugin starts at 0.1.0.

## Change plugins

Edit the catalog, or the templates in `scripts/toolkit_plugins.py`, then run `python3 scripts/toolkit_plugins.py examples` to update the examples and `npm test`. A test fails when the examples differ from what the templates render, so a template change shows up in the pull request's diff. On the pull request, the Toolkit plugins check lists the plugins a merge would publish, with a sample README diff, and runs ClawHub's validator on each of them.

To see the result locally:

```bash
python3 scripts/toolkit_plugins.py build --out build/toolkit-plugins
```

## Add toolkits

1. Run `python3 scripts/toolkit_plugins.py sync`. It downloads Composio's toolkit data from `https://docs.composio.dev/data/toolkits.json`, which is rebuilt every few hours, and adds every toolkit with managed auth or Instant access that is not in the catalog or `excluded.json`. Review each new entry's name, category and description.
2. Fetch the logo of every toolkit that has no icon yet. The logo script needs Inkscape and Pillow; its docstring shows how to run it in a container.

   ```bash
   python3 scripts/fetch_toolkit_logo.py
   ```

## Publishing

On every push to `main` that changes the catalog, icons, templates or LICENSE, and once a day, the Toolkit plugins workflow builds the plugins that differ from ClawHub. The publish job uploads them in the `clawhub` environment, 16 at a time, without waiting for ClawHub's security scan. A verify job then polls ClawHub until each uploaded version is live, and fails after an hour for any that isn't, with ClawHub's moderation status for each. Runs that publish never overlap, so a run can't re-upload a version that is still being scanned. A failed or partial run is completed by the next run or by a manual dispatch from `main`.
