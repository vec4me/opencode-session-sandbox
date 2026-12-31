/*
Lifetime ownership tree (_server.ts):
- Plugin setup(ctx) [lives until plugin unload]
   - hook "permission.evaluate" [allows edits inside session dir, asks outside]
   - hook "shell.create.before" [sets OPENCODE_SESSION_DIR to location directory]
   - command "move" [stateless command handler]
   - tool: namespace "sandbox" (move_session)
   - optional opencode-agy-acp MCP tool registry entry ("sandbox") [unregistered on unload]
*/

import { realpathSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join, relative, resolve, sep } from "node:path"
import { Plugin } from "@opencode/plugin"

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

const AGY_MCP_SCOPED_REGISTRY_SYMBOL = Symbol.for("opencode-agy-acp.mcp-scoped-tools.v1")

function normalizeAgyDirectory(dir: string): string {
   const resolved = resolve(dir.trim())
   try {
      return realpathSync(resolved)
   } catch {
      return resolved
   }
}

function registerWithAgyAcp(namespace: string, tools: ToolSpec[], directory: string): () => void {
   const dirKey = normalizeAgyDirectory(directory)
   const host = globalThis as Record<PropertyKey, unknown>
   let scoped = host[AGY_MCP_SCOPED_REGISTRY_SYMBOL]
   if (!(scoped instanceof Map)) {
      scoped = new Map<string, Map<string, ToolSpec[]>>()
      host[AGY_MCP_SCOPED_REGISTRY_SYMBOL] = scoped
   }
   const scopedMap = scoped as Map<string, Map<string, ToolSpec[]>>
   let dirMap = scopedMap.get(dirKey)
   if (!dirMap) {
      dirMap = new Map<string, ToolSpec[]>()
      scopedMap.set(dirKey, dirMap)
   }
   dirMap.set(namespace, tools)
   return () => {
      const currentDirMap = scopedMap.get(dirKey)
      if (currentDirMap && currentDirMap.get(namespace) === tools) {
         currentDirMap.delete(namespace)
         if (currentDirMap.size === 0) scopedMap.delete(dirKey)
      }
   }
}

function fetch_canonical_path(target: string): string {
   try {
      return realpathSync(target)
   } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== "ENOENT" && code !== "ENOTDIR") throw err
      return resolve(target)
   }
}

function fetch_is_inside_dir(directory: string, target: string): boolean {
   const base = fetch_canonical_path(directory)
   const resolved = fetch_canonical_path(resolve(base, target))
   const rel = relative(base, resolved)
   return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

async function fetch_own_dir(
   session: Session,
   locationDir: string,
   sessionID: string,
   eventDir?: string,
): Promise<string | undefined> {
   if (eventDir) return eventDir === locationDir ? eventDir : undefined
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
   return dir === locationDir ? dir : undefined
}

function expand_dir(raw: string, baseDir: string): string {
   const trimmed = raw.trim()
   if (trimmed === "~") return homedir()
   if (trimmed.startsWith("~/")) return join(homedir(), trimmed.slice(2))
   return isAbsolute(trimmed) ? trimmed : resolve(baseDir, trimmed)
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
      await ctx.permission.hook("evaluate", async (event) => {
         if (event.action !== "edit") return
         const dir = await fetch_own_dir(ctx.session, ctx.location.directory, event.sessionID)
         if (!dir) return
         for (let i = 0; i < event.resources.length; i++) {
            if (!fetch_is_inside_dir(dir, event.resources[i])) {
               event.effect = "ask"
               return
            }
         }
         event.effect = "allow"
      })

      await ctx.shell.hook("create.before", (event) => {
         event.env.OPENCODE_SESSION_DIR = ctx.location.directory
      })

      await ctx.command.transform((editor) => {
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

      const unregisterAgyTools = registerWithAgyAcp("sandbox", sandboxTools, ctx.location.directory)

      return () => {
         unregisterAgyTools()
      }
   },
})
