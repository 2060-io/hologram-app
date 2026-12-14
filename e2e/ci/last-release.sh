#!/usr/bin/env bash
set -euo pipefail
# A production release starts from its own tag, which is not the release that users upgrade from
git tag --list 'v*' --sort=-v:refname --no-contains HEAD | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | head -1
