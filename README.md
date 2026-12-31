# opencode-sandbox

Confines OpenCode edits and shell commands to the active session directory and provides `/move` (plus the `sandbox.move_session` tool).

- Auto-allows `edit` inside `ctx.location.directory` and prompts (`ask`) outside.
- Sets `OPENCODE_SESSION_DIR` for `opencode-shell.sh` (`bwrap` on Linux, `sandbox-exec` on macOS).
- Adds `/move <directory>` and `move_session` with `external_directory` permission checks.
