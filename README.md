# opencode-session-sandbox

Confines OpenCode edits and shell commands to the active session directory and provides `/move` (plus the `sandbox.move_session` tool).

- Auto-allows `edit` inside `ctx.location.directory` and prompts (`ask`) outside.
- Sets `OPENCODE_SESSION_DIR` for `opencode-shell.sh` (`bwrap` on Linux, `sandbox-exec` on macOS).
- Adds `/move <directory>` and `move_session` with `external_directory` permission checks.

## Install & Setup

On Linux, install `bubblewrap` (`bwrap`). macOS uses the built-in `sandbox-exec`.

Add the plugin and point `shell` at `opencode-shell.sh` in `~/.config/opencode/opencode.json`:

```json
{
  "plugins": ["opencode-session-sandbox"],
  "shell": "/path/to/opencode-session-sandbox/opencode-shell.sh"
}
```

If installed via npm/cache rather than a local clone, point `shell` to the installed package's `opencode-shell.sh`.

## License

MIT
