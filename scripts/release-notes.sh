#!/usr/bin/env bash
# Prints the CHANGELOG.md section of one version (without its heading), for the text of a GitHub Release.
# Fails when the version has no section or the section is empty, so a release cannot go out without notes.
#   scripts/release-notes.sh 2.6.0
set -euo pipefail
version="${1:?usage: release-notes.sh <version>, e.g. 2.6.0}"
file="$(dirname "$0")/../CHANGELOG.md"
notes="$(awk -v v="$version" '
  /^## \[/ { if (on) exit; on = (index($0, "## [" v "]") == 1); next }
  on { print }
' "$file" | sed -e :a -e '/^\n*$/{$d;N;ba' -e '}')"
if [ -z "$(printf '%s' "$notes" | tr -d '[:space:]')" ]; then
  echo "CHANGELOG.md has no notes for $version. Add a section '## [$version] - YYYY-MM-DD'." >&2
  exit 1
fi
printf '%s\n' "$notes"
