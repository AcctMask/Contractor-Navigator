import { useEffect, useMemo, useState } from "react"
import { clearToken, getToken } from "../lib/auth"
import { useLanguage } from "../context/LanguageContext"
import { useTenant } from "../context/TenantContext"
import { translatePresentationValue, workforceText, type WorkforceTranslationKey } from "../lib/workforceLanguage"

type RecordRow = Record<string, string | boolean | null | undefined>
type Workspace = {
  customers: RecordRow[]
  jobs: RecordRow[]
  sms: RecordRow[]
  calendar: RecordRow[]
  notes: RecordRow[]
  timeline: RecordRow[]
  documents: RecordRow[]
}
type ViewKey = keyof Workspace | "dashboard"

const tabs: { key: ViewKey; label: WorkforceTranslationKey }[] = [
  { key: "dashboard", label: "presentationDashboard" },
  { key: "jobs", label: "presentationJobs" },
  { key: "sms", label: "presentationSms" },
  { key: "calendar", label: "presentationCalendar" },
  { key: "notes", label: "presentationNotes" },
  { key: "timeline", label: "presentationTimeline" },
  { key: "documents", label: "presentationDocuments" },
]

const tableFields: Partial<Record<keyof Workspace, { key: string; label: WorkforceTranslationKey; format?: "date" | "direction" | "status" }[]>> = {
  jobs: [
    { key: "job", label: "presentationJob" }, { key: "customer", label: "presentationCustomer" },
    { key: "stage", label: "presentationStage" }, { key: "type", label: "presentationType" },
    { key: "estimateStatus", label: "presentationEstimate" }, { key: "contractStatus", label: "presentationContract" },
    { key: "updatedAt", label: "presentationUpdated", format: "date" },
  ],
  sms: [
    { key: "direction", label: "presentationDirection", format: "direction" },
    { key: "job", label: "presentationJob" }, { key: "occurredAt", label: "presentationDate", format: "date" },
    { key: "contentWithheld", label: "presentationContentWithheld" },
  ],
  calendar: [
    { key: "startsAt", label: "presentationDate", format: "date" }, { key: "type", label: "presentationType" },
    { key: "job", label: "presentationJob" },
  ],
  notes: [
    { key: "category", label: "presentationCategory" }, { key: "job", label: "presentationJob" },
    { key: "createdAt", label: "presentationCreated", format: "date" },
  ],
  timeline: [
    { key: "event", label: "presentationEvent" }, { key: "job", label: "presentationJob" },
    { key: "occurredAt", label: "presentationDate", format: "date" },
  ],
  documents: [
    { key: "category", label: "presentationCategory" }, { key: "job", label: "presentationJob" },
    { key: "status", label: "presentationStatus", format: "status" },
    { key: "updatedAt", label: "presentationUpdated", format: "date" },
  ],
  customers: [{ key: "customer", label: "presentationCustomer" }],
}

export default function PresentationPage() {
  const { language } = useLanguage()
  const { tenantSlug } = useTenant()
  const t = (key: WorkforceTranslationKey) => workforceText(language, key)
  const [workspace, setWorkspace] = useState<Workspace | null>(null)
  const [active, setActive] = useState<ViewKey>("dashboard")
  const [error, setError] = useState(false)
  const [loading, setLoading] = useState(true)
  const [refreshTick, setRefreshTick] = useState(0)

  useEffect(() => {
    const timer = window.setInterval(() => setRefreshTick((value) => value + 1), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    let cancelled = false
    async function load() {
      setError(false)
      try {
        const response = await fetch(`${import.meta.env.VITE_API_BASE}/presentation/${encodeURIComponent(tenantSlug)}/overview`, {
          headers: { Authorization: `Bearer ${getToken()}` },
          cache: "no-store",
        })
        if (response.status === 401 || response.status === 403) {
          clearToken()
          window.location.replace("/login")
          return
        }
        const data = await response.json()
        if (!response.ok || data?.ok !== true || !data?.workspace) throw new Error("Presentation data unavailable")
        if (!cancelled) setWorkspace(data.workspace)
      } catch {
        if (!cancelled) setError(true)
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void load()
    return () => { cancelled = true }
  }, [tenantSlug, refreshTick])

  const counts = useMemo(() => ({
    customers: workspace?.customers.length || 0,
    jobs: workspace?.jobs.length || 0,
    calendar: workspace?.calendar.length || 0,
    sms: workspace?.sms.length || 0,
  }), [workspace])

  function displayValue(value: unknown, format?: "date" | "direction" | "status") {
    if (format === "date") {
      if (!value) return "—"
      const date = new Date(String(value))
      return Number.isNaN(date.valueOf()) ? "—" : new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" }).format(date)
    }
    if (format === "direction") return value === "inbound" ? t("presentationInbound") : t("presentationOutbound")
    if (format === "status") return value === "signed" ? t("presentationSigned") : t("presentationPending")
    if (typeof value === "boolean") return value ? t("presentationContentWithheld") : ""
    return value == null ? "—" : translatePresentationValue(language, value)
  }

  const panelStyle = { background: "#fff", border: "1px solid #dbe3ef", borderRadius: 12, padding: 20 } as const
  const activeRows = active === "dashboard" ? [] : workspace?.[active] || []
  const fields = active === "dashboard" ? [] : tableFields[active] || []

  return (
    <main style={{ maxWidth: 1200, margin: "0 auto", padding: "8px 18px 36px", color: "#172033" }}>
      <header style={{ ...panelStyle, marginBottom: 16 }}>
        <div style={{ display: "flex", alignItems: "start", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          <div>
            <h1 style={{ margin: "0 0 6px", fontSize: 26 }}>{t("presentationTitle")}</h1>
            <p style={{ margin: 0, color: "#526176" }}>{t("presentationDescription")}</p>
          </div>
          <span style={{ borderRadius: 999, background: "#eef2ff", color: "#3344a0", padding: "7px 11px", fontSize: 13, fontWeight: 700 }}>
            {t("presentationReadOnly")}
          </span>
        </div>
      </header>

      <nav role="tablist" aria-label={t("presentationTitle")} style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 16 }}>
        {tabs.map((tab) => (
          <button key={tab.key} type="button" role="tab" aria-selected={active === tab.key}
            onClick={() => setActive(tab.key)}
            style={{ border: active === tab.key ? "1px solid #3344a0" : "1px solid #d2dbe8", borderRadius: 8, padding: "9px 13px", background: active === tab.key ? "#eef2ff" : "white", color: "#172033", fontWeight: 650, cursor: "pointer" }}>
            {t(tab.label)}
          </button>
        ))}
      </nav>

      {loading ? <div role="status" style={panelStyle}>{t("presentationLoading")}</div> : null}
      {error ? <div role="alert" style={{ ...panelStyle, color: "#9b1c1c" }}>{t("presentationUnavailable")}</div> : null}
      {!loading && !error && workspace && active === "dashboard" ? (
        <section aria-label={t("presentationDashboard")} style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12 }}>
          {[
            ["presentationCustomers", counts.customers], ["presentationTotalJobs", counts.jobs],
            ["presentationUpcoming", counts.calendar], ["presentationMessages", counts.sms],
          ].map(([key, value]) => (
            <article key={key} style={{ ...panelStyle, minHeight: 92 }}>
              <div style={{ color: "#526176", fontSize: 14 }}>{t(key as WorkforceTranslationKey)}</div>
              <strong style={{ display: "block", marginTop: 12, fontSize: 28 }}>{value}</strong>
            </article>
          ))}
          <div style={{ ...panelStyle, gridColumn: "1 / -1", color: "#526176" }}>{t("presentationDescription")}</div>
        </section>
      ) : null}
      {!loading && !error && workspace && active !== "dashboard" ? (
        <div style={{ ...panelStyle, overflowX: "auto" }}>
          {activeRows.length === 0 ? <p>{t("presentationNoRecords")}</p> : (
            <table style={{ width: "100%", borderCollapse: "collapse", textAlign: "left" }}>
              <thead><tr>{fields.map((field) => <th key={field.key} scope="col" style={{ padding: 10, borderBottom: "1px solid #dbe3ef", color: "#526176", fontSize: 13 }}>{t(field.label)}</th>)}</tr></thead>
              <tbody>{activeRows.map((row, index) => (
                <tr key={`${String(row.job || row.customer || row.event || index)}-${index}`}>
                  {fields.map((field) => <td key={field.key} style={{ padding: 10, borderBottom: "1px solid #edf1f6", fontSize: 14 }}>{displayValue(row[field.key], field.format)}</td>)}
                </tr>
              ))}</tbody>
            </table>
          )}
        </div>
      ) : null}
    </main>
  )
}
