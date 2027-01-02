import plugin from "@opencode/plugin"
import ui from "@opencode/ui"

interface StatusView {
   label: string
   active: boolean
}

interface StatusPayload extends StatusView {
   sessionID: string
}

interface SessionCache {
   changed: { Fire: () => void; Version: () => number }
   statuses: Map<string, StatusView>
   attempted: Set<string>
   retries: Map<string, number>
   inFlight: Set<string>
}

const MAX_RETRIES = 5
const RETRY_DELAY_SECONDS = 1

const EMPTY_STATUS: StatusView = {
   label: "sandbox: on",
   active: false,
}

interface Server {
   IsLive: () => boolean
   RpcAsync: (
      rpcId: string,
      method: string,
      input: { sessionID: string },
      opts?: { directory: string },
   ) => Promise<{ ok: boolean; json: unknown }>
}

function ToStatusPayload(value: unknown): StatusPayload | undefined {
   if (!value || typeof value !== "object") return undefined
   const rec = value as { sessionID?: unknown; label?: unknown; active?: unknown }
   if (typeof rec.sessionID !== "string" || typeof rec.label !== "string" || typeof rec.active !== "boolean") {
      return undefined
   }
   return { sessionID: rec.sessionID, label: rec.label, active: rec.active }
}

function set_cached_status(cache: SessionCache, status: StatusPayload): void {
   cache.statuses.set(status.sessionID, { label: status.label, active: status.active })
   cache.attempted.add(status.sessionID)
   cache.retries.delete(status.sessionID)
   cache.changed.Fire()
}

function fetch_session_status(
   server: Server,
   cache: SessionCache,
   sessionId: string,
   directory?: string,
): void {
   if (cache.attempted.has(sessionId) || cache.inFlight.has(sessionId) || !server.IsLive()) return
   cache.inFlight.add(sessionId)
   task.spawn(async () => {
      let ok = false
      try {
         const opts = directory ? { directory } : undefined
         const res = await server.RpcAsync("opencode-session-sandbox", "state", { sessionID: sessionId }, opts)
         if (res.ok) {
            const parsed = ToStatusPayload(res.json)
            if (parsed) {
               set_cached_status(cache, parsed)
               ok = true
            }
         }
      } finally {
         cache.inFlight.delete(sessionId)
      }
      if (ok) return
      const prev = cache.retries.get(sessionId)
      const count = prev === undefined ? 1 : prev + 1
      if (count >= MAX_RETRIES) {
         cache.attempted.add(sessionId)
         cache.retries.delete(sessionId)
         return
      }
      cache.retries.set(sessionId, count)
      await task.wait(RETRY_DELAY_SECONDS)
      if (!cache.attempted.has(sessionId) && server.IsLive()) cache.changed.Fire()
   })
}

export default plugin.defineWindow((ctx) => {
   const server = ctx.GetService("Server")
   const cache: SessionCache = {
      changed: ctx.CreateSignal(),
      statuses: new Map<string, StatusView>(),
      attempted: new Set<string>(),
      retries: new Map<string, number>(),
      inFlight: new Set<string>(),
   }

   server.OnEvent("rpc.opencode-session-sandbox.updated").Connect((event) => {
      const parsed = ToStatusPayload(event.data)
      if (parsed) set_cached_status(cache, parsed)
   })

   server.Connected.Connect((connected) => {
      if (!connected) return
      cache.attempted.clear()
      cache.retries.clear()
      cache.changed.Fire()
   })

   ctx.AddSlot({
      id: "status",
      at: "composer.toolbar",
      order: 25,
      render: (view, props) => {
         const sessionId = props.sessionId
         cache.changed.Version()
         if (!sessionId) return null
         fetch_session_status(server, cache, sessionId, props.directory)
         const cached = cache.statuses.get(sessionId)
         const status = cached ? cached : EMPTY_STATUS

         return view.Memo(
            "status",
            `${sessionId}:${status.active ? "1" : "0"}:${status.label}`,
            () =>
               ui.row({ gap: 6, align: "center" }, [
                  ui.text(status.label, {
                     size: 12,
                     color: status.active ? "text-base" : "text-weak",
                  }),
               ]),
         )
      },
   })
})
