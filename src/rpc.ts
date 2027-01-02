import { Rpc } from "@opencode/plugin/rpc"

// Cross-boundary protocol: server owns per-session dangerous-mode state in storage and exposes { label, active }.
// active === true means dangerous mode is ON (sandbox OFF), so clients highlight it when unsafe.

export interface SessionState {
   dangerous: boolean
}

export interface StatusView {
   label: string
   active: boolean
}

export interface SandboxStatus extends StatusView {
   sessionID: string
}

export const DEFAULT_STATE: SessionState = { dangerous: false }

const statusSchema = {
   type: "object",
   properties: {
      sessionID: { type: "string" },
      label: { type: "string" },
      active: { type: "boolean" },
   },
   required: ["sessionID", "label", "active"],
   additionalProperties: false,
} as const

export const SandboxRpc = Rpc.define({
   id: "opencode-session-sandbox",
   methods: {
      state: {
         input: {
            type: "object",
            properties: {
               sessionID: { type: "string" },
            },
            required: ["sessionID"],
            additionalProperties: false,
         },
         output: statusSchema,
      },
   },
   events: {
      updated: {
         schema: statusSchema,
      },
   },
})

export function ToSessionState(value: unknown): SessionState | undefined {
   if (!value || typeof value !== "object") return undefined
   const dangerous = (value as { dangerous?: unknown }).dangerous
   if (typeof dangerous !== "boolean") return undefined
   return { dangerous }
}

export function ToSandboxStatus(value: unknown): SandboxStatus | undefined {
   if (!value || typeof value !== "object") return undefined
   const rec = value as { sessionID?: unknown; label?: unknown; active?: unknown }
   if (typeof rec.sessionID !== "string" || typeof rec.label !== "string" || typeof rec.active !== "boolean") {
      return undefined
   }
   return { sessionID: rec.sessionID, label: rec.label, active: rec.active }
}

export function ToStatusText(state: SessionState): string {
   return state.dangerous ? "sandbox: dangerous" : "sandbox: on"
}

export function ToStatusPayload(sessionID: string, state: SessionState): SandboxStatus {
   return {
      sessionID,
      label: ToStatusText(state),
      active: state.dangerous,
   }
}
