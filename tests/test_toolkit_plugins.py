from __future__ import annotations

import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "scripts"))

import toolkit_plugins  # noqa: E402


def rendered(toolkit: toolkit_plugins.Toolkit, version: str = "1.2.3") -> dict[str, bytes]:
    return toolkit_plugins.rendered_files(toolkit, version)


def rendered_json(toolkit: toolkit_plugins.Toolkit, path: str) -> dict[str, Any]:
    return json.loads(rendered(toolkit)[path])


class CatalogTests(unittest.TestCase):
    def test_catalog_and_icons_pass_the_check(self) -> None:
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            result = toolkit_plugins.check()
        self.assertEqual(result, 0, stderr.getvalue())

    def test_committed_examples_are_what_the_templates_render(self) -> None:
        expected = toolkit_plugins.example_files()
        committed = {
            path.relative_to(toolkit_plugins.EXAMPLES): path.read_bytes()
            for path in toolkit_plugins.EXAMPLES.rglob("*")
            if path.is_file()
        }
        fix = "run: python3 scripts/toolkit_plugins.py examples"
        self.assertEqual(sorted(committed), sorted(expected), fix)
        for path, content in expected.items():
            with self.subTest(path=str(path)):
                self.assertEqual(committed[path], content, fix)

    def test_each_plugin_serves_its_own_toolkit_from_composio(self) -> None:
        for toolkit in toolkit_plugins.load_catalog():
            with self.subTest(slug=toolkit.slug):
                manifest = rendered_json(toolkit, "openclaw.plugin.json")
                package = rendered_json(toolkit, "package.json")
                plugin_id = "composio-" + toolkit.slug.replace("_", "-")
                self.assertEqual(package["name"], f"@composio/{toolkit.slug}")
                self.assertEqual(package["version"], "1.2.3")
                self.assertEqual(manifest["id"], plugin_id)
                self.assertEqual(manifest["name"], f"{toolkit.name} (powered by Composio)")
                self.assertEqual(manifest["version"], "1.2.3")
                self.assertEqual(list(manifest["mcpServers"]), [plugin_id])
                server = manifest["mcpServers"][plugin_id]
                self.assertEqual(server["url"], f"https://connect.composio.dev/mcp/{toolkit.slug}")
                self.assertEqual(server["auth"], "oauth")
                self.assertEqual(server["transport"], "streamable-http")
                bundle = rendered_json(toolkit, ".mcp.json")["mcpServers"][plugin_id]
                self.assertEqual(bundle["url"], server["url"])

    def test_instant_plugins_offer_instant_and_the_users_own_account(self) -> None:
        for toolkit in toolkit_plugins.load_catalog():
            readme = rendered(toolkit)["README.md"].decode("utf-8")
            with self.subTest(slug=toolkit.slug):
                self.assertIn(f"connect your {toolkit.name} account", readme)
                if toolkit.access == "instant":
                    self.assertIn(f"there is no {toolkit.name} account or API key to set up", readme)
                    self.assertIn("Composio credits", readme)
                else:
                    self.assertNotIn("credits", readme)

    def test_each_plugin_manifest_includes_its_catalog_description_and_name(self) -> None:
        for toolkit in toolkit_plugins.load_catalog():
            with self.subTest(slug=toolkit.slug):
                expected_lead = toolkit_plugins.first_sentence(toolkit.about)
                manifest_desc = rendered_json(toolkit, "openclaw.plugin.json")["description"]
                package_desc = rendered_json(toolkit, "package.json")["description"]
                claude_desc = rendered_json(toolkit, ".claude-plugin/plugin.json")["description"]
                self.assertEqual(manifest_desc, package_desc)
                self.assertEqual(manifest_desc, claude_desc)
                self.assertTrue(manifest_desc.startswith(expected_lead), manifest_desc)
                self.assertIn(toolkit.name, manifest_desc)
                self.assertIn("Composio", manifest_desc)
                self.assertIn("OpenClaw", manifest_desc)
                # Multi-sentence catalog entries stay concise in manifests while keeping full text in README.
                if expected_lead != toolkit.about:
                    self.assertNotIn(toolkit.about, manifest_desc)
                    self.assertIn(toolkit.about, rendered(toolkit)["README.md"].decode("utf-8"))

    def test_first_sentence_and_summary_handle_domains_abbreviations_and_braces(self) -> None:
        self.assertEqual(
            toolkit_plugins.first_sentence("PDF.co handles files, e.g. invoices. Extra details follow."),
            "PDF.co handles files, e.g. invoices.",
        )
        self.assertEqual(
            toolkit_plugins.first_sentence("akta.pro provides data, i.e. signals. Second paragraph."),
            "akta.pro provides data, i.e. signals.",
        )
        custom = toolkit_plugins.Toolkit(
            slug="demo",
            name="Demo",
            access="managed",
            category="tools",
            about="Run templates like {foo} cleanly. Extra details.",
            trademark_owner=None,
        )
        self.assertTrue(custom.copy.summary.startswith("Run templates like {foo} cleanly."))
        self.assertIn("Demo", custom.copy.summary)


class ReleaseTests(unittest.TestCase):
    toolkit = toolkit_plugins.load_catalog()[0]

    def test_an_unpublished_plugin_starts_at_the_first_version(self) -> None:
        release = toolkit_plugins.release_for(self.toolkit, None)
        self.assertEqual((release.live_version, release.version), (None, "0.1.0"))

    def test_a_plugin_clawhub_already_has_is_not_released_again(self) -> None:
        live = toolkit_plugins.sha256s(rendered(self.toolkit, "0.4.2"))
        self.assertIsNone(toolkit_plugins.release_for(self.toolkit, ("0.4.2", live)))

    def test_a_changed_plugin_gets_the_next_patch_version(self) -> None:
        live = toolkit_plugins.sha256s(rendered(self.toolkit, "0.4.2"))
        live["README.md"] = "0" * 64
        release = toolkit_plugins.release_for(self.toolkit, ("0.4.2", live))
        self.assertEqual((release.live_version, release.version), ("0.4.2", "0.4.3"))

    def test_summary_markdown_diffs_changed_manifest_when_readme_is_unchanged(self) -> None:
        release = toolkit_plugins.Release(self.toolkit, "0.1.0")
        live_files = rendered(self.toolkit, "0.1.0")
        old_manifest = json.loads(live_files["openclaw.plugin.json"])
        old_manifest["description"] = "Old boilerplate description."
        published = {
            "README.md": live_files["README.md"].decode("utf-8"),
            "openclaw.plugin.json": toolkit_plugins.json_text(old_manifest),
        }

        summary = toolkit_plugins.summary_markdown(
            [release],
            1,
            fetch_text=lambda _pkg, _ver, path: published[path],
        )

        self.assertIn("openclaw.plugin.json", summary)
        self.assertIn("-  \"description\": \"Old boilerplate description.\",", summary)
        self.assertIn(f"+  \"description\": \"{self.toolkit.copy.summary}\",", summary)


class SyncTests(unittest.TestCase):
    def test_sync_adds_new_managed_and_instant_toolkits_only(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            catalog, excluded = root / "catalog.json", root / "excluded.json"
            catalog.write_text(
                json.dumps(
                    [{"slug": "gmail", "name": "Gmail", "access": "managed", "category": "inbox-collaboration",
                      "about": "Email."}]
                ),
                encoding="utf-8",
            )
            excluded.write_text(json.dumps([{"slug": "notion", "reason": "OpenClaw has one."}]), encoding="utf-8")
            toolkits = [
                {"slug": "gmail", "name": "Gmail", "category": "email", "description": "Email",
                 "composioManagedAuthSchemes": ["OAUTH2"]},
                {"slug": "notion", "name": "Notion", "category": "documents", "description": "Docs",
                 "composioManagedAuthSchemes": ["OAUTH2"]},
                {"slug": "tavily", "name": "Tavily", "category": "web search & research",
                 "description": "Search the web", "instant": {"supported": True}},
                {"slug": "pipedrive", "name": "Pipedrive", "category": "crm", "description": "CRM.",
                 "managedAuth": True},
                {"slug": "weatherbit", "name": "Weatherbit", "category": "places & weather",
                 "description": "Weather."},
            ]

            with contextlib.redirect_stdout(io.StringIO()):
                toolkit_plugins.sync(toolkits, catalog, excluded)

            entries = {entry["slug"]: entry for entry in json.loads(catalog.read_text(encoding="utf-8"))}
            self.assertEqual(sorted(entries), ["gmail", "pipedrive", "tavily"])
            self.assertEqual(entries["gmail"]["about"], "Email.")
            self.assertEqual(entries["tavily"]["access"], "instant")
            self.assertEqual(entries["tavily"]["category"], "research")
            self.assertEqual(entries["tavily"]["about"], "Search the web.")
            self.assertEqual(entries["pipedrive"]["access"], "managed")


if __name__ == "__main__":
    unittest.main()
