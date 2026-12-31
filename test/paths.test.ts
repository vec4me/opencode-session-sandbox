import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { expand_dir, fetch_canonical_path, fetch_is_inside_dir } from "../src/paths.ts"

function withTempDir(fn: (dir: string) => void): void {
   const dir = mkdtempSync(join(tmpdir(), "opencode-session-sandbox-test-"))
   try {
      fn(dir)
   } finally {
      rmSync(dir, { recursive: true, force: true })
   }
}

test("fetch_canonical_path resolves missing children past symlinks", () => {
   withTempDir((root) => {
      const target = join(root, "real")
      const link = join(root, "link")
      mkdirSync(target)
      symlinkSync(target, link)

      assert.equal(fetch_canonical_path(join(link, "a", "b.txt")), join(fetch_canonical_path(target), "a", "b.txt"))
   })
})

test("fetch_is_inside_dir confines relative and symlinked paths", () => {
   withTempDir((root) => {
      const base = join(root, "sandbox")
      const outside = join(root, "outside")
      mkdirSync(base)
      mkdirSync(outside)
      symlinkSync(outside, join(base, "escape"))

      assert.equal(fetch_is_inside_dir(base, "."), true)
      assert.equal(fetch_is_inside_dir(base, "sub/new-file.txt"), true)
      assert.equal(fetch_is_inside_dir(base, "../outside/file.txt"), false)
      assert.equal(fetch_is_inside_dir(base, "escape/file.txt"), false)
   })
})

test("expand_dir expands tilde and resolves relative paths against baseDir", () => {
   assert.equal(expand_dir("~", "/tmp"), homedir())
   assert.equal(expand_dir("~/proj", "/tmp"), join(homedir(), "proj"))
   assert.equal(expand_dir("sub/dir", "/base"), "/base/sub/dir")
   assert.equal(expand_dir("/abs/dir", "/base"), "/abs/dir")
})
