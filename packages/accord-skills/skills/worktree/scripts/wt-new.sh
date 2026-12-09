#!/usr/bin/env bash
# Create ticket worktrees outside the repositories, grouped under one ticket root.
#
#   wt-new.sh [options] <ticket> <branch> <repo>...
#
# For each <repo> (any path inside a git checkout) this creates
#   $ACCORD_WT_ROOT/<ticket>/<repo-name>   on branch <branch>   (default root: ~/src/.wt)
# then copies ignored local config from the main checkout, installs dependencies from the
# lockfile, and (with --verify) runs a baseline command. The ticket root gets a generated
# AGENTS.md (repos, branch, base SHAs, baseline results) and a CLAUDE.md that imports it, so an
# agent started at the ticket root sees every repo of the ticket.
#
# Options:
#   --base <ref>     start point for a new branch (default: origin/HEAD, else origin/main, else HEAD)
#   --no-fetch       do not `git fetch origin` first
#   --install        install dependencies even for an existing branch or a --base start point
#   --no-install     skip dependency install
#   --no-copy        skip copying ignored files
#   --verify <cmd>   run <cmd> with bash in each new worktree and record pass/fail
#
# Copied files: patterns in <main>/.worktreeinclude (gitignore syntax) if present, else `.env*`
# and `.envrc`. Only untracked, git-ignored files are copied, never anything under node_modules,
# and existing files in the worktree are not overwritten. A file is copied only when the worktree's
# own .gitignore also ignores it, only as a regular file, and never through a symlinked directory.
#
# Install runs package-manager lifecycle scripts from the checked-out tree, so by default it runs
# only for a new branch started from the default base. For an existing branch or a --base start
# point it is skipped unless --install is given.
#
# An existing worktree for <branch> at the target path is reused. Any other existing path, or a
# branch already checked out elsewhere, is an error: nothing is removed or forced.
#
# Exit codes: 0 ok, 1 a repo failed (others still processed), 2 baseline failed, 64 usage.

set -euo pipefail

usage() {
  echo "usage: wt-new.sh [--base REF] [--no-fetch] [--install|--no-install] [--no-copy] [--verify CMD] <ticket> <branch> <repo>..." >&2
  exit 64
}

base_ref="" fetch=1 install=auto copy=1 verify_cmd=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --base) [[ $# -ge 2 ]] || usage; base_ref="$2"; shift 2 ;;
    --no-fetch) fetch=0; shift ;;
    --install) install=1; shift ;;
    --no-install) install=0; shift ;;
    --no-copy) copy=0; shift ;;
    --verify) [[ $# -ge 2 ]] || usage; verify_cmd="$2"; shift 2 ;;
    --) shift; break ;;
    -*) usage ;;
    *) break ;;
  esac
done
[[ $# -ge 3 ]] || usage
ticket="$1" branch="$2"
shift 2

# Ticket and repo names become directory names: keep them to one safe path component.
safe_name() { [[ "$1" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]]; }
safe_name "$ticket" || { echo "wt-new: ticket must match [A-Za-z0-9][A-Za-z0-9._-]*: $ticket" >&2; exit 64; }
git check-ref-format --branch "$branch" >/dev/null 2>&1 || { echo "wt-new: invalid branch name: $branch" >&2; exit 64; }

wt_root="${ACCORD_WT_ROOT:-$HOME/src/.wt}"
mkdir -p -- "$wt_root/$ticket"
ticket_root="$(cd -- "$wt_root/$ticket" && pwd -P)"
state="$ticket_root/.wt-ticket.tsv"
touch -- "$state"

# Print the default start point for a new branch in repo $1.
default_base() {
  local ref
  ref="$(git -C "$1" symbolic-ref -q --short refs/remotes/origin/HEAD 2>/dev/null)" && { echo "$ref"; return; }
  git -C "$1" rev-parse -q --verify refs/remotes/origin/main >/dev/null && { echo "origin/main"; return; }
  echo "HEAD"
}

# Copy untracked, ignored files matching the include patterns from main checkout $1 to $2.
copy_ignored() {
  local main="$1" dest="$2" patterns rel parent real_dest count=0
  real_dest="$(cd -- "$dest" && pwd -P)"
  patterns="$(mktemp "${TMPDIR:-/tmp}/wt-new.XXXXXX")"
  if [[ -f "$main/.worktreeinclude" ]]; then
    cp -- "$main/.worktreeinclude" "$patterns"
  else
    printf '%s\n' '.env*' '.envrc' >"$patterns"
  fi
  while IFS= read -r -d '' rel; do
    case "/$rel" in */node_modules/*) continue ;; esac
    git -C "$main" check-ignore -q -- "$rel" || continue
    [[ -f "$main/$rel" && ! -L "$main/$rel" ]] || { echo "  skip $rel (not a regular file)"; continue; }
    # The branch decides what is ignored: never drop a secret where the branch would commit it.
    git -C "$dest" check-ignore -q -- "$rel" || { echo "  skip $rel (not ignored on branch)"; continue; }
    [[ -L "$dest/$rel" || -e "$dest/$rel" ]] && continue
    mkdir -p -- "$(dirname -- "$dest/$rel")" 2>/dev/null || { echo "  skip $rel (cannot create parent)"; continue; }
    # A tracked symlink on the branch must not redirect the copy outside the worktree.
    parent="$(cd -- "$(dirname -- "$dest/$rel")" && pwd -P)"
    [[ "$parent" == "$real_dest" || "$parent" == "$real_dest/"* ]] || { echo "  skip $rel (parent leaves worktree)"; continue; }
    cp -p -- "$main/$rel" "$dest/$rel" || { echo "  copy failed: $rel" >&2; continue; }
    echo "  copied $rel"
    count=$((count + 1))
  done < <(git -C "$main" ls-files -z --others --ignored --exclude-from="$patterns")
  rm -f -- "$patterns"
  echo "  copy: $count file(s)"
}

# Install dependencies in $1 from whichever lockfile it has.
install_deps() {
  local dir="$1"
  if [[ -f "$dir/bun.lock" || -f "$dir/bun.lockb" ]]; then
    (cd -- "$dir" && bun install --frozen-lockfile)
  elif [[ -f "$dir/pnpm-lock.yaml" ]]; then
    (cd -- "$dir" && pnpm install --frozen-lockfile)
  elif [[ -f "$dir/package-lock.json" ]]; then
    (cd -- "$dir" && npm ci)
  elif [[ -f "$dir/yarn.lock" ]]; then
    if [[ -f "$dir/.yarnrc.yml" ]]; then (cd -- "$dir" && yarn install --immutable); else (cd -- "$dir" && yarn install --frozen-lockfile); fi
  elif [[ -f "$dir/uv.lock" ]]; then
    (cd -- "$dir" && uv sync --frozen)
  else
    echo "  install: no lockfile, skipped"
    return 0
  fi
}

status=0
for repo_arg in "$@"; do
  main="$(git -C "$repo_arg" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" || {
    echo "wt-new: not a git repository: $repo_arg" >&2
    status=1
    continue
  }
  # The main checkout is the parent of the common .git directory.
  main="$(cd -- "$main/.." && pwd -P)"
  name="$(basename -- "$main")"
  safe_name "$name" || { echo "wt-new: unsupported repo directory name: $name" >&2; status=1; continue; }
  dest="$ticket_root/$name"
  echo "== $name -> $dest"

  created_default=0
  if [[ -e "$dest" ]]; then
    current="$(git -C "$dest" symbolic-ref -q --short HEAD 2>/dev/null || true)"
    top="$(git -C "$dest" rev-parse --show-toplevel 2>/dev/null || true)"
    if [[ "$top" != "$dest" || "$current" != "$branch" ]]; then
      echo "wt-new: $dest exists and is not a worktree on $branch; not touching it" >&2
      status=1
      continue
    fi
    echo "  exists on $branch, reusing"
  else
    if [[ "$fetch" -eq 1 ]] && git -C "$main" remote get-url origin >/dev/null 2>&1; then
      git -C "$main" fetch -q origin || echo "  fetch failed, using local refs" >&2
    fi
    if git -C "$main" rev-parse -q --verify "refs/heads/$branch" >/dev/null; then
      git -C "$main" worktree add -q -- "$dest" "$branch" || { status=1; continue; }
    else
      start="${base_ref:-$(default_base "$main")}"
      git -C "$main" worktree add -q --no-track -b "$branch" -- "$dest" "$start" || { status=1; continue; }
      [[ -z "$base_ref" ]] && created_default=1
    fi
  fi

  base_sha="$(git -C "$dest" merge-base HEAD "${base_ref:-$(default_base "$main")}" 2>/dev/null || git -C "$dest" rev-parse HEAD)"
  [[ "$copy" -eq 1 ]] && copy_ignored "$main" "$dest"
  if [[ "$install" == auto && "$created_default" -eq 0 ]]; then
    echo "  install: skipped (existing branch or --base; pass --install to run)"
  elif [[ "$install" != 0 ]]; then
    install_deps "$dest" || { echo "wt-new: install failed in $dest" >&2; status=1; }
  fi
  baseline="not run"
  if [[ -n "$verify_cmd" ]]; then
    if (cd -- "$dest" && bash -c "$verify_cmd"); then baseline="pass"; else
      baseline="FAIL"
      [[ "$status" -eq 0 ]] && status=2
    fi
    echo "  baseline: $baseline"
  fi
  hooks="$(git -C "$dest" config --get core.hooksPath || echo "default")"

  # One line per repo: replace any earlier line for the same repo.
  tmp="$(mktemp "${TMPDIR:-/tmp}/wt-new.XXXXXX")"
  awk -F '\t' -v n="$name" '$1 != n' "$state" >"$tmp"
  printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$name" "$dest" "$main" "$branch" "${base_sha:0:12}" "$baseline" >>"$tmp"
  mv -- "$tmp" "$state"
  echo "  hooksPath: $hooks"
done

# Regenerate the ticket-root instructions unless someone replaced them by hand.
marker="<!-- generated by wt-new.sh -->"
agents="$ticket_root/AGENTS.md"
if [[ ! -e "$agents" ]] || head -n 1 -- "$agents" | grep -qxF "$marker"; then
  {
    echo "$marker"
    echo "# Ticket $ticket"
    echo
    echo "Cross-repo worktrees for $ticket. Work only in the paths below; never edit the main checkouts."
    echo "Keep this table current with \`wt-new.sh\`; add notes below the table by hand (delete the first line to stop regeneration)."
    echo
    echo "| Repo | Worktree | Branch | Base | Baseline | Main checkout |"
    echo "| --- | --- | --- | --- | --- | --- |"
    while IFS=$'\t' read -r r_name r_dest r_main r_branch r_base r_baseline; do
      [[ -n "$r_name" ]] || continue
      echo "| $r_name | \`$r_dest\` | \`$r_branch\` | \`$r_base\` | $r_baseline | \`$r_main\` |"
    done <"$state"
    echo
    echo "## Rules"
    echo
    echo "- Pin one repo worktree per change: \`wt-guard.sh where '<path>'\`, then \`wt-guard.sh inside '<root>' '<path>'...\` before edits."
    echo "- Same branch name in every repo. Commit WIP instead of stashing: the stash is shared with the main checkout."
    echo "- Merge order: producers (APIs, schemas, shared libraries) before consumers. Record the order here."
    echo "- Remove with \`git -C '<main checkout>' worktree remove '<worktree>'\` only after the user agrees; never \`--force\` without approval."
  } >"$agents"
fi
[[ -e "$ticket_root/CLAUDE.md" ]] || echo "@AGENTS.md" >"$ticket_root/CLAUDE.md"

echo "ticket_root=$ticket_root"
exit "$status"
