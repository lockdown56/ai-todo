#!/bin/sh
set -eu

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
codex_dir=${CODEX_HOME:-"$HOME/.codex"}
key_file="$codex_dir/task-board-reporter.key"
api_url=${1:-${TODOLIST_API_URL:-}}

if [ -z "$api_url" ]; then
  printf '%s\n' 'task-board: configure TODOLIST_API_URL for Codex' >&2
  exit 1
fi

if [ -s "$key_file" ]; then
  TODOLIST_API_KEY=$(cat -- "$key_file")
  export TODOLIST_API_KEY
elif [ "${TODOLIST_API_URL:-}" != "$api_url" ]; then
  unset TODOLIST_API_KEY
fi

export TODOLIST_API_URL="$api_url"
export PATH="$HOME/.local/bin:$PATH"
exec python3 "$script_dir/../agent-run.py" codex
