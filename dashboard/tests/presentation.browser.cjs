const assert = require("node:assert/strict")
const { chromium } = require("playwright")

const payload = {
  ok: true,
  workspace: {
    customers: [{ customer: "Customer-ABC123" }],
    jobs: [{ job: "Job-ABC123", customer: "Customer-ABC123", stage: "inspection_scheduled", type: "residential", estimateStatus: "pending", contractStatus: "sent", updatedAt: "2026-12-01T12:00:00Z" }],
    sms: [{ direction: "inbound", job: "Job-ABC123", occurredAt: "2026-12-02T12:00:00Z", contentWithheld: true }],
    calendar: [{ event: "Event-ABC123", job: "Job-ABC123", startsAt: "2026-12-03T12:00:00Z", type: "inspection" }],
    notes: [{ category: "staff_note", job: "Job-ABC123", createdAt: "2026-12-04T12:00:00Z" }],
    timeline: [{ event: "contract_sent", job: "Job-ABC123", occurredAt: "2026-12-05T12:00:00Z" }],
    documents: [{ category: "contract", job: "Job-ABC123", status: "signed", updatedAt: "2026-12-06T12:00:00Z" }],
  },
}

;(async () => {
  const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: "chrome" })
  try {
    const page = await browser.newPage({ locale: "en-US" })
    page.on("pageerror", error => console.error("pageerror", error.message))
    page.on("console", message => { if (message.type() === "error") console.error("pageconsole", message.text()) })
    let persistedLanguage = null
    let projectionRequests = 0
    let revoked = false
    let activeRole = "presentation"
    let invitationAvailable = false
    const observedBusinessWrites = []
    await page.addInitScript(() => {
      if (!localStorage.getItem("synthetic_presentation_seeded")) {
        localStorage.setItem("synthetic_presentation_seeded", "true")
        localStorage.setItem("contractor_autopilot_token", "synthetic-presentation-token")
        localStorage.setItem("contractor_navigator_tenant_slug", "demo-tenant")
      }
    })
    await page.route("**/*", async (route) => {
      const req = route.request(), url = new URL(req.url())
      if (url.origin !== "http://127.0.0.1:5179") return route.continue()
      if (!(url.pathname.startsWith("/auth/") || url.pathname.startsWith("/integrations/") ||
          url.pathname === "/presentation/demo-tenant/overview")) return route.continue()
      const send = (json, status = 200) => route.fulfill({ status, json })
      if (url.pathname === "/auth/me") return send({ ok: true, user: { id: 1, tenant_id: 3, email: "chairman-test@example.invalid", full_name: "Chairman Test", role: activeRole, is_active: true, preferred_language: persistedLanguage || "en", presentation_invitation_available: invitationAvailable } })
      if (/^\/auth\/[^/]+\/users$/.test(url.pathname) && req.method() === "GET") return send({ ok: true, users: [] })
      if (/^\/auth\/[^/]+\/invitations$/.test(url.pathname) && req.method() === "GET") return send({ ok: true, invitations: [] })
      if (url.pathname === "/auth/me/language" && req.method() === "PATCH") {
        persistedLanguage = req.postDataJSON().preferred_language
        return send({ ok: true, user: { role: "presentation", preferred_language: persistedLanguage } })
      }
      if (url.pathname === "/presentation/demo-tenant/overview" && req.method() === "GET") {
        projectionRequests++
        assert.equal(req.headers().authorization, "Bearer synthetic-presentation-token")
        if (revoked) return send({ ok: false }, 401)
        return send(payload)
      }
      if (req.method() !== "GET" && url.pathname !== "/auth/me/language") observedBusinessWrites.push(`${req.method()} ${url.pathname}`)
      if (url.pathname.startsWith("/integrations/")) return send({ ok: false, authorized: false }, 403)
      return send({ ok: false }, 404)
    })
    await page.goto("http://127.0.0.1:5179/presentation")
    await page.waitForTimeout(1500)
    if (await page.getByRole("heading", { name: "Presentation workspace" }).count() === 0) {
      console.error("unexpected page", page.url(), (await page.locator("body").innerText()).slice(0, 500))
    }
    await page.getByRole("heading", { name: "Presentation workspace" }).waitFor()
    await page.getByText("1", { exact: true }).first().waitFor()
    assert.equal(await page.getByRole("link", { name: "Presentation" }).count(), 1)
    assert.equal(await page.getByRole("link", { name: /Financial Operations|Operational Intelligence|Job Admin|Users/ }).count(), 0)

    const views = [
      ["Jobs", "Job-ABC123"], ["SMS activity", "Message content withheld"], ["Calendar", "Job-ABC123"],
      ["Notes", "Staff note"], ["Timeline", "Contract sent"], ["Document workflow", "Signed"],
    ]
    for (const [tab, content] of views) {
      await page.getByRole("tab", { name: tab }).click()
      await page.getByText(content, { exact: false }).first().waitFor()
    }
    await page.getByLabel("Preferred language").selectOption("es")
    await page.getByRole("heading", { name: "Espacio de presentación" }).waitFor()
    await page.getByRole("tab", { name: "Trabajos" }).click()
    await page.getByRole("columnheader", { name: "Etapa" }).waitFor()
    await page.getByText("Inspección programada").waitFor()
    assert.equal(persistedLanguage, "es")
    assert.equal(observedBusinessWrites.length, 0)
    assert.ok(projectionRequests > 0)
    revoked = true
    await page.reload()
    await page.waitForURL("http://127.0.0.1:5179/login")
    assert.equal(await page.evaluate(() => localStorage.getItem("contractor_autopilot_token")), null)
    activeRole = "admin"
    invitationAvailable = false
    persistedLanguage = "en"
    await page.evaluate(() => {
      localStorage.setItem("contractor_autopilot_token", "synthetic-admin-token")
      localStorage.setItem("contractor_navigator_tenant_slug", "demo-tenant")
    })
    await page.goto("http://127.0.0.1:5179/users")
    await page.getByText("Loading users and invitations...").waitFor({ state: "detached" })
    let roleSelect = page.locator('select:has(option[value="subcontractor"])').first()
    assert.equal(await roleSelect.locator('option[value="presentation"]').count(), 0)
    invitationAvailable = true
    await page.reload()
    await page.getByText("Loading users and invitations...").waitFor({ state: "detached" })
    roleSelect = page.locator('select:has(option[value="subcontractor"])').first()
    assert.equal(await roleSelect.locator('option[value="presentation"]').count(), 1)
    assert.equal(await roleSelect.locator('option[value="presentation"]').textContent(), "Presentation")
    await roleSelect.selectOption("presentation")
    await page.waitForTimeout(100)
    assert.match(await page.evaluate(() => document.body.innerText), /Restricted to the single allowlisted Chairman test account\./)
    persistedLanguage = "es"
    await page.reload()
    await page.waitForTimeout(100)
    roleSelect = page.locator('select:has(option[value="subcontractor"])').first()
    assert.equal(await roleSelect.locator('option[value="presentation"]').textContent(), "Presentación")
    await roleSelect.selectOption("presentation")
    await page.waitForTimeout(100)
    assert.match(await page.evaluate(() => document.body.innerText), /Restringido a la única cuenta de prueba autorizada del presidente\./)
    console.log("Presentation and invitation browser smoke PASS: seven read-only views, invitation UI gate, English/Spanish rendering, persistence and revocation")
    await page.close()
  } finally {
    await browser.close()
  }
})().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
