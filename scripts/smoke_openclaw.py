#!/usr/bin/env python3
"""Install the packed plugin into an isolated OpenClaw and check what it registers.

Needs `openclaw` on PATH, or pass --openclaw.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[1]


def run(command: list[str], *, cwd: Path, env: dict[str, str]) -> str:
    completed = subprocess.run(
        command,
        cwd=cwd,
        env=env,
        check=False,
        capture_output=True,
        text=True,
        timeout=180,
    )
    if completed.returncode != 0:
        raise AssertionError(
            f"{' '.join(command)} exited {completed.returncode}\n"
            f"{completed.stdout}\n{completed.stderr}"
        )
    return completed.stdout


def isolated_environment(home: Path) -> dict[str, str]:
    env = os.environ.copy()
    env["HOME"] = str(home)
    env["NO_COLOR"] = "1"
    env["npm_config_audit"] = "false"
    env["npm_config_fund"] = "false"
    env["npm_config_offline"] = "true"
    env["npm_config_update_notifier"] = "false"
    for key in (
        "OPENCLAW_CONFIG_PATH",
        "OPENCLAW_HOME",
        "OPENCLAW_PROFILE",
        "OPENCLAW_STATE_DIR",
    ):
        env.pop(key, None)
    return env


def pack(destination: Path, env: dict[str, str]) -> Path:
    payload = json.loads(
        run(
            ["npm", "pack", "--pack-destination", str(destination), "--json"],
            cwd=REPO_ROOT,
            env=env,
        )
    )
    # npm 12 keys the output by package name; earlier versions print a list.
    entry = payload[0] if isinstance(payload, list) else next(iter(payload.values()))
    archive = destination / entry["filename"]
    if not archive.is_file():
        raise AssertionError(f"npm pack did not create {archive}")
    return archive


def check_installed_plugin(openclaw: str, root: Path) -> None:
    home, workspace, packs = root / "home", root / "workspace", root / "packs"
    for directory in (home, workspace, packs):
        directory.mkdir()
    env = isolated_environment(home)

    archive = pack(packs, env)
    run(
        [openclaw, "plugins", "install", f"npm-pack:{archive}", "--force", "--accept-capabilities"],
        cwd=workspace,
        env=env,
    )
    inspection = json.loads(
        run(
            [openclaw, "plugins", "inspect", "composio", "--runtime", "--json"],
            cwd=workspace,
            env=env,
        )
    )

    plugin = inspection["plugin"]
    if plugin["status"] != "loaded" or not plugin["enabled"]:
        raise AssertionError(f"plugin did not load: {plugin!r}")
    if plugin["hookCount"] != 0:
        raise AssertionError(f"plugin registered hooks: {plugin['hookCount']}")
    declared = json.loads((REPO_ROOT / "openclaw.plugin.json").read_text(encoding="utf-8"))
    if plugin.get("mcpServers") != declared["mcpServers"]:
        raise AssertionError(
            f"installed MCP servers {plugin.get('mcpServers')!r} differ from the manifest"
        )
    if inspection["install"]["acceptedSurface"].get("mcpServers") != ["composio"]:
        raise AssertionError(f"install did not accept the MCP server: {inspection['install']!r}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--openclaw", default="openclaw")
    args = parser.parse_args()
    openclaw = shutil.which(args.openclaw)
    if not openclaw:
        parser.error(f"cannot find {args.openclaw}; put openclaw on PATH or pass --openclaw")

    with tempfile.TemporaryDirectory(prefix="composio-openclaw-smoke-") as root:
        # Commands run from a temporary workspace, so a relative path must be made absolute first.
        check_installed_plugin(str(Path(openclaw).resolve()), Path(root))
    print("OpenClaw installed the plugin with the hosted Composio MCP server and no hooks.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
