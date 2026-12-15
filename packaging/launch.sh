#!/bin/sh
dir="$(cd "$(dirname "$0")" && pwd)"
case "$(uname -m)" in
  arm64|aarch64) bin="$dir/gather-mcp-darwin-arm64" ;;
  *) bin="$dir/gather-mcp-darwin-x64" ;;
esac
if [ ! -x "$bin" ]; then
  echo "This build of the Gather extension does not support this Mac ($(uname -m))." >&2
  exit 1
fi
exec "$bin" "$@"
