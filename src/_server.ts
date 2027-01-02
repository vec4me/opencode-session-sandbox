/*
Lifetime ownership tree (_server.ts):
- Plugin setup(ctx) [lives until plugin unload]
   - wrapperDir: 0700 temp dir holding generated shell wrapper [removed on unload]
   - rpc: RPC server handle for "opencode-session-sandbox"
   - hook "permission.evaluate" [allows edits inside session dir; denies outside when safe, asks when dangerous]
   - hook "tool.execute.before" [blocks write/edit outside session dir unless dangerous mode is on]
   - hook "shell.create.before" [sets event.shell to wrapper + OPENCODE_SESSION_DIR unless dangerous mode is on]
   - commands: "sandbox", "move"
   - tool: namespace "sandbox" (move_session)
*/

import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Plugin } from "@opencode/plugin"
import { expand_dir, fetch_canonical_path, fetch_is_inside_dir } from "./paths.ts"
import {
   DEFAULT_STATE,
   SandboxRpc,
   ToSessionState,
   ToStatusPayload,
   ToStatusText,
   type SessionState,
} from "./rpc.ts"

const STORAGE_PREFIX = "sandbox-state:"
const WRITE_TOOLS = new Set(["write", "edit", "patch", "apply_patch"])
const SHELL_TOOLS = new Set(["shell", "bash"])
const PENDING_TTL_MS = 30_000

const SHELL_WRAPPER = `#!/bin/sh
set -eu

ToEscaped() { printf '%s' "$1" | sed -e 's/\\\\/\\\\\\\\/g' -e 's/"/\\\\"/g'; }

TARGET="$(realpath "\${OPENCODE_SESSION_DIR:-$PWD}")"
TMPBASE="$(realpath "\${TMPDIR:-/tmp}")"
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
   (subpath \\"$T\\")
   (subpath \\"$M\\")
   (regex #\\"^/dev/(null|zero|random|urandom|tty|dtracehelper|ptmx|ttys[0-9]+|tty[pqrs][0-9a-f]|pty[pqrs][0-9a-f]|fd/[0-9]+)\\$\\"))"
      exec /usr/bin/sandbox-exec -p "$PROFILE" /bin/zsh "$@"
      ;;
   Linux)
      if ! command -v bwrap >/dev/null 2>&1; then
         echo "opencode-session-sandbox: bubblewrap (bwrap) is required on Linux" >&2
         exit 1
      fi
      SH="$(command -v bash || echo /bin/sh)"
      exec bwrap \\
         --ro-bind / / \\
         --dev /dev \\
         --proc /proc \\
         --bind "$TARGET" "$TARGET" \\
         --bind "$TMP" "$TMP" \\
         --die-with-parent \\
         -- "$SH" "$@"
      ;;
   *)
      echo "opencode-session-sandbox: unsupported OS '$(uname -s)'" >&2
      exit 1
      ;;
esac
`

interface Storage {
   get: (key: string) => Promise<unknown>
   set: (key: string, value: unknown) => Promise<void>
}

interface RpcEmitter {
   events: { emit: (name: "updated", payload: ReturnType<typeof ToStatusPayload>) => Promise<void> }
}

interface ToolSpec {
   name: string
   description: string
   inputSchema: Record<string, unknown>
   execute: (args: Record<string, unknown>, sessionID: string) => Promise<string>
}

interface Session {
   get: (input: { sessionID: string }) => Promise<unknown>
   synthetic: (input: { sessionID: string; text: string }) => Promise<unknown>
   move?: (input: { sessionID: string; directory: string; delivery: "queue" }) => Promise<unknown>
}

function create_wrapper(): { dir: string; path: string; close: () => void } {
   const dir = mkdtempSync(join(tmpdir(), "opencode-sandbox-"))
   chmodSync(dir, 0o700)
   const wrapperPath = join(dir, "shell.sh")
   writeFileSync(wrapperPath, SHELL_WRAPPER, { mode: 0o700 })
   return {
      dir,
      path: wrapperPath,
      close: () => rmSync(dir, { recursive: true, force: true }),
   }
}

async function fetch_state(storage: Storage, sessionID: string): Promise<SessionState> {
   const raw = await storage.get(`${STORAGE_PREFIX}${sessionID}`)
   const parsed = ToSessionState(raw)
   return parsed ?? DEFAULT_STATE
}

async function save_state(storage: Storage, rpc: RpcEmitter, sessionID: string, state: SessionState): Promise<void> {
   await storage.set(`${STORAGE_PREFIX}${sessionID}`, state)
   await rpc.events.emit("updated", ToStatusPayload(sessionID, state))
}

async function fetch_own_dir(
   session: Session,
   locationDir: string,
   sessionID: string,
   eventDir?: string,
): Promise<string | undefined> {
   if (eventDir) return fetch_canonical_path(eventDir) === fetch_canonical_path(locationDir) ? eventDir : undefined
   const info = await session.get({ sessionID })
   if (!info || typeof info !== "object") return undefined
   const rec = info as { directory?: unknown; location?: unknown }
   let dir: string | undefined
   if (typeof rec.directory === "string") {
      dir = rec.directory
   } else if (rec.location && typeof rec.location === "object") {
      const locDir = (rec.location as { directory?: unknown }).directory
      if (typeof locDir === "string") dir = locDir
   }
   return dir && fetch_canonical_path(dir) === fetch_canonical_path(locationDir) ? dir : undefined
}

function fetch_target_path(input: unknown): string | undefined {
   if (!input || typeof input !== "object") return undefined
   const rec = input as { path?: unknown; filePath?: unknown }
   if (typeof rec.path === "string") return rec.path
   if (typeof rec.filePath === "string") return rec.filePath
   return undefined
}

function assert_writable_path(dir: string, rawPath: string): void {
   if (!rawPath.trim()) throw new Error("Write blocked: empty path")
   const expanded = expand_dir(rawPath, dir)
   if (!fetch_is_inside_dir(dir, expanded)) {
      throw new Error(`Read-only outside session directory (${dir}): ${rawPath}`)
   }
}

async function sync_move_session(
   ctx: {
      location: { directory: string }
      session: Session
      permission?: { assert?: (input: { sessionID: string; action: string; resources: string[] }) => Promise<unknown> }
   },
   callerSessionID: string,
   targetSessionID: string,
   rawDir: string,
): Promise<string> {
   if (typeof ctx.session.move !== "function") return "session.move is unavailable in this OpenCode host."
   const trimmed = rawDir.trim()
   if (!trimmed) return "Usage: /move <directory>"
   const resolved = expand_dir(trimmed, ctx.location.directory)
   let canonical: string
   try {
      const st = statSync(resolved)
      if (!st.isDirectory()) return `Not a directory: ${resolved}`
      canonical = realpathSync(resolved)
   } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === "ENOENT" || code === "ENOTDIR") return `Directory does not exist: ${resolved}`
      throw err
   }
   if (!fetch_is_inside_dir(ctx.location.directory, canonical)) {
      if (typeof ctx.permission?.assert !== "function") {
         return "Refused move outside workspace: permission.assert unavailable."
      }
      try {
         await ctx.permission.assert({
            sessionID: callerSessionID,
            action: "external_directory",
            resources: [canonical],
         })
      } catch (err) {
         return `Move to ${canonical} denied (${err instanceof Error ? err.message : String(err)}).`
      }
   }
   await ctx.session.move({ sessionID: targetSessionID, directory: canonical, delivery: "queue" })
   const same = targetSessionID === callerSessionID
   return same
      ? `Queued move of this session to ${canonical} (takes effect after this turn completes).`
      : `Queued move of ${targetSessionID} to ${canonical}.`
}

export default Plugin.define({
   id: "opencode.sandbox",
   async setup(ctx) {
      mkdirSync(tmpdir(), { recursive: true })
      const wrapper = create_wrapper()
      const rpc = await ctx.rpc.register(SandboxRpc, {
         state: async (input) => {
            const { sessionID } = input as { sessionID: string }
            return ToStatusPayload(sessionID, await fetch_state(ctx.storage, sessionID))
         },
      })

      const is_dangerous = async (sessionID: string | undefined): Promise<boolean> => {
         if (!sessionID) return false
         return (await fetch_state(ctx.storage, sessionID)).dangerous
      }

      // ShellCreateBefore carries no sessionID, so track dangerous shell calls from execute.before by command.
      const pendingShell = new Map<string, Array<{ callID: string; dangerous: boolean; expiresAt: number }>>()
      const push_pending_shell = (command: string, callID: string, dangerous: boolean): void => {
         const now = Date.now()
         const queue = (pendingShell.get(command) ?? []).filter((item) => item.expiresAt > now)
         queue.push({ callID, dangerous, expiresAt: now + PENDING_TTL_MS })
         pendingShell.set(command, queue)
      }
      const drop_pending_shell = (command: string, callID: string): void => {
         const queue = pendingShell.get(command)
         if (!queue) return
         const next = queue.filter((item) => item.callID !== callID)
         if (next.length === 0) pendingShell.delete(command)
         else pendingShell.set(command, next)
      }
      const take_pending_shell = (command: string): boolean => {
         const queue = pendingShell.get(command)
         if (!queue || queue.length === 0) return false
         const now = Date.now()
         while (queue.length > 0 && queue[0].expiresAt <= now) queue.shift()
         const item = queue.shift()
         if (queue.length === 0) pendingShell.delete(command)
         return item ? item.dangerous : false
      }

      await ctx.permission.hook("evaluate", async (event) => {
         if (event.action !== "edit") return
         const dir = await fetch_own_dir(ctx.session, ctx.location.directory, event.sessionID)
         if (!dir) return
         const dangerous = await is_dangerous(event.sessionID)
         if (event.resources.length === 0) {
            event.effect = dangerous ? "ask" : "deny"
            return
         }
         for (let i = 0; i < event.resources.length; i++) {
            const resource = event.resources[i]
            if (!resource || !resource.trim() || /[*?]/.test(resource) || !fetch_is_inside_dir(dir, expand_dir(resource, dir))) {
               event.effect = dangerous ? "ask" : "deny"
               return
            }
         }
         event.effect = "allow"
      })

      await ctx.tool.hook("execute.before", async (event) => {
         if (SHELL_TOOLS.has(event.tool)) {
            const rec = event.input && typeof event.input === "object" ? (event.input as { command?: unknown }) : undefined
            if (typeof rec?.command === "string") {
               push_pending_shell(rec.command, event.id, await is_dangerous(event.sessionID))
            }
            return
         }
         if (!WRITE_TOOLS.has(event.tool)) return
         if (await is_dangerous(event.sessionID)) return
         const rawPath = fetch_target_path(event.input)
         if (!rawPath) return
         assert_writable_path(ctx.location.directory, rawPath)
      })

      await ctx.tool.hook("execute.after", (event) => {
         if (!SHELL_TOOLS.has(event.tool)) return
         const rec = event.input && typeof event.input === "object" ? (event.input as { command?: unknown }) : undefined
         if (typeof rec?.command === "string") {
            drop_pending_shell(rec.command, event.id)
         }
      })

      await ctx.shell.hook("create.before", (event) => {
         event.env.OPENCODE_SESSION_DIR = ctx.location.directory
         if (take_pending_shell(event.command)) return
         event.shell = wrapper.path
      })

      await ctx.command.transform((editor) => {
         editor.add({
            name: "sandbox",
            description: "Toggle session sandbox mode: /sandbox [on|safe|off|dangerous|toggle|status]",
            execute: async ({ sessionID, prompt }) => {
               const arg = prompt.text.trim().toLowerCase()
               const current = await fetch_state(ctx.storage, sessionID)
               let next: SessionState
               if (arg === "status") {
                  await ctx.session.synthetic({ sessionID, text: ToStatusText(current) })
                  return
               } else if (arg === "on" || arg === "safe") {
                  next = { dangerous: false }
               } else if (arg === "off" || arg === "dangerous") {
                  next = { dangerous: true }
               } else if (arg === "" || arg === "toggle") {
                  next = { dangerous: !current.dangerous }
               } else {
                  await ctx.session.synthetic({
                     sessionID,
                     text: "Usage: /sandbox [on|safe|off|dangerous|toggle|status]",
                  })
                  return
               }
               await save_state(ctx.storage, rpc, sessionID, next)
               await ctx.session.synthetic({ sessionID, text: ToStatusText(next) })
            },
         })

         editor.add({
            name: "move",
            description: "Move this session to another existing directory: /move <directory>",
            execute: async ({ sessionID, prompt }) => {
               const msg = await sync_move_session(ctx, sessionID, sessionID, prompt.text)
               await ctx.session.synthetic({ sessionID, text: msg })
            },
         })
      })

      const sandboxTools: ToolSpec[] = [
         {
            name: "move_session",
            description:
               "Move this session (or another session by sessionID) to an existing directory. Takes effect after the current turn when moving this session.",
            inputSchema: {
               type: "object",
               properties: {
                  directory: { type: "string", description: "Target directory (supports ~ and relative paths)." },
                  sessionID: { type: "string", description: "Optional target session ID; defaults to current session." },
               },
               required: ["directory"],
               additionalProperties: false,
            },
            execute: async (input, sessionID) => {
               const { directory, sessionID: targetId } = input as { directory: string; sessionID?: string }
               const target = targetId && targetId.trim() ? targetId.trim() : sessionID
               return await sync_move_session(ctx, sessionID, target, directory)
            },
         },
      ]

      await ctx.tool.transform((editor) => {
         for (let i = 0; i < sandboxTools.length; i++) {
            const spec = sandboxTools[i]
            editor.add({
               name: spec.name,
               description: spec.description,
               input: spec.inputSchema,
               options: { namespace: "sandbox", codemode: true },
               execute: async (input, context) => ({
                  content: await spec.execute(input as Record<string, unknown>, context.sessionID),
               }),
            })
         }
      })

      return () => {
         wrapper.close()
      }
   },
})
