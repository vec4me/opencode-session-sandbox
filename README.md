# opencode-session-sandbox

Confines OpenCode edits and shell commands to the active session directory and provides `/move` (plus the `sandbox.move_session` tool).

- Auto-allows `edit` inside `ctx.location.directory` and prompts (`ask`) outside.
- Sets `OPENCODE_SESSION_DIR` for `opencode-shell.sh` (`bwrap` on Linux, `sandbox-exec` on macOS).
- Adds `/move <directory>` and `move_session` with `external_directory` permission checks.

## Setup

On Linux, install `bubblewrap` (`bwrap`). macOS uses the built-in `sandbox-exec`.

Point OpenCode's `shell` setting in `~/.config/opencode/opencode.json` at `opencode-shell.sh`:

```json
{
  "shell": "/path/to/opencode-session-sandbox/opencode-shell.sh"
}
```

## License

MIT
