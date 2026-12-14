const INVITABLE_ROLES = new Set(["admin", "sales", "manager", "staff", "subcontractor", "presentation"])

export function normalizeInvitationRole(value: unknown) {
  const role = String(value ?? "staff").trim().toLowerCase()
  return INVITABLE_ROLES.has(role) ? role : ""
}

export function isPresentationInvitationEnabled() {
  return process.env.PRESENTATION_INVITATIONS_ENABLED === "true"
}
