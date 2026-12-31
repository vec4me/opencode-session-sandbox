#!/bin/sh
set -eu

ToEscaped() { printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'; }

TARGET="$(realpath "${OPENCODE_SESSION_DIR:-$PWD}")"
TMPBASE="$(realpath "${TMPDIR:-/tmp}")"
case "$TMPBASE" in
   */opencode-shell) TMPBASE="$(dirname "$TMPBASE")" ;;
esac
TMP="$TMPBASE/opencode-shell"
mkdir -p "$TMP"
export TMPDIR="$TMP/"

case "$(uname -s)" in
   Darwin)
      T="$(ToEscaped "$TARGET")"
      M="$(ToEscaped "$TMP")"
      PROFILE="(version 1)(allow default)(deny file-write*)
(allow file-write*
   (subpath \"$T\")
   (subpath \"$M\")
   (regex #\"^/dev/(null|zero|random|urandom|tty|dtracehelper|ptmx|ttys[0-9]+|tty[pqrs][0-9a-f]|pty[pqrs][0-9a-f]|fd/[0-9]+)\$\"))"
      exec /usr/bin/sandbox-exec -p "$PROFILE" /bin/zsh "$@"
      ;;
   Linux)
      if ! command -v bwrap >/dev/null 2>&1; then
         echo "opencode-shell: bubblewrap (bwrap) is required on Linux" >&2
         exit 1
      fi
      SH="$(command -v bash || echo /bin/sh)"
      exec bwrap \
         --ro-bind / / \
         --dev /dev \
         --proc /proc \
         --bind "$TARGET" "$TARGET" \
         --bind "$TMP" "$TMP" \
         --die-with-parent \
         -- "$SH" "$@"
      ;;
   *)
      echo "opencode-shell: unsupported OS '$(uname -s)'" >&2
      exit 1
      ;;
esac
