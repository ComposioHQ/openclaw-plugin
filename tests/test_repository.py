from __future__ import annotations

import json
import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[1]
WORKFLOWS = REPO_ROOT / ".github" / "workflows"
HOSTED_MCP_URL = "https://connect.composio.dev/mcp"


def package_manifest() -> dict[str, object]:
    return json.loads((REPO_ROOT / "package.json").read_text(encoding="utf-8"))


def openclaw_manifest() -> dict[str, object]:
    return json.loads(
        (REPO_ROOT / "openclaw.plugin.json").read_text(encoding="utf-8")
    )


def packed_entry(output: str) -> dict[str, object]:
    # npm 12 keys `npm pack --json` output by package name; earlier versions print a list.
    payload = json.loads(output)
    return payload[0] if isinstance(payload, list) else next(iter(payload.values()))


class RepositoryBoundaryTests(unittest.TestCase):
    def test_plugin_declares_the_hosted_mcp_server(self) -> None:
        manifest = openclaw_manifest()
        server = manifest["mcpServers"]["composio"]

        self.assertEqual(manifest["id"], "composio")
        self.assertEqual(list(manifest["mcpServers"]), ["composio"])
        self.assertEqual(server["url"], HOSTED_MCP_URL)
        self.assertEqual(server["auth"], "oauth")
        self.assertEqual(server["transport"], "streamable-http")

    def test_overview_is_available_at_startup(self) -> None:
        manifest = openclaw_manifest()
        self.assertTrue(manifest["activation"]["onStartup"])
        self.assertEqual(manifest["controlUi"], {
            "entry": "dist/control-ui/index.js",
            "styles": ["dist/control-ui/index.css"],
        })

    def test_package_stays_a_clawhub_code_plugin(self) -> None:
        # ClawHub refuses a release whose family differs from the package's
        # earlier releases, and @composio/composio was published as a code plugin.
        package = package_manifest()
        publish = (WORKFLOWS / "plugin-publish.yml").read_text(encoding="utf-8")

        self.assertEqual(package["name"], "@composio/composio")
        self.assertEqual(package["openclaw"]["extensions"], ["./index.js"])
        self.assertIn("--family code-plugin", publish)
        self.assertNotIn("--family bundle-plugin", publish)

    def test_release_versions_match(self) -> None:
        self.assertEqual(package_manifest()["version"], openclaw_manifest()["version"])

    def test_license_is_mit(self) -> None:
        text = (REPO_ROOT / "LICENSE").read_text(encoding="utf-8")
        self.assertIn("Permission is hereby granted", text)
        self.assertIn("Copyright (c) 2026 Sampark Inc.", text)
        self.assertEqual(package_manifest()["license"], "MIT")

    def test_ci_uses_are_commit_pinned(self) -> None:
        uses = []
        for workflow in WORKFLOWS.glob("*.yml"):
            text = workflow.read_text(encoding="utf-8")
            uses.extend(re.findall(r"(?m)^\s*-?\s*uses:\s*([^\s]+)", text))
        self.assertTrue(uses)
        for use in uses:
            self.assertRegex(use.rsplit("@", 1)[-1], r"^[0-9a-f]{40}$", use)

    def test_workflows_run_only_locked_npm_tools(self) -> None:
        # npx resolves a tool's dependencies fresh on every run, so a compromised
        # transitive release would execute next to the publishing credential.
        for workflow in WORKFLOWS.glob("*.yml"):
            self.assertNotRegex(workflow.read_text(encoding="utf-8"), r"\bnpx\b", workflow.name)

    def test_version_bump_guard_covers_the_packaged_surface(self) -> None:
        script = (REPO_ROOT / "scripts" / "check-version-bump.sh").read_text(
            encoding="utf-8"
        )
        build_script = (REPO_ROOT / "scripts" / "build-control-ui.ts").read_text(
            encoding="utf-8"
        )
        inlined_icons = set(re.findall(r"toolkits/icons/[a-z0-9_-]+\.svg", build_script))
        self.assertTrue(inlined_icons)

        expected = {"package.json"}
        for path in package_manifest()["files"]:
            if path == "dist/control-ui":
                expected.update(
                    {
                        "src/control-ui/",
                        "tsconfig.control-ui.json",
                        "scripts/build-control-ui.ts",
                        *inlined_icons,
                    }
                )
            else:
                expected.add(path.split("/", 1)[0])

        for path in expected:
            self.assertIn(path, script)
        self.assertNotIn("dist/control-ui", script)

    def test_pack_contains_only_the_plugin(self) -> None:
        with tempfile.TemporaryDirectory() as cache:
            env = os.environ.copy()
            env["npm_config_cache"] = cache
            completed = subprocess.run(
                ["npm", "pack", "--dry-run", "--json"],
                cwd=REPO_ROOT,
                env=env,
                check=True,
                capture_output=True,
                text=True,
            )
        actual = {item["path"] for item in packed_entry(completed.stdout)["files"]}
        compiled_ui = {
            f"dist/control-ui/{path.stem}.js"
            for path in (REPO_ROOT / "src" / "control-ui").glob("*.ts")
            if not path.name.endswith(".d.ts")
        }
        self.assertIn("dist/control-ui/index.js", compiled_ui)
        self.assertEqual(
            actual,
            {
                "LICENSE",
                "README.md",
                "assets/icon.png",
                "index.js",
                "dist/control-ui/index.css",
                "dist/control-ui/logos.js",
                *compiled_ui,
                "openclaw.plugin.json",
                "package.json",
            },
        )


if __name__ == "__main__":
    unittest.main()
