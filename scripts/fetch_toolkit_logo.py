#!/usr/bin/env python3
"""Fetch toolkit logos from Composio into toolkits/icons/ and render each plugin's 512 px square icon.

With no arguments, fetches the logo of every catalog toolkit that has no icon yet; name slugs
to fetch those again. Needs the Inkscape CLI and Pillow. Without them installed locally, run
it in a container:

  docker run --rm -v "$PWD:/repo" -w /repo debian:bookworm-slim sh -c \\
    'apt-get update -qq && apt-get install -y -qq ca-certificates inkscape python3-pil >/dev/null &&
     python3 scripts/fetch_toolkit_logo.py'
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import tempfile
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

from PIL import Image

REPO_ROOT = Path(__file__).resolve().parents[1]
CATALOG = REPO_ROOT / "toolkits" / "catalog.json"
ICONS = REPO_ROOT / "toolkits" / "icons"
LOGO_BASE_URL = "https://logos.composio.dev/api"


def logo_url(slug: str) -> str:
    return f"{LOGO_BASE_URL}/{slug}"


def catalog_slugs() -> list[str]:
    return [entry["slug"] for entry in json.loads(CATALOG.read_text(encoding="utf-8"))]

ICON_SIZE = 512
# The logo fills this square inside the icon, leaving a transparent margin.
LOGO_SIZE = 480
ICON_LIMIT_BYTES = 512 * 1024
SVG_LIMIT_BYTES = 512 * 1024
SVG_NAMESPACE = "{http://www.w3.org/2000/svg}"
XLINK_NAMESPACE = "{http://www.w3.org/1999/xlink}"
ET.register_namespace("", SVG_NAMESPACE[1:-1])
ET.register_namespace("xlink", XLINK_NAMESPACE[1:-1])
EMBEDDED_RASTER = re.compile(r"data:image/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=\s]+\Z")
# Many exported logos carry the standard SVG 1.1 doctype; that exact declaration is dropped.
SVG11_DOCTYPE = re.compile(
    rb'<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1\.1//EN"\s+'
    rb'"http://www\.w3\.org/Graphics/SVG/1\.1/DTD/svg11\.dtd"\s*>'
)


def fetch_svg(slug: str, destination: Path) -> bytes:
    with urllib.request.urlopen(logo_url(slug), timeout=30) as response:
        if not response.url.startswith("https://"):
            raise SystemExit(f"the logo was served from {response.url}, not over https")
        raw = response.read(SVG_LIMIT_BYTES + 1)
    if len(raw) > SVG_LIMIT_BYTES:
        raise SystemExit("the logo is larger than 512 KiB")
    raw = SVG11_DOCTYPE.sub(b"", raw, count=1)
    destination.write_bytes(raw)
    return raw


def points_outside(value: str) -> bool:
    """Whether a CSS or attribute value references anything but an element of this SVG."""
    references = re.findall(r"url\(([^)]*)\)", value, flags=re.IGNORECASE)
    return any(not reference.strip().strip("'\"").startswith("#") for reference in references)


def reject_unsafe_svg(raw: bytes) -> None:
    """Refuse an SVG that could pull in other files or run anything when rendered."""
    upper = raw.upper()
    if b"<!DOCTYPE" in upper or b"<!ENTITY" in upper:
        raise SystemExit("unexpected XML declarations in the logo")
    root = ET.fromstring(raw)
    if root.tag != f"{SVG_NAMESPACE}svg":
        raise SystemExit("expected an SVG from logos.composio.dev")
    viewbox = re.split(r"[ ,]+", root.get("viewBox", "").strip())
    if len(viewbox) != 4 or min(map(float, viewbox[2:])) <= 0:
        raise SystemExit("missing or invalid SVG viewBox")
    for element in root.iter():
        tag = element.tag.split("}")[-1].lower()
        if tag in {"script", "foreignobject"}:
            raise SystemExit("the logo has active content; review it by hand")
        if tag == "style" and (b"@import" in ET.tostring(element) or points_outside(element.text or "")):
            raise SystemExit("the logo's stylesheet imports or references another file")
        for key, value in element.attrib.items():
            attribute = key.split("}")[-1].lower()
            # An <image> may carry its raster inline; any other link must stay inside the SVG.
            inline_raster = tag == "image" and EMBEDDED_RASTER.match(value)
            if attribute == "href" and not (value.startswith("#") or inline_raster):
                raise SystemExit("the logo links to another file")
            if attribute.startswith("on") or points_outside(value):
                raise SystemExit("the logo has an external reference or event handler")


def inkscape_readable(svg: Path) -> Path:
    """A copy of the SVG whose <image> links Inkscape 1.2 can read: it ignores SVG 2's plain href."""
    tree = ET.parse(svg)
    for image in tree.iter(f"{SVG_NAMESPACE}image"):
        if "href" in image.attrib and f"{XLINK_NAMESPACE}href" not in image.attrib:
            image.set(f"{XLINK_NAMESPACE}href", image.attrib.pop("href"))
    readable = svg.with_suffix(".inkscape.svg")
    tree.write(readable)
    return readable


def render_icon(svg: Path, icon: Path) -> None:
    rendered = svg.with_suffix(".render.png")
    # Keep the SVG's own page and aspect ratio rather than cropping to the drawing.
    subprocess.run(
        ["inkscape", str(inkscape_readable(svg)), "--export-area-page", "--export-width=1024",
         "--export-background-opacity=0", f"--export-filename={rendered}"],
        check=True,
        capture_output=True,
    )
    with Image.open(rendered) as logo:
        logo = logo.convert("RGBA")
        if logo.getchannel("A").getbbox() is None:
            raise SystemExit("the logo rendered blank; review it by hand")
        logo.thumbnail((LOGO_SIZE, LOGO_SIZE), Image.Resampling.LANCZOS)
        canvas = Image.new("RGBA", (ICON_SIZE, ICON_SIZE), (0, 0, 0, 0))
        canvas.paste(logo, ((ICON_SIZE - logo.width) // 2, (ICON_SIZE - logo.height) // 2), logo)
        canvas.save(icon, "PNG", optimize=True)
    if icon.stat().st_size > ICON_LIMIT_BYTES:
        raise SystemExit("the PNG exceeds ClawHub's 512 KiB icon limit")


def fetch_logo(slug: str) -> Path:
    """Write toolkits/icons/<slug>.svg, as Composio serves it, and the <slug>.png icon rendered from it."""
    ICONS.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=ICONS) as temporary:
        svg, icon = Path(temporary) / "icon.svg", Path(temporary) / "icon.png"
        reject_unsafe_svg(fetch_svg(slug, svg))
        render_icon(svg, icon)
        svg.replace(ICONS / f"{slug}.svg")
        icon.replace(ICONS / f"{slug}.png")
    return ICONS / f"{slug}.png"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("slugs", nargs="*", help="catalog slugs to fetch again; default: every toolkit without an icon")
    requested = parser.parse_args().slugs
    if not shutil.which("inkscape"):
        parser.error("missing dependency: inkscape")
    cataloged = catalog_slugs()
    unknown = sorted(set(requested) - set(cataloged))
    if unknown:
        parser.error(f"not in toolkits/catalog.json: {', '.join(unknown)}")
    missing = [slug for slug in cataloged if not all((ICONS / f"{slug}{suffix}").is_file() for suffix in (".png", ".svg"))]
    for slug in requested or missing:
        print(fetch_logo(slug))


if __name__ == "__main__":
    main()
