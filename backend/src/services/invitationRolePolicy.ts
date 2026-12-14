const INVITABLE_ROLES = new Set(["admin", "sales", "manager", "staff", "subcontractor", "presentation"])

export function normalizeInvitationRole(value: unknown) {
  const role = String(value ?? "staff").trim().toLowerCase()
  return INVITABLE_ROLES.has(role) ? role : ""
}

export function isPresentationInvitationEnabled() {
  const email = String(process.env.PRESENTATION_INVITATION_TEST_EMAIL || "")
    .trim()
    .toLowerCase()
  return process.env.PRESENTATION_INVITATIONS_ENABLED === "true" &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
}

export function isPresentationInvitationAllowed(email: unknown) {
  if (!isPresentationInvitationEnabled()) return false
  const target = String(process.env.PRESENTATION_INVITATION_TEST_EMAIL || "")
    .trim()
    .toLowerCase()
  return String(email || "").trim().toLowerCase() === target
}
