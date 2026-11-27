#!/bin/sh
set -eu

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
dsh_dir=${DSH_HOME:-"$HOME/.dsh"}
key_file="$dsh_dir/task-board-reporter.key"
api_url=$1

if [ -s "$key_file" ]; then
  TODOLIST_API_KEY=$(cat -- "$key_file")
  export TODOLIST_API_KEY
elif [ "${TODOLIST_API_URL:-}" != "$api_url" ]; then
  unset TODOLIST_API_KEY
fi

export TODOLIST_API_URL="$api_url"
export PATH="$HOME/.local/bin:$PATH"
exec python3 "$script_dir/../agent-run.py" dsh
