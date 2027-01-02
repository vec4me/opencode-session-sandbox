# opencode-session-sandbox

Self-contained OpenCode v2 plugin that confines `write`, `edit`, `patch`, `apply_patch`, and `shell` commands to the active session directory (`bwrap` on Linux, `sandbox-exec` Seatbelt on macOS), with a per-session `/sandbox` dangerous-mode toggle, `/move` command, and Desktop/TUI status indicator.

- Generates its shell wrapper into a private `0700` temp directory on load (no separate `opencode-shell.sh` or `opencode.json` `"shell"` entry required).
- Default mode (`sandbox: on`) keeps everything outside the session directory read-only.
- `/sandbox [on|safe|off|dangerous|toggle|status]` toggles per-session confinement.
- `/move <directory>` and `sandbox.move_session` move sessions between directories.

## Requirements

- Linux: `bubblewrap` (`bwrap`)
- macOS: built-in `sandbox-exec`

## Install

```json
{
  "plugins": ["git+https://github.com/vec4me/opencode-session-sandbox.git"]
}
```

## License

MIT
