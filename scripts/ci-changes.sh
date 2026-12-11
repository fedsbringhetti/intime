#!/usr/bin/env bash
# Says which CI jobs a range of commits needs: prints `rust=true|false`, `web=true|false` and
# `docker=true|false`, one per line, in the format of GitHub's $GITHUB_OUTPUT.
#
# Usage: scripts/ci-changes.sh <base> <head>
# With an unknown range (empty or all-zero base, or a base not in the history: a new branch,
# a forced push) every job is needed: a check is never skipped because the range is unclear.
#
# Keep the patterns in step with what each job reads (.github/workflows/ci.yml). The docs
# check is not here: it always runs.
set -euo pipefail

base="${1:-}"
head="${2:-HEAD}"

all() {
  echo "rust=true"
  echo "web=true"
  echo "docker=true"
}

if [[ -z "$base" || "$base" =~ ^0+$ ]] || ! git cat-file -e "$base^{commit}" 2>/dev/null; then
  all
  exit 0
fi

files="$(git diff --name-only "$base" "$head")"

needs() {
  if grep -Eq "$1" <<<"$files"; then echo true; else echo false; fi
}

workflow='^\.github/workflows/'
rust='^(src|tests|migrations|tools)/|^Cargo\.(toml|lock)$'
web='^web/'
echo "rust=$(needs "$workflow|$rust")"
echo "web=$(needs "$workflow|$web")"
echo "docker=$(needs "$workflow|$rust|$web|^Dockerfile$|^\.dockerignore$")"
