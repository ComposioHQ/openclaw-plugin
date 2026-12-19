#!/usr/bin/env bash
set -euo pipefail

BASE_REF="${1:?usage: check-version-bump.sh <base-ref>}"
merge_base="$(git merge-base "$BASE_REF" HEAD)"

if git diff --quiet "$merge_base" HEAD -- \
  package.json openclaw.plugin.json README.md LICENSE index.js assets/ \
  src/control-ui/ tsconfig.control-ui.json scripts/build-control-ui.ts \
  toolkits/icons/gmail.svg toolkits/icons/googlecalendar.svg toolkits/icons/hubspot.svg \
  toolkits/icons/slack.svg toolkits/icons/github.svg; then
  echo "No packaged changes relative to $merge_base; version bump not required."
  exit 0
fi

version_at() {
  local content
  content="$(git show "$1:package.json" 2>/dev/null)" || return 1
  printf '%s' "$content" | node -e 'let data=""; process.stdin.on("data", chunk => data += chunk); process.stdin.on("end", () => console.log(JSON.parse(data).version));'
}

head_version="$(version_at HEAD)"
if ! printf '%s' "$head_version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
  echo "::error::package.json version '$head_version' is not X.Y.Z semver."
  exit 1
fi

if ! base_version="$(version_at "$merge_base")"; then
  echo "package.json is absent at the merge base; accepting initial version $head_version."
  exit 0
fi

if [ "$head_version" = "$base_version" ]; then
  echo "::error::Packaged files changed but package.json is still $base_version. Bump the version in this PR."
  exit 1
fi

node -e '
const base = process.argv[1].split(".").map(Number);
const head = process.argv[2].split(".").map(Number);
for (let index = 0; index < 3; index += 1) {
  if (head[index] > base[index]) process.exit(0);
  if (head[index] < base[index]) process.exit(1);
}
process.exit(1);
' "$base_version" "$head_version" || {
  echo "::error::package.json version went backwards: $base_version -> $head_version."
  exit 1
}

echo "Version bump OK: $base_version -> $head_version"
