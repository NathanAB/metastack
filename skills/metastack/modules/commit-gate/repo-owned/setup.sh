#!/bin/sh
# One command to make a fresh clone ready to work in: the tools the commit checks need, the repository's own
# install step, and git pointed at the checks in .githooks. Safe to run again: a step already done does nothing.
#
#   scripts/setup.sh           set this clone up
#   scripts/setup.sh --check   change nothing: only say what is missing
#
# This file is yours: add a tool or a step when the repository gains one.

# Each tool a commit check runs and the install step below doesn't bring, one per line:
#   the command to look for | what needs it | how to install it
TOOLS='
'

# The repository's own install step, run from its root. Empty for none.
INSTALL=''

set -u
cd "$(git rev-parse --show-toplevel)" || exit 1

check_only=false
case "${1:-}" in
  "") ;;
  --check) check_only=true ;;
  *) echo "usage: scripts/setup.sh [--check]" >&2; exit 2 ;;
esac

todo=""
need() {
  echo "missing  $1"
  todo="$todo
  $2"
}
trim() { printf '%s' "$1" | sed 's/^ *//; s/ *$//'; }

old_ifs=$IFS
IFS='
'
for line in $TOOLS; do
  IFS=$old_ifs
  tool=$(trim "${line%%|*}")
  rest=${line#*|}
  why=$(trim "${rest%%|*}")
  how=$(trim "${rest#*|}")
  [ -n "$tool" ] || continue
  if command -v "$tool" >/dev/null 2>&1; then echo "ok       $tool"; else need "$tool: $why" "$how"; fi
done
IFS=$old_ifs

if $check_only; then
  if [ "$(git config core.hooksPath)" = ".githooks" ]; then echo "ok       git runs the commit checks in .githooks"
  else need "git pointed at the commit checks" "scripts/setup.sh"; fi
else
  if [ -n "$INSTALL" ]; then
    echo "Running $INSTALL"
    if sh -c "$INSTALL"; then echo "done     $INSTALL"; else need "the install step failed" "$INSTALL"; fi
  fi
  # A git worktree with its own settings reads those first, so set whichever this checkout reads.
  if [ "$(git config --bool extensions.worktreeConfig)" = true ] && [ "$(git rev-parse --git-dir)" != "$(git rev-parse --git-common-dir)" ]; then
    git config --worktree core.hooksPath .githooks
  else
    git config core.hooksPath .githooks
  fi
  echo "done     git runs the commit checks in .githooks"
fi

if [ -n "$todo" ]; then
  printf '\nNot ready yet. Run these, then run scripts/setup.sh again:%s\n' "$todo"
  exit 1
fi
printf '\nReady.\n'
