import { realpathSync } from "node:fs"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { homedir } from "node:os"

export function fetch_canonical_path(target: string): string {
   let current = resolve(target)
   const missing: string[] = []
   while (true) {
      try {
         const real = realpathSync(current)
         return missing.length === 0 ? real : join(real, ...missing.reverse())
      } catch (err) {
         const code = (err as NodeJS.ErrnoException).code
         if (code !== "ENOENT" && code !== "ENOTDIR") throw err
         const parent = dirname(current)
         if (parent === current) {
            return missing.length === 0 ? current : join(current, ...missing.reverse())
         }
         missing.push(current.slice(parent.length + (parent.endsWith(sep) ? 0 : 1)))
         current = parent
      }
   }
}

export function fetch_is_inside_dir(directory: string, target: string): boolean {
   const base = fetch_canonical_path(directory)
   const resolved = fetch_canonical_path(resolve(base, target))
   const rel = relative(base, resolved)
   return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

export function expand_dir(raw: string, baseDir: string): string {
   const trimmed = raw.trim()
   if (trimmed === "~") return homedir()
   if (trimmed.startsWith("~/")) return join(homedir(), trimmed.slice(2))
   return isAbsolute(trimmed) ? trimmed : resolve(baseDir, trimmed)
}
