import assert from "node:assert/strict"
import { test } from "node:test"
import { isPresentationInvitationEnabled, normalizeInvitationRole } from "../src/services/invitationRolePolicy"

test("invitation roles recognize Presentation without falling back to Staff", () => {
  assert.equal(normalizeInvitationRole("Presentation"), "presentation")
  assert.equal(normalizeInvitationRole("staff"), "staff")
  assert.equal(normalizeInvitationRole("unknown-role"), "")
})

test("Presentation invitations remain disabled unless explicitly enabled after verification", () => {
  const original = process.env.PRESENTATION_INVITATIONS_ENABLED
  delete process.env.PRESENTATION_INVITATIONS_ENABLED
  assert.equal(isPresentationInvitationEnabled(), false)
  process.env.PRESENTATION_INVITATIONS_ENABLED = "true"
  assert.equal(isPresentationInvitationEnabled(), true)
  if (original === undefined) delete process.env.PRESENTATION_INVITATIONS_ENABLED
  else process.env.PRESENTATION_INVITATIONS_ENABLED = original
})
