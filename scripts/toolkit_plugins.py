#!/usr/bin/env python3
"""Build and publish Composio's per-toolkit ClawHub plugins from toolkits/catalog.json.

Each toolkit plugin is a code-free ClawHub bundle that declares one MCP server,
Composio's hosted endpoint scoped to that toolkit. Only the catalog and the
logos in toolkits/icons/ are committed; the plugin folders are rendered when
needed. A plugin's version comes from ClawHub: a plugin whose rendered files
differ from its latest published version gets the next patch version.

Subcommands:

  check                     check the catalog and icons
  examples                  rewrite the example plugins in toolkits/examples/
  sync [DATA]               add new toolkits from Composio's toolkit data to the catalog
  build --out DIR           render every plugin that differs from ClawHub into DIR
  validate --dir DIR ...    run ClawHub's validator on every plugin build wrote into DIR
  publish --dir DIR ...     upload every plugin build wrote into DIR, without waiting for ClawHub's scan
  verify ...                wait until every uploaded version is live on ClawHub
"""

from __future__ import annotations

import argparse
import difflib
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from functools import cache
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[1]
TOOLKITS = REPO_ROOT / "toolkits"
CATALOG = TOOLKITS / "catalog.json"
EXCLUDED = TOOLKITS / "excluded.json"
ICONS = TOOLKITS / "icons"
# Committed renderings of one managed and one Instant plugin, so readers can see what is published.
EXAMPLES = TOOLKITS / "examples"
EXAMPLE_SLUGS = ("gmail", "tavily")
# Real versions come from ClawHub; the examples carry a placeholder and are never published.
EXAMPLE_VERSION = "0.0.0"
LICENSE = REPO_ROOT / "LICENSE"

PACKAGE_SCOPE = "@composio"
MCP_BASE_URL = "https://connect.composio.dev/mcp"
LOGO_BASE_URL = "https://logos.composio.dev/api"
REPOSITORY = "ComposioHQ/openclaw-plugin"
CLAWHUB_PACKAGES_API = "https://clawhub.ai/api/v1/packages"
# Composio's docs rebuild this from the toolkit catalog every few hours; it has descriptions,
# managed-auth schemes and Instant support for every toolkit.
COMPOSIO_TOOLKITS_URL = "https://docs.composio.dev/data/toolkits.json"
SLUG_PATTERN = re.compile(r"[a-z0-9]+(?:_[a-z0-9]+)*")
FIRST_VERSION = "0.1.0"
# ClawHub validations run this many at a time; each starts its own Plugin Inspector.
VALIDATE_CONCURRENCY = 4
# Uploads take seconds, so publishing runs more at once; ClawHub scans each upload afterwards.
PUBLISH_CONCURRENCY = 16
# ClawHub lookups run this many at a time; ClawHub resets connections under heavier load.
LOOKUP_CONCURRENCY = 8
# A lookup that fails with a connection error, 429 or 5xx is retried after 1, 2 and 4 seconds.
LOOKUP_RETRY_DELAYS = (1, 2, 4)

# ClawHub categories seen on published packages. Add one here once ClawHub accepts it.
CLAWHUB_CATEGORIES = frozenset(
    {
        "agent-runtimes",
        "automation",
        "creative",
        "data-analytics",
        "developer-tools",
        "documents-files",
        "finance-payments",
        "inbox-collaboration",
        "infrastructure",
        "integrations",
        "media",
        "other",
        "productivity",
        "research",
        "sales-marketing",
        "scheduling",
        "tools",
        "web",
    }
)

# ClawHub category for each Composio category, for toolkits the catalog has not placed yet.
CLAWHUB_CATEGORY = {
    "accounting": "finance-payments",
    "ads & conversion": "sales-marketing",
    "ai agents": "productivity",
    "ai assistants": "research",
    "ai content generation": "media",
    "ai meeting assistants": "productivity",
    "ai sales tools": "sales-marketing",
    "ai web scraping": "web",
    "analytics": "data-analytics",
    "app builder": "developer-tools",
    "artificial intelligence": "research",
    "audio & speech": "media",
    "bookmark managers": "productivity",
    "business intelligence": "data-analytics",
    "calendar": "scheduling",
    "communication": "inbox-collaboration",
    "company data": "sales-marketing",
    "crm": "sales-marketing",
    "customer support": "inbox-collaboration",
    "databases": "data-analytics",
    "developer tools": "developer-tools",
    "documents": "documents-files",
    "documents & ocr": "documents-files",
    "ecommerce": "finance-payments",
    "education": "productivity",
    "email": "inbox-collaboration",
    "email newsletters": "sales-marketing",
    "event management": "scheduling",
    "file management & storage": "documents-files",
    "forms & surveys": "productivity",
    "fundraising": "finance-payments",
    "hr talent & recruitment": "other",
    "human resources": "other",
    "images & design": "media",
    "legal & public records": "research",
    "lifestyle & entertainment": "other",
    "market data": "data-analytics",
    "marketing": "sales-marketing",
    "marketing automation": "sales-marketing",
    "media generation": "media",
    "notifications": "inbox-collaboration",
    "people & contact data": "sales-marketing",
    "phone & sms": "inbox-collaboration",
    "places & weather": "web",
    "product management": "productivity",
    "productivity": "productivity",
    "project management": "productivity",
    "proposal & invoice management": "finance-payments",
    "reviews": "data-analytics",
    "sales & crm": "sales-marketing",
    "scheduling & booking": "scheduling",
    "security & identity tools": "developer-tools",
    "seo & ai visibility": "sales-marketing",
    "server monitoring": "infrastructure",
    "signatures": "documents-files",
    "social & creator data": "data-analytics",
    "social media accounts": "sales-marketing",
    "spreadsheets": "documents-files",
    "task management": "productivity",
    "team chat": "inbox-collaboration",
    "team collaboration": "productivity",
    "time tracking software": "productivity",
    "url shortener": "sales-marketing",
    "video & audio": "media",
    "video conferencing": "scheduling",
    "web scraping & browser": "web",
    "web search & research": "research",
}


@dataclass(frozen=True)
class AccessCopy:
    """What a plugin tells its user, by how the toolkit is reached. Each text formats {name} and {about}."""

    summary: str
    server_description: str
    pitch: str
    first_use: str


# managed: the user connects their own account through Composio's managed OAuth.
# instant: Composio can run the toolkit's Instant tools on its own provider account, billed to the user's
#   credits; the user can still connect their own account, which then takes over.
ACCESS_COPY = {
    "managed": AccessCopy(
        summary="{about} Sign in with Composio to connect {name} in OpenClaw.",
        server_description="Sign in to Composio, then connect your {name} account the first time an agent needs it.",
        pitch=(
            "Composio handles the {name} sign-in and keeps the connection, so there is no developer app, "
            "API key or token to set up."
        ),
        first_use=(
            "Ask your agent to do something in {name}. The first time, Composio gives you a link to connect "
            "your {name} account."
        ),
    ),
    "instant": AccessCopy(
        summary="{about} Use {name} in OpenClaw with Composio Instant, or connect your own account.",
        server_description="Sign in to Composio to use {name} with Instant or your own {name} account.",
        pitch=(
            "Start right away with Composio Instant: the {name} tools it supports run on Composio's account, so "
            "there is no {name} account or API key to set up. Instant calls are paid from your Composio credits "
            "at {name}'s own prices, with no markup, and new Composio accounts include free starter credit.\n\n"
            "To use the {name} tools Instant doesn't cover, or your own {name} plan, connect your {name} account "
            "in Composio. Your agent then uses your account, and {name} bills you as usual."
        ),
        first_use=(
            "Ask your agent to use {name}. Instant tools work right away; for the others, Composio gives you a "
            "link to connect your {name} account."
        ),
    ),
}


@dataclass(frozen=True)
class Toolkit:
    """One catalog entry: a Composio toolkit published as its own ClawHub plugin."""

    slug: str
    name: str
    access: str
    category: str
    about: str
    trademark_owner: str | None

    @property
    def package(self) -> str:
        return f"{PACKAGE_SCOPE}/{self.slug}"

    @property
    def plugin_id(self) -> str:
        return "composio-" + self.slug.replace("_", "-")

    @property
    def display_name(self) -> str:
        return f"{self.name} (powered by Composio)"

    @property
    def mcp_url(self) -> str:
        return f"{MCP_BASE_URL}/{self.slug}"

    @property
    def logo_url(self) -> str:
        return logo_url(self.slug)

    @property
    def copy(self) -> AccessCopy:
        """This toolkit's copy, with its name and summary filled in."""
        template = ACCESS_COPY[self.access]
        about = first_sentence(self.about)
        return AccessCopy(
            **{
                field: getattr(template, field).format(name=self.name, about=about)
                for field in AccessCopy.__dataclass_fields__
            }
        )


@dataclass(frozen=True)
class Release:
    """A plugin whose rendered files differ from ClawHub's latest version, or that ClawHub doesn't have."""

    toolkit: Toolkit
    live_version: str | None

    @property
    def version(self) -> str:
        return FIRST_VERSION if self.live_version is None else next_patch(self.live_version)


@dataclass(frozen=True)
class BuiltPlugin:
    """A plugin folder build wrote, described by its own manifests."""

    folder: Path
    package: str
    version: str
    display_name: str
    categories: list[str]


def logo_url(slug: str) -> str:
    return f"{LOGO_BASE_URL}/{slug}"


def read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def toolkit_from_entry(entry: dict[str, str]) -> Toolkit:
    return Toolkit(
        slug=entry["slug"],
        name=entry["name"],
        access=entry["access"],
        category=entry["category"],
        about=entry["about"],
        trademark_owner=entry.get("trademarkOwner"),
    )


def load_entries(path: Path = CATALOG) -> list[dict[str, str]]:
    return read_json(path)


def load_catalog() -> list[Toolkit]:
    return [toolkit_from_entry(entry) for entry in load_entries()]


def load_excluded(path: Path = EXCLUDED) -> dict[str, str]:
    return {entry["slug"]: entry["reason"] for entry in read_json(path)}


@cache
def license_text() -> str:
    return LICENSE.read_text(encoding="utf-8")


def json_text(value: object) -> str:
    return json.dumps(value, indent=2, ensure_ascii=False) + "\n"


def readme(toolkit: Toolkit) -> str:
    return f"""# {toolkit.display_name}

{toolkit.about}

{toolkit.copy.pitch}

## Get started

1. Install the plugin:

   ```bash
   openclaw plugins install clawhub:{toolkit.package}
   ```

2. In OpenClaw, open **{toolkit.display_name}** under **Plugins** and select **Sign in** under **Accounts** to sign in to Composio.
3. {toolkit.copy.first_use}

## Details

- Package: `{toolkit.package}`
- Plugin and MCP server ID: `{toolkit.plugin_id}`
- MCP server: `{toolkit.mcp_url}` (Streamable HTTP, OAuth)
- Source: [{REPOSITORY}](https://github.com/{REPOSITORY})

The {toolkit.name} logo belongs to its owner; see [NOTICE](NOTICE).
"""


def notice(toolkit: Toolkit) -> str:
    owner = toolkit.trademark_owner or "its respective owner"
    endorser = toolkit.trademark_owner or "its owner"
    return (
        f"assets/icon.source.svg is the {toolkit.name} logo as served by Composio at {toolkit.logo_url}, "
        f"and assets/icon.png is rendered from it. {toolkit.name} is a trademark of {owner}. The MIT "
        "license in LICENSE covers this plugin's manifests and documentation, not the logo or marks, "
        f"and no endorsement by {endorser} is implied.\n\n"
        f"Composio's hosted service and {toolkit.name} are subject to their own terms.\n"
    )


def rendered_files(toolkit: Toolkit, version: str) -> dict[str, bytes]:
    """Every file of one plugin folder at a version, keyed by its path in the folder."""
    summary = toolkit.copy.summary
    # OpenClaw's manifest and the Claude-compatible .mcp.json describe the same server.
    server = {"url": toolkit.mcp_url, "description": toolkit.copy.server_description, "auth": "oauth"}
    texts = {
        "openclaw.plugin.json": json_text(
            {
                "id": toolkit.plugin_id,
                "name": toolkit.display_name,
                "version": version,
                "description": summary,
                "homepage": "https://composio.dev/",
                "privacyPolicyUrl": "https://composio.dev/privacy",
                "termsOfServiceUrl": "https://composio.dev/terms",
                "categories": [toolkit.category],
                "configSchema": {"type": "object", "additionalProperties": False, "properties": {}},
                "mcpServers": {toolkit.plugin_id: {**server, "transport": "streamable-http"}},
            }
        ),
        ".mcp.json": json_text({"mcpServers": {toolkit.plugin_id: {**server, "type": "http"}}}),
        ".claude-plugin/plugin.json": json_text(
            {"name": toolkit.plugin_id, "version": version, "description": summary, "mcpServers": "./.mcp.json"}
        ),
        "package.json": json_text(
            {
                "name": toolkit.package,
                "version": version,
                "description": summary,
                "license": "MIT",
                "repository": {"type": "git", "url": f"git+https://github.com/{REPOSITORY}.git", "directory": "toolkits"},
            }
        ),
        "README.md": readme(toolkit),
        "NOTICE": notice(toolkit),
        "LICENSE": license_text(),
    }
    files = {path: text.encode("utf-8") for path, text in texts.items()}
    files["assets/icon.png"] = (ICONS / f"{toolkit.slug}.png").read_bytes()
    files["assets/icon.source.svg"] = (ICONS / f"{toolkit.slug}.svg").read_bytes()
    return files


def catalog_problems(catalog: list[Toolkit], excluded: dict[str, str]) -> list[str]:
    problems = []
    slugs = [toolkit.slug for toolkit in catalog]
    if slugs != sorted(slugs):
        problems.append("catalog.json is not sorted by slug")
    if len(slugs) != len(set(slugs)):
        problems.append("catalog.json lists a slug twice")
    for toolkit in catalog:
        if not SLUG_PATTERN.fullmatch(toolkit.slug):
            problems.append(f"{toolkit.slug}: not a lowercase toolkit slug")
        if toolkit.slug in excluded:
            problems.append(f"{toolkit.slug}: both published and excluded")
        if toolkit.access not in ACCESS_COPY:
            problems.append(f"{toolkit.slug}: access must be one of {', '.join(ACCESS_COPY)}")
        if toolkit.category not in CLAWHUB_CATEGORIES:
            problems.append(f"{toolkit.slug}: unknown ClawHub category {toolkit.category!r}")
        if not toolkit.about.strip():
            problems.append(f"{toolkit.slug}: about is empty")
        for suffix in (".png", ".svg"):
            if not (ICONS / f"{toolkit.slug}{suffix}").is_file():
                problems.append(f"{toolkit.slug}: missing toolkits/icons/{toolkit.slug}{suffix}")
    icon_slugs = {path.stem for path in ICONS.iterdir()} if ICONS.is_dir() else set()
    problems += [f"toolkits/icons/{slug}.*: no catalog entry" for slug in sorted(icon_slugs - set(slugs))]
    return problems


def example_files() -> dict[Path, bytes]:
    """Every file of the example plugins, keyed by its path under toolkits/examples/."""
    by_slug = {toolkit.slug: toolkit for toolkit in load_catalog()}
    return {
        Path(slug) / relative: content
        for slug in EXAMPLE_SLUGS
        for relative, content in rendered_files(by_slug[slug], EXAMPLE_VERSION).items()
    }


def write_files(root: Path, files: dict[Path, bytes] | dict[str, bytes]) -> None:
    for relative, content in files.items():
        path = root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)


def write_examples() -> int:
    """Make toolkits/examples/ exactly what the templates render, removing anything they no longer do."""
    shutil.rmtree(EXAMPLES, ignore_errors=True)
    write_files(EXAMPLES, example_files())
    return 0


def check(catalog: list[Toolkit] | None = None) -> int:
    """Print the catalog's problems; nonzero when there are any."""
    problems = catalog_problems(catalog if catalog is not None else load_catalog(), load_excluded())
    for problem in problems:
        print(problem, file=sys.stderr)
    return 1 if problems else 0


def sentence(text: str) -> str:
    """Composio's toolkit descriptions often stop without a full stop; the README needs one."""
    text = text.strip()
    return text if not text or text[-1] in ".!?" else text + "."


def first_sentence(text: str) -> str:
    """First sentence of a toolkit description, for compact plugin manifest summaries."""
    text = sentence(text)
    match = re.search(r"(?<!\be\.g)(?<!\bi\.e)[.!?](?:\s+|$)", text)
    return text[: match.start() + 1] if match else text


def composio_toolkits(data_path: Path | None) -> list[dict[str, Any]]:
    """Composio's toolkit data, from a downloaded copy or else from the docs site."""
    if data_path is not None:
        return read_json(data_path)
    with urllib.request.urlopen(COMPOSIO_TOOLKITS_URL, timeout=120) as response:
        return json.load(response)


def sync(
    toolkits: list[dict[str, Any]], catalog_path: Path = CATALOG, excluded_path: Path = EXCLUDED
) -> int:
    """Add each Composio toolkit with managed auth or Instant access that the catalog lacks."""
    by_slug = {entry["slug"]: entry for entry in toolkits}
    entries = load_entries(catalog_path)
    cataloged = {entry["slug"] for entry in entries}
    known = cataloged | set(load_excluded(excluded_path))
    added = []
    for slug, entry in sorted(by_slug.items()):
        instant = bool((entry.get("instant") or {}).get("supported"))
        managed = bool(entry.get("managedAuth") or entry.get("composioManagedAuthSchemes"))
        if slug in known or not (instant or managed):
            continue
        entries.append(
            {
                "slug": slug,
                "name": entry["name"],
                "access": "managed" if managed else "instant",
                "category": CLAWHUB_CATEGORY.get(entry.get("category", ""), "other"),
                "about": sentence(entry.get("description", "")),
            }
        )
        added.append(slug)
    entries.sort(key=lambda entry: entry["slug"])
    catalog_path.write_text(json_text(entries), encoding="utf-8")
    print(f"Added {len(added)}: {', '.join(added) or 'none'}")
    gone = sorted(cataloged - set(by_slug))
    if gone:
        print(f"In the catalog but no longer in Composio's data: {', '.join(gone)}")
    return 0


def next_patch(version: str) -> str:
    major, minor, patch = (int(part) for part in version.split("."))
    return f"{major}.{minor}.{patch + 1}"


def clawhub_get(package: str, path: str = "", query: dict[str, str] | None = None) -> bytes | None:
    """GET a package's ClawHub API resource; None when it does not exist."""
    url = f"{CLAWHUB_PACKAGES_API}/{urllib.parse.quote(package, safe='')}{path}"
    if query:
        url += "?" + urllib.parse.urlencode(query)
    for delay in (*LOOKUP_RETRY_DELAYS, None):
        try:
            with urllib.request.urlopen(url, timeout=30) as response:
                return response.read()
        except urllib.error.HTTPError as error:
            if error.code == 404:
                return None
            if delay is None or (error.code != 429 and error.code < 500):
                raise
        except (urllib.error.URLError, ConnectionError, TimeoutError):
            if delay is None:
                raise
        time.sleep(delay)
    raise AssertionError("unreachable")


def latest_version(package: str) -> str | None:
    summary = clawhub_get(package)
    return None if summary is None else json.loads(summary)["package"]["latestVersion"]


def published_files(package: str) -> tuple[str, dict[str, str]] | None:
    """ClawHub's latest version of a package and each of its files' SHA-256, or None if unpublished."""
    version = latest_version(package)
    if version is None:
        return None
    files = json.loads(clawhub_get(package, f"/versions/{urllib.parse.quote(version)}"))["version"]["files"]
    return version, {file["path"]: file["sha256"] for file in files}


def sha256s(files: dict[str, bytes]) -> dict[str, str]:
    return {path: hashlib.sha256(content).hexdigest() for path, content in files.items()}


def release_for(toolkit: Toolkit, published: tuple[str, dict[str, str]] | None) -> Release | None:
    """The release a toolkit needs, or None when ClawHub already has exactly what it renders to."""
    if published is None:
        return Release(toolkit, None)
    live_version, live_hashes = published
    if sha256s(rendered_files(toolkit, live_version)) == live_hashes:
        return None
    return Release(toolkit, live_version)


def plan(catalog: list[Toolkit]) -> list[Release]:
    with ThreadPoolExecutor(max_workers=LOOKUP_CONCURRENCY) as pool:
        published = list(pool.map(published_files, (toolkit.package for toolkit in catalog)))
    releases = (release_for(toolkit, live) for toolkit, live in zip(catalog, published))
    return [release for release in releases if release is not None]


SAMPLE_DIFF_PATHS = (
    "README.md",
    "openclaw.plugin.json",
    "package.json",
    ".mcp.json",
    ".claude-plugin/plugin.json",
    "NOTICE",
    "LICENSE",
)


def published_text(package: str, version: str, path: str) -> str:
    return clawhub_get(package, "/file", {"path": path, "version": version}).decode("utf-8")


def summary_markdown(
    releases: list[Release],
    total: int,
    fetch_text: Callable[[str, str, str], str] = published_text,
) -> str:
    """What a merge would publish, with one changed-file diff as a sample of what changes."""
    new = [release for release in releases if release.live_version is None]
    updated = [release for release in releases if release.live_version is not None]
    lines = [
        "## Toolkit plugins",
        "",
        f"Merging publishes {len(releases)} of {total} plugins: {len(new)} new and {len(updated)} updated.",
    ]
    if releases:
        lines += ["", "<details><summary>Plugins to publish</summary>", "", "| Package | ClawHub now | Publishes |", "|---|---|---|"]
        lines += [
            f"| `{release.toolkit.package}` | {release.live_version or 'not published'} | {release.version} |"
            for release in releases
        ]
        lines += ["", "</details>"]
    if updated:
        sample = updated[0]
        assert sample.live_version is not None
        same_version_files = rendered_files(sample.toolkit, sample.live_version)
        next_version_files = rendered_files(sample.toolkit, sample.version)
        for path in SAMPLE_DIFF_PATHS:
            before = fetch_text(sample.toolkit.package, sample.live_version, path)
            if before == same_version_files[path].decode("utf-8"):
                continue
            after = next_version_files[path].decode("utf-8")
            diff = difflib.unified_diff(
                before.splitlines(keepends=True),
                after.splitlines(keepends=True),
                f"{sample.toolkit.package}@{sample.live_version}/{path}",
                f"{sample.toolkit.package}@{sample.version}/{path}",
            )
            lines += ["", f"Sample: `{path}` of `{sample.toolkit.package}`.", "", "```diff", "".join(diff).rstrip(), "```"]
            break
    return "\n".join(lines) + "\n"


def build(out: Path, summary: Path | None) -> int:
    """Render every plugin that differs from ClawHub into out, one folder each."""
    catalog = load_catalog()
    if check(catalog):
        return 1
    releases = plan(catalog)
    for release in releases:
        write_files(out / release.toolkit.slug, rendered_files(release.toolkit, release.version))
    report = summary_markdown(releases, len(catalog))
    if summary:
        with summary.open("a", encoding="utf-8") as handle:
            handle.write(report)
    # Lets a workflow skip validating or publishing when nothing changed.
    write_github_output("count", str(len(releases)))
    print(report)
    return 0


def write_github_output(name: str, value: str) -> None:
    """Set a step output when running in GitHub Actions."""
    if "GITHUB_OUTPUT" in os.environ:
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as handle:
            handle.write(f"{name}={value}\n")


def built_plugins(out: Path) -> list[BuiltPlugin]:
    plugins = []
    for folder in sorted(path for path in out.iterdir() if path.is_dir()):
        package, manifest = read_json(folder / "package.json"), read_json(folder / "openclaw.plugin.json")
        plugins.append(BuiltPlugin(folder, package["name"], package["version"], manifest["name"], manifest["categories"]))
    return plugins


def run_each(
    plugins: list[BuiltPlugin],
    command: Callable[[BuiltPlugin], list[str]],
    action: str,
    concurrency: int,
) -> list[BuiltPlugin]:
    """Run one ClawHub CLI command per plugin, a few at a time; return the plugins it failed for."""

    def run(plugin: BuiltPlugin) -> subprocess.CompletedProcess[str]:
        return subprocess.run(command(plugin), cwd=REPO_ROOT, capture_output=True, text=True)

    failed = []
    with ThreadPoolExecutor(max_workers=concurrency) as pool:
        for plugin, result in zip(plugins, pool.map(run, plugins)):
            print(f"::group::{action} {plugin.package} {plugin.version}")
            print(result.stdout + result.stderr)
            print("::endgroup::")
            if result.returncode != 0:
                failed.append(plugin)
                print(f"::error::{action} {plugin.package} {plugin.version} failed.")
    print(f"{action}: {len(plugins) - len(failed)} of {len(plugins)} succeeded.")
    return failed


def validate(args: argparse.Namespace) -> int:
    with tempfile.TemporaryDirectory() as reports:

        def command(plugin: BuiltPlugin) -> list[str]:
            return [
                args.clawhub, "package", "validate", str(plugin.folder),
                "--out", str(Path(reports) / plugin.folder.name),
                "--openclaw-version", args.openclaw_version,
                "--json",
            ]

        return 1 if run_each(built_plugins(args.dir), command, "Validate", VALIDATE_CONCURRENCY) else 0


def publish(args: argparse.Namespace) -> int:
    def command(plugin: BuiltPlugin) -> list[str]:
        publish_args = [
            args.clawhub, "package", "publish", str(plugin.folder),
            "--family", "bundle-plugin",
            "--name", plugin.package,
            "--display-name", plugin.display_name,
            "--owner", "composio",
            "--version", plugin.version,
            "--changelog", args.changelog or f"Release {plugin.version}",
            "--tags", "latest",
            "--categories", ",".join(plugin.categories),
            "--source-repo", args.source_repo,
            "--source-commit", args.source_commit,
            "--source-ref", args.source_ref,
            "--source-path", "toolkits",
            "--json",
        ]
        if args.manual_override_reason:
            publish_args += ["--manual-override-reason", args.manual_override_reason]
        return publish_args

    plugins = built_plugins(args.dir)
    failed = run_each(plugins, command, "Publish", PUBLISH_CONCURRENCY)
    uploaded = [{"package": plugin.package, "version": plugin.version} for plugin in plugins if plugin not in failed]
    # Hands the uploads to the job that waits for them to go live.
    write_github_output("uploaded", json.dumps(uploaded))
    return 1 if failed else 0


def verify(args: argparse.Namespace) -> int:
    """Wait until each uploaded version is ClawHub's latest; then name any that never went live."""
    waiting = {(upload["package"], upload["version"]) for upload in json.loads(args.uploaded)}
    total = len(waiting)
    deadline = time.monotonic() + args.timeout_minutes * 60
    while waiting:
        # ClawHub scans each upload for several minutes, so look only after a wait.
        time.sleep(args.interval_seconds)
        with ThreadPoolExecutor(max_workers=LOOKUP_CONCURRENCY) as pool:
            live = dict(zip(waiting, pool.map(latest_version, (package for package, _ in waiting))))
        waiting = {release for release in waiting if live[release] != release[1]}
        print(f"{total - len(waiting)} of {total} live on ClawHub.", flush=True)
        if time.monotonic() >= deadline:
            break
    for package, version in sorted(waiting):
        status = subprocess.run(
            [args.clawhub, "package", "moderation-status", package, "--json"],
            cwd=REPO_ROOT, capture_output=True, text=True,
        )
        print(f"::error::{package} {version} is not live after {args.timeout_minutes} minutes.")
        print(f"::group::ClawHub moderation status for {package}")
        print(status.stdout + status.stderr)
        print("::endgroup::")
    return 1 if waiting else 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("check")
    commands.add_parser("examples")
    sync_parser = commands.add_parser("sync")
    sync_parser.add_argument(
        "data", type=Path, nargs="?", help=f"a downloaded copy of {COMPOSIO_TOOLKITS_URL}; fetched when omitted"
    )
    build_parser = commands.add_parser("build")
    build_parser.add_argument("--out", type=Path, required=True)
    build_parser.add_argument("--summary", type=Path, help="append the Markdown report here, e.g. $GITHUB_STEP_SUMMARY")
    validate_parser = commands.add_parser("validate")
    validate_parser.add_argument("--dir", type=Path, required=True, help="a folder build wrote")
    validate_parser.add_argument("--clawhub", required=True, help="path to the ClawHub CLI")
    validate_parser.add_argument("--openclaw-version", required=True)
    publish_parser = commands.add_parser("publish")
    publish_parser.add_argument("--dir", type=Path, required=True, help="a folder build wrote")
    publish_parser.add_argument("--clawhub", required=True, help="path to the ClawHub CLI")
    publish_parser.add_argument("--changelog", default="", help='defaults to "Release <version>"')
    publish_parser.add_argument("--source-repo", required=True)
    publish_parser.add_argument("--source-commit", required=True)
    publish_parser.add_argument("--source-ref", required=True)
    publish_parser.add_argument("--manual-override-reason", default="")
    verify_parser = commands.add_parser("verify")
    verify_parser.add_argument("--uploaded", required=True, help="the JSON list publish wrote as its uploaded output")
    verify_parser.add_argument("--clawhub", required=True, help="path to the ClawHub CLI, to read moderation status")
    verify_parser.add_argument("--timeout-minutes", type=int, default=60)
    verify_parser.add_argument("--interval-seconds", type=int, default=60)
    args = parser.parse_args()
    if args.command == "check":
        return check()
    if args.command == "examples":
        return write_examples()
    if args.command == "sync":
        return sync(composio_toolkits(args.data))
    if args.command == "build":
        return build(args.out, args.summary)
    if args.command == "validate":
        return validate(args)
    if args.command == "verify":
        return verify(args)
    return publish(args)


if __name__ == "__main__":
    sys.exit(main())
