import { AA_TENANT_SLUG } from "./tenantCommunicationIdentity"

export type HumanRequest = "callback_request" | "demo_request"

function normalize(message: string) {
  return message.toLowerCase().replace(/[’]/g, "'").replace(/\s+/g, " ").trim()
}

export function callbackIsDeclined(message: string) {
  const text = normalize(message)
  return /\b(?:don't|do not|no need to|never|not to|stop)\s+(?:(?:please|have someone|want you to)\s+)?(?:call|phone|contact)\b/.test(text)
    || /\b(?:i|we)(?:'ll| will| can)\s+(?:call|phone)\s+(?:you|back)\b/.test(text)
    || /\b(?:no|not|don't want a|do not want a)\s+callback\b/.test(text)
}

export function detectExplicitHumanRequest(tenantSlug: string, message: string): HumanRequest | null {
  const text = normalize(message)
  if (!callbackIsDeclined(text) && (
    /\b(?:call|phone)\s+(?:me|us|back)\b/.test(text)
    || /\b(?:please|can you|could you|would you|have (?:someone|somebody|some one|some))\s+(?:call|phone)\b/.test(text)
    || /\b(?:a|request(?:ing)?|need|want|schedule)\s+(?:a\s+)?callback\b/.test(text)
    || /\b(?:speak|talk)\s+(?:to|with)\s+(?:a\s+)?(?:human|person|representative|someone|somebody)\b/.test(text)
    || /^callback[.!?]*$/.test(text)
  )) return "callback_request"
  if (tenantSlug !== AA_TENANT_SLUG) return null
  if (/\b(?:don't|do not|no|not|never|already|had|received|saw|watched)\b.{0,35}\b(?:demo|demonstration)\b/.test(text)) return null
  if (/^(?:a\s+)?(?:demo|demonstration)(?:\s+please)?[.!?]*$/.test(text)
    || /\b(?:like|want|need|request|schedule|book|see|show|arrange|get|have|interested in)\b.{0,35}\b(?:demo|demonstration)\b/.test(text)
    || /\b(?:demo|demonstration)\s+please\b/.test(text)) return "demo_request"
  return null
}

/** Persist human takeover before contacting providers; a provider error must not resume automation. */
export async function runExplicitHumanHandoff<T>(actions: {
  pause: () => Promise<boolean>
  recordSignal: (newlyPaused: boolean) => Promise<void>
  notify: () => Promise<T>
  recordAlert: (result: T | { error: string }) => Promise<void>
  acknowledge: () => Promise<void>
}) {
  const newlyPaused = await actions.pause()
  await actions.recordSignal(newlyPaused)
  let alertResult: T | { error: string }
  try {
    alertResult = await actions.notify()
  } catch (error) {
    alertResult = { error: error instanceof Error ? error.message : String(error) }
  }
  await actions.recordAlert(alertResult)
  if (newlyPaused) await actions.acknowledge()
  return { newlyPaused, alertResult }
}
