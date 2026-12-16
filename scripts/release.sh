#!/usr/bin/env bash
set -euo pipefail

# Cut a release: set the plugin version, commit, tag v<version>, and push.
# The push of the tag starts the release job of .github/workflows/build.yaml.
#
# Usage:
#   scripts/release.sh <version> [--dry-run]
#
#   version   MAJOR.MINOR.PATCH, or MAJOR.MINOR.PATCH-<prerelease>
#   --dry-run run every check, then print the plan instead of changing anything
#
# The version lives in one place: `Version` in gateway/plugin.go. Do not edit
# it by hand. This script sets it, so the constant and the tag always agree.

ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT"
VERSION_FILE=gateway/plugin.go

DRY_RUN=false
POSITIONAL=()
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=true ;;
    -h | --help)
      grep -E '^#( |$)' "$0" | sed -E 's/^# ?//'
      exit 0
      ;;
    -*)
      echo "Unknown flag: $arg" >&2
      exit 1
      ;;
    *) POSITIONAL+=("$arg") ;;
  esac
done

if [ "${#POSITIONAL[@]}" -ne 1 ]; then
  echo "Usage: scripts/release.sh <MAJOR.MINOR.PATCH[-prerelease]> [--dry-run]" >&2
  exit 1
fi
NEXT="${POSITIONAL[0]#v}"
if ! [[ "$NEXT" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then
  echo "Invalid version '$NEXT' (expected MAJOR.MINOR.PATCH[-prerelease])" >&2
  exit 1
fi
TAG="v${NEXT}"

# ─── Preflight ──────────────────────────────────────────────
BRANCH="$(git branch --show-current)"
if [ "$BRANCH" != "main" ]; then
  echo "Releases are cut from main (current branch: ${BRANCH:-detached})." >&2
  exit 1
fi

if [ -n "$(git status --porcelain)" ]; then
  echo "Working tree is not clean. Commit or stash first." >&2
  git status --short >&2
  exit 1
fi

git fetch --tags --quiet origin
if [ -n "$(git rev-list "@{u}..HEAD")" ] || [ -n "$(git rev-list "HEAD..@{u}")" ]; then
  echo "Local ${BRANCH} and origin/${BRANCH} have diverged. Pull or push first." >&2
  exit 1
fi

if git rev-parse -q --verify "refs/tags/${TAG}" > /dev/null; then
  echo "Tag ${TAG} already exists." >&2
  exit 1
fi

CURRENT="$(sed -n 's/^const Version = "\(.*\)"$/\1/p' "$VERSION_FILE")"
if [ "$CURRENT" = "$NEXT" ]; then
  echo "The version is already ${NEXT}." >&2
  exit 1
fi

# The workflow uses this section as the GitHub release notes.
scripts/changelog-notes.sh "$NEXT" > /dev/null

go vet ./...
go test ./...

if [ "$DRY_RUN" = true ]; then
  echo
  echo "  Version : ${CURRENT} -> ${NEXT}"
  echo "  Tag     : ${TAG}"
  echo "  Commit  : $(git rev-parse --short HEAD) (${BRANCH})"
  echo
  echo "[dry-run] set Version in ${VERSION_FILE}, commit \"release ${TAG}\", tag ${TAG}"
  echo "[dry-run] git push origin ${BRANCH} ${TAG}"
  exit 0
fi

# ─── Bump, commit, tag ──────────────────────────────────────
BASE_COMMIT="$(git rev-parse HEAD)"
undo() {
  git tag -d "$TAG" > /dev/null 2>&1 || true
  git reset --hard "$BASE_COMMIT" > /dev/null
  echo "Rolled back to $(git rev-parse --short HEAD). Nothing was pushed." >&2
}

sed -i.bak "s/^const Version = \".*\"$/const Version = \"${NEXT}\"/" "$VERSION_FILE"
rm -f "${VERSION_FILE}.bak"
if [ "$(sed -n 's/^const Version = "\(.*\)"$/\1/p' "$VERSION_FILE")" != "$NEXT" ]; then
  git checkout -- "$VERSION_FILE"
  echo "Could not set the version in ${VERSION_FILE}." >&2
  exit 1
fi

git add "$VERSION_FILE"
git commit --quiet -m "release ${TAG}"
git tag -a "$TAG" -m "$TAG"

echo
echo "  Version : ${CURRENT} -> ${NEXT}"
echo "  Tag     : ${TAG}"
echo "  Commit  : $(git rev-parse --short HEAD) (${BRANCH})"
echo

if ! git push --quiet origin "$BRANCH" "$TAG"; then
  undo
  exit 1
fi

echo "Pushed ${TAG}. The release job of .github/workflows/build.yaml takes over from here."
