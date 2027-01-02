import { Plugin } from "@opencode/plugin/tui"
import { createEffect } from "solid-js"
import { SandboxRpc, ToSandboxStatus, type SandboxStatus, type StatusView } from "./rpc"

interface RouteState {
   type: string
   sessionID?: string
}

const EMPTY_STATUS: StatusView = {
   label: "sandbox: on",
   active: false,
}

function ToSessionID(route: RouteState, props?: { sessionID?: string }): string | undefined {
   if (props?.sessionID) return props.sessionID
   return route.type === "session" ? route.sessionID : undefined
}

function ToCachedStatus(sessions: Record<string, StatusView>, sessionID: string | undefined): StatusView {
   return sessionID && sessions[sessionID] ? sessions[sessionID] : EMPTY_STATUS
}

async function fetch_session_status(
   rpc: { state: (input: { sessionID: string }) => Promise<unknown> },
   fetching: Set<string>,
   sessionID: string,
): Promise<SandboxStatus | undefined> {
   if (fetching.has(sessionID)) return undefined
   fetching.add(sessionID)
   try {
      return ToSandboxStatus(await rpc.state({ sessionID }))
   } finally {
      fetching.delete(sessionID)
   }
}

export default Plugin.define({
   id: "opencode.sandbox.tui",
   setup(context) {
      const rpc = context.client.rpc(SandboxRpc)
      const [sessions, updateSessions] = context.storage.memory("sessions", {
         initial: {} as Record<string, StatusView>,
      })
      const fetching = new Set<string>()

      const unsubscribe = rpc.events.on("updated", (event) => {
         const parsed = ToSandboxStatus(event.data)
         if (!parsed) return
         updateSessions((draft) => {
            draft[parsed.sessionID] = { label: parsed.label, active: parsed.active }
         })
      })

      const removeSlot = context.ui.slot({
         append: "prompt.footer.status",
         render: (props?: { sessionID?: string }) => {
            createEffect(() => {
               const sid = ToSessionID(context.ui.router.current(), props)
               if (!sid || sessions[sid]) return
               void (async () => {
                  const parsed = await fetch_session_status(rpc, fetching, sid)
                  if (!parsed) return
                  updateSessions((draft) => {
                     draft[parsed.sessionID] = { label: parsed.label, active: parsed.active }
                  })
               })()
            })

            const status = ToCachedStatus(sessions, ToSessionID(context.ui.router.current(), props))
            return (
               <text fg={status.active ? context.theme.text.base : context.theme.text.muted}>
                  {status.label}
               </text>
            )
         },
      })

      return () => {
         unsubscribe()
         removeSlot()
      }
   },
})
