import assert from "node:assert/strict"
import { test } from "node:test"
import {
  isPresentationInvitationAllowed,
  isPresentationInvitationEnabled,
  normalizeInvitationRole,
} from "../src/services/invitationRolePolicy"

test("invitation roles recognize Presentation without falling back to Staff", () => {
  assert.equal(normalizeInvitationRole("Presentation"), "presentation")
  assert.equal(normalizeInvitationRole("staff"), "staff")
  assert.equal(normalizeInvitationRole("unknown-role"), "")
})

test("Presentation invitations remain disabled unless explicitly enabled after verification", () => {
  const original = process.env.PRESENTATION_INVITATIONS_ENABLED
  const originalEmail = process.env.PRESENTATION_INVITATION_TEST_EMAIL
  try {
    delete process.env.PRESENTATION_INVITATIONS_ENABLED
    delete process.env.PRESENTATION_INVITATION_TEST_EMAIL
    assert.equal(isPresentationInvitationEnabled(), false)
    process.env.PRESENTATION_INVITATIONS_ENABLED = "true"
    assert.equal(isPresentationInvitationEnabled(), false)
    process.env.PRESENTATION_INVITATION_TEST_EMAIL = "chairman-test@example.invalid"
    assert.equal(isPresentationInvitationEnabled(), true)
    assert.equal(isPresentationInvitationAllowed("CHAIRMAN-TEST@example.invalid"), true)
    assert.equal(isPresentationInvitationAllowed("external@example.invalid"), false)
    process.env.PRESENTATION_INVITATION_TEST_EMAIL = "not-an-email"
    assert.equal(isPresentationInvitationEnabled(), false)
  } finally {
    if (original === undefined) delete process.env.PRESENTATION_INVITATIONS_ENABLED
    else process.env.PRESENTATION_INVITATIONS_ENABLED = original
    if (originalEmail === undefined) delete process.env.PRESENTATION_INVITATION_TEST_EMAIL
    else process.env.PRESENTATION_INVITATION_TEST_EMAIL = originalEmail
  }
})
