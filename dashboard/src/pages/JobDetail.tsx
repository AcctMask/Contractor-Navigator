import JobPhotoWorkspace from "../components/JobPhotoWorkspace"
import { useEffect, useRef, useState, type CSSProperties } from "react"
import { Link, useParams } from "react-router-dom"
import { getMe, getToken, type AuthUser } from "../lib/auth"
import { getTenantSlug } from "../lib/tenant"
import { useLanguage } from "../context/LanguageContext"
import TranslateMessage from "../components/TranslateMessage"
import { openFinancialOperations } from "../lib/financialOperations"
import { stagePresentation } from "../lib/stagePresentation"
import WorkforceCrewInviteForm, { type CrewInviteDetails } from "../components/WorkforceCrewInviteForm"
import WorkforceAssignedCrew from "../components/WorkforceAssignedCrew"
import WorkforceJobCrewSelector from "../components/WorkforceJobCrewSelector"

const API_BASE = import.meta.env.VITE_API_BASE || "https://contractor-navigator.onrender.com"
const STAGES = [
  "intake_pending", "lead", "callback", "inspection", "roof_repair", "roof_replacement", "wa_sent", "tarp",
  "estimate_sent", "contract_sent", "contract_signed", "pre_production", "in_production",
  "completed", "tarp_complete", "invoiced", "paid", "disqualified", "dnc",
]

  function taskActivityPresentation(event: any) {
    return stagePresentation(
      event?.stage_classification ||
      event?.meta?.stage_classification ||
      event?.metadata?.stage_classification ||
      event?.event_type ||
      event?.meta?.event_type ||
      event?.metadata?.event_type ||
      ""
    )
  }



function stageDisplayLabel(stage: string) {
  return stage === "callback"
    ? "Estimate Needed"
    : stage
}

function currentStageAgeDays(value: unknown) {
  if (!value) return null

  const enteredAt = new Date(String(value))
  const enteredAtMs = enteredAt.getTime()

  if (!Number.isFinite(enteredAtMs)) {
    return null
  }

  return Math.max(
    0,
    Math.floor(
      (Date.now() - enteredAtMs) /
        86400000
    )
  )
}

const ACTUAL_ASSISTANT_STAGES = [
  { value: "demo_requested", label: "Demo Requested" },
  { value: "prospect", label: "Prospect" },
  { value: "demo_scheduled", label: "Demo Scheduled" },
  { value: "demo_completed_follow_up", label: "Demo Completed Follow-Up" },
  { value: "proposal_sent", label: "Proposal Sent" },
  { value: "agreement_sent", label: "Purchase Made" },
  { value: "company_dna", label: "Company DNA" },
  { value: "provisioning", label: "Provisioning" },
  { value: "active_tenant", label: "Active Tenant" },
  { value: "buying_signals", label: "Buying Signals" },
  { value: "not_moving_forward", label: "Not Moving Forward" },
]

export default function JobDetail() {
  const { language } = useLanguage()
  const { id } = useParams()

  const [job, setJob] = useState<any>(null)
  const [assets, setAssets] = useState<any[]>([])
  const [notes, setNotes] = useState<any[]>([])
  const [files, setFiles] = useState<FileList | null>(null)
  const [fileDescriptions, setFileDescriptions] = useState<Record<number, string>>({})
  const [editingAssetId, setEditingAssetId] = useState<number | string | null>(null)
  const [editingAssetNote, setEditingAssetNote] = useState("")
  const [editingAssetCategory, setEditingAssetCategory] = useState("Documents")
  const [uploadCategory, setUploadCategory] = useState("Documents")
  const [isUploading, setIsUploading] = useState(false)
  const [uploadProgress, setUploadProgress] = useState("")
  const uploadInFlightRef = useRef(false)
  const [showAllPhotos, setShowAllPhotos] = useState(true)
  const [selectedPhotoId, setSelectedPhotoId] = useState<string | null>(null)
  const [photoZoom, setPhotoZoom] = useState(1)
  const [showAllDocuments, setShowAllDocuments] = useState(false)
  const [photoSequences, setPhotoSequences] = useState<Record<string, string>>({})
  const [photoPreviewUrls, setPhotoPreviewUrls] = useState<Record<string, string>>({})
  const [originalPhotoUrls, setOriginalPhotoUrls] = useState<Record<string, string>>({})
  const originalPhotoUrlsRef = useRef<Record<string, string>>({})
  const [photoRotations, setPhotoRotations] = useState<Record<string, number>>({})
  const [photoLocations, setPhotoLocations] = useState<Record<string, string>>({})
  const [savingPhotoSequence, setSavingPhotoSequence] = useState(false)
  const [generatingPhotoReport, setGeneratingPhotoReport] = useState(false)
  const [downloadingPhotos, setDownloadingPhotos] = useState(false)
  const [noteText, setNoteText] = useState("")
  const [smsText, setSmsText] = useState("")
  const [smsRecipients, setSmsRecipients] = useState<
    {type:string;id:number;label:string}[]
  >([])
  const [smsSelectedRecipients, setSmsSelectedRecipients] = useState<string[]>([])
  const [smsSending, setSmsSending] = useState(false)
  const smsSendingRef = useRef(false)
  const [stage, setStage] = useState("lead")
  const [tarpSquareFeet, setTarpSquareFeet] = useState("")
  const [tarpSandbags, setTarpSandbags] = useState("")
  const [tarpNotes, setTarpNotes] = useState("")
  const [tarpMobilizeReason, setTarpMobilizeReason] = useState("")
  const [completingTarp, setCompletingTarp] = useState(false)
  const [tarpOverrideReason, setTarpOverrideReason] = useState("")
  const [closingTarpAdministratively, setClosingTarpAdministratively] = useState(false)
  const [creatingAdditionalTarp, setCreatingAdditionalTarp] = useState(false)
  const [crmSubstatus, setCrmSubstatus] = useState("")
  const [botPaused, setBotPaused] = useState(false)
  const [botPauseReason, setBotPauseReason] = useState("")
  const [status, setStatus] = useState("")
  const [error, setError] = useState("")
  const [toast, setToast] = useState<{ type: "success" | "error"; message: string } | null>(null)

  function showToast(type: "success" | "error", message: string) {
    setToast({ type, message })
    window.setTimeout(() => setToast(null), 2600)
  }

  function successToast(message: string) {
    setStatus(message)
    showToast("success", message)
  }

  function errorToast(message: string) {
    setStatus("")
    setError(message)
    showToast("error", message)
  }
  const [isEditing, setIsEditing] = useState(false)
  const [form, setForm] = useState<any>({})
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null)
  const [calendarEvents, setCalendarEvents] = useState<any[]>([])
  const [tasks, setTasks] = useState<any[]>([])
  const [taskTitle, setTaskTitle] = useState("")
  const [taskDate, setTaskDate] = useState("")
  const [taskNotes, setTaskNotes] = useState("")
  const [taskStage, setTaskStage] = useState("")
  const [taskAssignedUserId, setTaskAssignedUserId] = useState("")
  const [taskAssignableUsers, setTaskAssignableUsers] = useState<any[]>([])

  const [dirtyCalendarEventIds, setDirtyCalendarEventIds] =
    useState<Set<string>>(new Set())
  const [subcontractors, setSubcontractors] = useState<any[]>([])
  const [crewAssignments, setCrewAssignments] = useState<any[]>([])
  const [workforceCrewRefresh, setWorkforceCrewRefresh] = useState(0)
  const [selectedSubcontractorId, setSelectedSubcontractorId] = useState("")

  async function inviteCrewMember(details: CrewInviteDetails) {
    if (!id) throw new Error("Job required")

    const response = await fetch(
      `${API_BASE}/workforce/crew/${encodeURIComponent(id)}`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${getToken()}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(details),
      }
    )

    const result = await response.json()

    if (!response.ok || !result.ok) {
      throw new Error(result.error || "Crew registration failed")
    }

    setWorkforceCrewRefresh(value => value + 1)

    if (result.sms_sent) {
      successToast("Crew assigned. Invitation SMS submitted.")
    } else {
      successToast(
        "Crew assigned, but invitation SMS was not sent. Assignment remains active."
      )
    }
  }

  async function loadWorkforceNotes() {
    if (!id) return

    const response = await fetch(
      `${API_BASE}/workforce/jobs/${id}/notes`,
      { headers: { Authorization: `Bearer ${getToken()}` } }
    )
    const result = await response.json()

    if (!response.ok || !result.ok) {
      errorToast(result.error || "Unable to load job notes")
      return
    }

    setNotes(Array.isArray(result.notes) ? result.notes : [])
  }

  async function createAdditionalTarpJob() {
    if (!id || creatingAdditionalTarp || !job) return
    const confirmed = window.confirm(
      `Create a separate additional tarp job for the same customer and property as Job #${id}?\n\nThe original job and its financial records will stay unchanged. The new tarp job starts with its AI bot paused until staff approves follow-up.`
    )
    if (!confirmed) return

    setCreatingAdditionalTarp(true)
    try {
      const response = await fetch(
        `${API_BASE}/admin/job/${getTenantSlug()}/${id}/additional-tarp`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${getToken()}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({}),
        }
      )
      const result = await response.json()
      if (!response.ok || !result.ok) {
        throw new Error(result.error || "Additional tarp job could not be created")
      }
      window.location.assign(`/job/${result.job_id}`)
    } catch (err: any) {
      errorToast(err?.message || "Additional tarp job could not be created")
    } finally {
      setCreatingAdditionalTarp(false)
    }
  }

  async function loadJob() {
    if (!id) return

    const token = getToken()
    const res = await fetch(`${API_BASE}/admin/job/${getTenantSlug()}/${id}`, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    })
    const data = await res.json()

    if (!res.ok || !data.ok) {
      setError(data?.error || "Failed to load job")
      return
    }

    setJob(data.job)
    setForm(data.job)
    setStage(data.job.stage || "lead")
    setCrmSubstatus(data.job.crm_substatus || "")
    setBotPaused(Boolean(data.job.bot_paused))
    setBotPauseReason(String(data.job.bot_pause_reason || ""))
    setCrewAssignments(Array.isArray(data.crew_assignments) ? data.crew_assignments : [])

    const jobTimelineNotes = (data.timeline || []).filter((event: any) =>
      [
        "workforce_sms",
        "workforce_activity",
        "subcontractor_assigned",
        "manual_note",
        "staff_note",
        "estimate_details",
        "lead_created",
        "lead_intent_classified",
        "ai_message_sent",
        "ai_inbound_response_sent",
        "ai_message_skipped",
        "customer_reply",
        "customer_reply_alert_routed",
        "sales_intent_detected",
        "high_intent_alert_routed",
        "voice_intake_alert_routed",
        "voice_ai_response_spoken",
        "voice_ai_transcript",
        "voice_followup_sms_sent",
        "job_manually_updated",
        "manual_stage_updated",
        "production_planner_explanation_updated",
        "ai_followup_workflow_started",
        "ai_followup_workflow_restarted",
        "ai_followup_workflow_ready_paused",
        "ai_followup_paused",
        "ai_followup_unpaused",
        "calendar_stage_event_created",
        "calendar_stage_event_rescheduled",
        "calendar_event_rescheduled",
        "task_created",
        "task_rescheduled",
        "task_deleted",
        "job_archived",
        "document_package_sent",
        "document_package_signed",
      ].includes(String(event.kind || "").toLowerCase())
    )

    setNotes(jobTimelineNotes)
  }

  async function loadSubcontractors() {
    const token = getToken()

    const res = await fetch(`${API_BASE}/admin/${getTenantSlug()}/subcontractors`, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    })

    const data = await res.json()

    if (!res.ok || !data.ok) {
      errorToast(data?.error || "Failed to load subcontractors")
      return
    }

    setSubcontractors(
      Array.isArray(data.subcontractors) ? data.subcontractors : []
    )
  }

  async function assignSubcontractor() {
    if (!id) return

    if (!selectedSubcontractorId) {
      errorToast("Select a subcontractor")
      return
    }

    const token = getToken()

    const res = await fetch(
      `${API_BASE}/admin/job/${getTenantSlug()}/${id}/assign-subcontractor`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          app_user_id: Number(selectedSubcontractorId),
        }),
      }
    )

    const data = await res.json()

    if (!res.ok || !data.ok) {
      errorToast(data?.error || "Assignment failed")
      return
    }

    successToast("Subcontractor assigned")
      setWorkforceCrewRefresh(value => value + 1)
    setSelectedSubcontractorId("")
    await loadJob()
  }

  async function revokeSubcontractor(assignment: any) {
    if (!id || !assignment.app_user_id) return

    const confirmed = window.confirm(
      `Revoke ${assignment.crew_name || "this subcontractor"}'s access to this job?\\n\\n` +
      "All job records, notes, photos, documents, and history will be preserved."
    )

    if (!confirmed) return

    try {
      const token = getToken()
      const res = await fetch(
        `${API_BASE}/admin/job/${getTenantSlug()}/${id}/revoke-subcontractor`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            app_user_id: Number(assignment.app_user_id),
          }),
        }
      )

      const data = await res.json()

      if (!res.ok || !data.ok) {
        errorToast(data?.error || "Access revocation failed")
        return
      }

      successToast("Subcontractor job access revoked")
      await loadJob()
    } catch (err: any) {
      errorToast(err?.message || "Access revocation failed")
    }
  }

  const photoPreviewInFlight = useRef<Set<string>>(new Set())

  async function loadPhotoPreviews(photoAssets: any[]) {
    const token = getToken()

    const missingPhotos = photoAssets.filter(
      (asset) => !photoPreviewUrls[String(asset.id)] && !photoPreviewInFlight.current.has(String(asset.id))
    )

    if (missingPhotos.length === 0) return

    const loaded = await Promise.all(
      missingPhotos.map(async (asset) => {
        try {
          const assetUrl = asset.download_url
            ? `${API_BASE}${asset.download_url}?variant=thumb`
            : asset.url ? `${asset.url}${asset.url.includes("?") ? "&" : "?"}variant=thumb` : null

          if (!assetUrl) return null
          photoPreviewInFlight.current.add(String(asset.id))

          const res = await fetch(assetUrl, {
            headers: {
              Authorization: `Bearer ${token}`,
            },
          })

          if (!res.ok) return null

          const blob = await res.blob()

          if (!blob.type.startsWith("image/")) return null

          return [String(asset.id), URL.createObjectURL(blob)] as const
        } catch {
          return null
        } finally {
          photoPreviewInFlight.current.delete(String(asset.id))
        }
      })
    )

    const validEntries = loaded.filter(
      (entry): entry is readonly [string, string] => Boolean(entry)
    )

    if (validEntries.length === 0) return

    setPhotoPreviewUrls((current) => {
      const next = { ...current }

      validEntries.forEach(([assetId, url]) => {
        next[assetId] = url
      })

      return next
    })
  }

  async function loadAssets() {
    if (!id) return

    const token = getToken()
    const res = await fetch(`${API_BASE}/assets/${getTenantSlug()}/job/${id}`, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    })
    const data = await res.json()

    if (!res.ok || !data.ok) {
      setError(data?.error || "Failed to load files/notes")
      return
    }

    const loadedAssets = data.assets || []
    setAssets(loadedAssets)

    if (Array.isArray(data.photo_sequence)) {
      const restoredSequence: Record<string, string> = {}

      data.photo_sequence.forEach(
        (photoId: number | string, index: number) => {
          restoredSequence[String(photoId)] = String(index + 1)
        }
      )

      setPhotoSequences(restoredSequence)
    }

    const recentPhotos = loadedAssets
      .filter(
        (asset: any) =>
          asset.asset_type === "photo" ||
          String(asset.mime_type || "").startsWith("image/")
      )
      .slice(0, 3)

    // The assets effect loads gallery previews; do not request originals here.
  }

  function setField(field: string, value: string) {
    setForm((prev: any) => {
      const next = { ...prev, [field]: value }

      if (field === "address1") {
        next.address = value
      }

      return next
    })
  }

  function setCalendarField(eventId: number | string, field: string, value: string) {
    setCalendarEvents((prev) =>
      prev.map((event) => {
        if (String(event.id) !== String(eventId)) return event

        const updated = { ...event, [field]: value }

        if (field === "start_time" && value) {
          const startDate = new Date(value)
          const currentEnd = event.end_time ? new Date(event.end_time) : null
          const previousStart = event.start_time ? new Date(event.start_time) : null

          const shouldDefaultEnd =
            !event.end_time ||
            (currentEnd && previousStart && currentEnd.getTime() <= previousStart.getTime())

          if (!Number.isNaN(startDate.getTime()) && shouldDefaultEnd) {
            const endDate = new Date(startDate.getTime() + 60 * 60 * 1000)
            updated.end_time = new Date(endDate.getTime() - endDate.getTimezoneOffset() * 60000)
              .toISOString()
              .slice(0, 16)
          }
        }

        return updated
      })
    )

    setDirtyCalendarEventIds((current) => {
      const next = new Set(current)
      next.add(String(eventId))
      return next
    })
}

  function toDateTimeLocal(value: string | null | undefined) {
    if (!value) return ""
    const d = new Date(value)
    if (Number.isNaN(d.getTime())) return ""
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
  }

  async function loadTaskAssignableUsers() {
    try {
      const res = await fetch(
        `${API_BASE}/auth/${getTenantSlug()}/users`,
        {
          headers: {
            Authorization: `Bearer ${getToken()}`,
          },
        }
      )

      const data = await res.json()

      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || "Failed to load users")
      }

      setTaskAssignableUsers(
        (Array.isArray(data.users) ? data.users : [])
          .filter((user: any) => user.is_active !== false)
          .filter(
            (user: any) =>
              user.id !== null && user.id !== undefined
          )
      )
    } catch (err: any) {
      console.error("Task assignee user load failed:", err)
    }
  }

  async function loadTasks() {
    if (!id) return

    if (taskAssignableUsers.length === 0) {
      await loadTaskAssignableUsers()
    }

    const token = getToken()

    const res = await fetch(
      `${API_BASE}/tasks/${getTenantSlug()}/events`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      }
    )

    const data = await res.json()

    if (!res.ok || !data.ok) {
      errorToast(data?.error || "Failed to load tasks")
      return
    }

    const linked = (data.events || [])
      .filter((task: any) => String(task.job_id || "") === String(id))
      .sort(
        (a: any, b: any) =>
          new Date(b.created_at || 0).getTime() -
          new Date(a.created_at || 0).getTime()
      )

    setTasks(linked)
  }

  async function completeJobTask(task: any) {
    if (!task?.id || task?.completed_at) return

    if (!window.confirm(`Complete task: ${task.title || "Task"}?`)) {
      return
    }

    try {
      const res = await fetch(
        `${API_BASE}/tasks/${getTenantSlug()}/events/${task.id}/complete`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${getToken()}`,
          },
        }
      )

      const data = await res.json()

      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || "Task completion failed")
      }

      successToast("Task completed")
      await loadTasks()
    } catch (err: any) {
      errorToast(err?.message || "Task completion failed")
    }
  }

  async function createJobTask() {
    if (!id) return

    if (!taskTitle.trim()) {
      errorToast("Task title is required")
      return
    }

    if (!taskDate) {
      errorToast("Task date is required")
      return
    }

    setError("")
    setStatus("Creating task...")

    const token = getToken()

    const localNoon = new Date(`${taskDate}T12:00:00`)
    const startTime = localNoon.toISOString()

    const res = await fetch(`${API_BASE}/tasks/${getTenantSlug()}/events`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        title: taskTitle.trim(),
        job_id: Number(id),
        start_time: startTime,
        end_time: null,
        notes: taskNotes.trim(),
        event_type: taskStage || null,
        stage_classification: taskStage || null,
        assigned_user_id: taskAssignedUserId
          ? Number(taskAssignedUserId)
          : null,
        audit_source: "job_detail",
      }),
    })

    const data = await res.json()

    if (!res.ok || !data.ok) {
      errorToast(data?.error || "Task create failed")
      return
    }

    setTaskTitle("")
    setTaskDate("")
    setTaskNotes("")
    setTaskStage("")
    setTaskAssignedUserId("")

    successToast("Task created")
    await loadTasks()

    await loadTasks()
    await loadJob()
  }

  async function loadCalendarEvents() {
    if (!id) return

    const res = await fetch(`${API_BASE}/calendar/${getTenantSlug()}/events`, {
      headers: {
        Authorization: `Bearer ${getToken()}`,
      },
    })
    const data = await res.json()

    if (!res.ok || !data.ok) {
      setError(data?.error || "Failed to load calendar events")
      return
    }

    const linked = (data.events || [])
      .filter((event: any) => String(event.job_id || "") === String(id))
      .map((event: any) => ({
        ...event,
        start_time: toDateTimeLocal(event.start_time),
        end_time: toDateTimeLocal(event.end_time),
      }))

    linked.sort((a: any, b: any) => {
      const aCurrentStage =
        a.automation_managed === true &&
        a.automation_stage_key === job?.stage
      const bCurrentStage =
        b.automation_managed === true &&
        b.automation_stage_key === job?.stage

      if (aCurrentStage !== bCurrentStage) {
        return aCurrentStage ? -1 : 1
      }

      const aCreated = new Date(a.created_at || a.start_time || 0).getTime()
      const bCreated = new Date(b.created_at || b.start_time || 0).getTime()

      if (aCreated !== bCreated) {
        return bCreated - aCreated
      }

      return Number(b.id || 0) - Number(a.id || 0)
    })

    setCalendarEvents(linked)
  }

  async function saveCalendarEvent(event: any) {
    setError("")
    setStatus("Saving calendar event...")

    const res = await fetch(`${API_BASE}/calendar/${getTenantSlug()}/events/${event.id}`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${getToken()}`,
      },
      body: JSON.stringify({
        title: event.title,
        start_time: event.start_time,
        end_time: event.end_time,
        location: event.location,
        notes: event.notes,
        event_type: event.event_type,
      }),
    })

    const data = await res.json()

    if (!res.ok || !data.ok) {
      setStatus("")
      errorToast(data?.error || "Calendar update failed")
      return
    }

    successToast("Calendar event saved")
    await loadCalendarEvents()

    setDirtyCalendarEventIds((current) => {
      const next = new Set(current)
      next.delete(String(event.id))
      return next
    })
  }

  function isProductionCalendarActivity(item: any) {
    const kind = String(item?.kind || "").toLowerCase()

    return (
      kind === "calendar_stage_event_created" ||
      kind === "calendar_stage_event_rescheduled" ||
      kind === "calendar_event_rescheduled"
    )
  }

  function getActivityLabel(item: any) {
    const kind = String(item?.kind || "").toLowerCase()
    const meta = item?.meta || {}

    if (
      kind === "calendar_stage_event_created" ||
      kind === "calendar_stage_event_rescheduled" ||
      kind === "calendar_event_rescheduled"
    ) return "Production Calendar Change"

    if (
      kind === "task_created" ||
      kind === "task_rescheduled" ||
      kind === "task_deleted"
    ) return "Task Activity"

    if (!kind) return meta.author ? `Team Note — ${meta.author}` : "Team Note"

    if (kind === "workforce_sms") {
      const sender = String(meta.sender_name || meta.staff_name || meta.author || meta.from_role || "Workforce").trim()
      const recipient = String(meta.recipient_label || meta.to_name || meta.to_role || "Office").trim()
      const roleLabel = sender.toLowerCase() === "crew" ? "Crew SMS" : "Workforce SMS"
      return `${roleLabel} — ${sender} → ${recipient}`
    }
    if (
      kind.includes("ai_message") ||
      kind.includes("ai_inbound") ||
      kind.includes("voice_ai") ||
      kind.includes("voice_followup_sms") ||
      kind.includes("ai_followup")
    ) return "AI Follow-Up Engine"

    if (kind.includes("customer_reply")) {
      const sender = String(
        meta.sender_name ||
        meta.from_name ||
        meta.contact_name ||
        meta.from ||
        ""
      ).trim()

      return sender
        ? `Customer Reply — ${sender} → Good2Go`
        : "Customer Reply"
    }

    if (
      meta.note_type === "manual_sms_sent" ||
      kind.includes("manual_sms")
    ) {
      const author = String(meta.author || "").trim()
      const recipient = String(
        meta.recipient_label || ""
      ).trim()

      if (author && recipient) {
        return `Staff SMS — ${author} → ${recipient}`
      }

      if (author) return `Staff SMS — ${author}`
      if (recipient) return `Staff SMS → ${recipient}`

      return "Staff SMS"
    }
    if (kind.includes("staff_note")) return meta.author ? `Staff Note — ${meta.author}` : "Staff Note"
    if (kind.includes("voice_ai_transcript")) return "Voice AI Transcript"
    if (kind.includes("ai_message") || kind.includes("ai_inbound") || kind.includes("voice_ai")) return "AI Follow-Up Engine"
    if (kind.includes("customer_reply")) return "Customer Reply"
    if (kind.includes("estimate_details")) return "Estimate Details"
    if (kind.includes("lead_intent")) return "Lead Qualification"
    if (kind.includes("lead_created")) return "Lead Created"
    if (kind.includes("voice")) return "Voice Intake"
    if (kind === "manual_stage_updated") {
      const actor = String(
        meta.actor_name ||
        meta.actor_email ||
        meta.author ||
        ""
      ).trim()
      return actor ? `Stage Change — ${actor}` : "Stage Change"
    }
    if (kind.includes("job_manually_updated")) return "Manual Update"
    if (kind.includes("production_planner_explanation_updated")) return "Production Planner"
    if (kind.includes("job_archived")) return "Archived"
    if (kind.includes("alert")) return "Owner Alert"
    if (kind.includes("sales_intent")) return "Sales Intent"
    if (kind.includes("manual_note") || kind.includes("staff_note"))
      return meta.author ? `Team Note — ${meta.author}` : "Team Note"

    return kind.replaceAll("_", " ").toUpperCase()
  }

  function getWorkforceActivityDisplayLabel(item: any): string {
    const original = getActivityLabel(item)
    if (language !== "es") return original

    const labels: Record<string, string> = {
      "Production Calendar Change": "Cambio en calendario de producción",
      "Task Activity": "Actividad de tareas",
      "Team Note": "Nota del equipo",
      "Staff SMS": "SMS del personal",
      "Crew SMS": "SMS de cuadrilla",
      "Workforce SMS": "SMS del equipo",
      "Stage Change": "Cambio de etapa",
      "Staff Note": "Nota del personal",
      "Voice AI Transcript": "Transcripción de voz de IA",
      "AI Follow-Up Engine": "Seguimiento de IA",
      "Customer Reply": "Respuesta del cliente",
      "Estimate Details": "Detalles del presupuesto",
      "Lead Qualification": "Calificación del cliente potencial",
      "Lead Created": "Cliente potencial creado",
      "Voice Intake": "Recepción por voz",
      "Manual Update": "Actualización manual",
      "Production Planner": "Planificador de producción",
      "Archived": "Archivado",
      "Owner Alert": "Alerta del propietario",
      "Sales Intent": "Intención de compra",
    }

    const separator = original.indexOf(" — ")
    const base = separator >= 0
      ? original.slice(0, separator)
      : original
    const detail = separator >= 0
      ? original.slice(separator)
      : ""

    const translated = labels[base]
    if (!translated) return original
    return `${translated}${detail}`
  }

  function getActivityAttribution(item: any) {
    const kind = String(item?.kind || "").toLowerCase()
    const meta = item?.meta || item?.metadata || {}

    const actor =
      meta.actor_name ||
      meta.actor_email ||
      meta.staff_name ||
      meta.user_name ||
      meta.author ||
      null

    if (actor && (kind === "staff_note" || kind === "manual_note" || !kind)) {
      return `Entered by ${actor}`
    }

    if (
      (
        kind === "calendar_stage_event_rescheduled" ||
        kind === "calendar_event_rescheduled"
      ) &&
      actor
    ) {
      return `By ${actor}`
    }

    if (
      kind === "calendar_stage_event_created" &&
      !actor &&
      meta.source === "stage_calendar_automation"
    ) {
      return "Created automatically from production stage"
    }

    return null
  }

  function getActivityBadgeStyle(item: any): CSSProperties {
    const kind = String(item?.kind || "").toLowerCase()
    const meta = item?.meta || item?.metadata || {}
    const label = getActivityLabel(item).toLowerCase()

    if (
      kind.includes("ai_message") ||
      kind.includes("ai_inbound") ||
      kind.includes("voice_ai") ||
      kind.includes("voice_followup_sms") ||
      kind.includes("ai_followup") ||
      label.includes("ai")
    ) {
      return {
        ...badge,
        background: "#1d4ed8",
        color: "#ffffff",
      }
    }

    // Preserve historical event metadata while distinguishing communication roles.
    if (kind === "workforce_sms") {
      return { ...badge, background: "#7c3aed", color: "#ffffff" }
    }
    if (kind.includes("customer_reply")) {
      return { ...badge, background: "#0f766e", color: "#ffffff" }
    }
    if (meta.note_type === "manual_sms_sent" || kind.includes("manual_sms")) {
      return { ...badge, background: "#0369a1", color: "#ffffff" }
    }
    if (kind.includes("staff_note") || kind.includes("manual_note") || !kind) {
      return { ...badge, background: "#15803d", color: "#ffffff" }
    }

    const eventStage =
      meta.stage_at_event ||
      item?.stage_at_event ||
      (kind === "manual_stage_updated" ? meta.stage : null) ||
      item?.stage_classification ||
      meta.stage_classification ||
      item?.event_type ||
      meta.event_type ||
      null

    if (eventStage) {
      const presentation = stagePresentation(String(eventStage))
      return {
        ...badge,
        background: presentation.backgroundColor,
        color: presentation.color,
        border: `1px solid ${presentation.borderColor}`,
      }
    }

    if (label.includes("task activity")) {
      const presentation = taskActivityPresentation(item)
      return {
        ...badge,
        background: presentation.backgroundColor,
        color: presentation.color,
      }
    }

    const neutral = stagePresentation(null)
    return {
      ...badge,
      background: neutral.backgroundColor,
      color: neutral.color,
      border: `1px solid ${neutral.borderColor}`,
    }
  }


  async function saveCustomerClaimData() {
    if (!id) return

    setError("")
    setStatus("Saving...")

    const res = await fetch(`${API_BASE}/admin/job/${getTenantSlug()}/${id}/update`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${getToken()}`,
      },
      body: JSON.stringify(form),
    })

    const data = await res.json()

    if (!res.ok || !data.ok) {
      setStatus("")
      errorToast(data?.error || "Save failed")
      return
    }

    successToast("Customer / claim data saved")
    setIsEditing(false)
    await loadJob()
  }

  async function archiveCustomerFile() {
    if (!id) return

    const ok = window.confirm(
      "Archive this customer file? This will remove it from the active dashboard, pause the bot, and cancel pending follow-ups for this job."
    )

    if (!ok) return

    setError("")
    setStatus("Archiving customer file...")

    const res = await fetch(`${API_BASE}/admin/job/${getTenantSlug()}/${id}/archive`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "Archived from Job Detail screen" }),
    })

    const data = await res.json()

    if (!res.ok || !data.ok) {
      setStatus("")
      errorToast(data?.error || "Archive failed")
      return
    }

    successToast("Customer file archived and follow-ups cancelled")
    await loadJob()
  }

  function cancelEdit() {
    setForm(job || {})
    setIsEditing(false)
    setError("")
    setStatus("")
  }

  async function mobilizeOnly() {
    if (!id || completingTarp || job?.stage !== "tarp") return
    if (!["no_tarp_needed", "homeowner_already_installed"].includes(tarpMobilizeReason)) {
      errorToast(language === "es" ? "Seleccione un motivo" : "Select a reason")
      return
    }

    const reasonLabel = tarpMobilizeReason === "no_tarp_needed"
      ? (language === "es" ? "No se necesita lona" : "No tarp needed")
      : (language === "es" ? "El propietario ya instaló la lona" : "Homeowner already installed tarp")

    if (!window.confirm(
      language === "es"
        ? `¿Registrar solo movilización? Motivo: ${reasonLabel}. No se registrará lona instalada.`
        : `Record mobilization only? Reason: ${reasonLabel}. No installed tarp will be recorded.`
    )) return

    setCompletingTarp(true)
    try {
      const response = await fetch(
        `${API_BASE}/admin/job/${getTenantSlug()}/${id}/complete-tarp`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${getToken()}`,
          },
          body: JSON.stringify({
            completion_outcome: "mobilization_only",
            mobilization_reason: tarpMobilizeReason,
            notes: tarpNotes.trim(),
          }),
        }
      )
      const result = await response.json()
      if (!response.ok || !result.ok) {
        throw new Error(result.error || "Mobilization could not be recorded")
      }
      setTarpMobilizeReason("")
      setTarpNotes("")
      successToast(language === "es" ? "Movilización registrada" : "Mobilization recorded")
      await loadJob()
    } catch (err: any) {
      errorToast(err?.message || "Mobilization could not be recorded")
    } finally {
      setCompletingTarp(false)
    }
  }

  async function completeTarp() {
    if (!id || completingTarp || job?.stage !== "tarp") return

    const installed = Number(tarpSquareFeet)
    const bags = Number(tarpSandbags)

    if (!tarpSquareFeet.trim() || !Number.isFinite(installed) || installed <= 0 ||
        !tarpSandbags.trim() || !Number.isSafeInteger(bags) || bags < 0) {
      errorToast("Enter positive installed square footage and a valid sandbag count")
      return
    }

    if (!window.confirm(
      `Mark this tarp complete?\\n\\nInstalled: ${installed} sq ft\\nSandbags: ${bags}\\n\\nThis action will be recorded in Job Activity.`
    )) return

    setCompletingTarp(true)
    try {
      const response = await fetch(
        `${API_BASE}/admin/job/${getTenantSlug()}/${id}/complete-tarp`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${getToken()}`,
          },
          body: JSON.stringify({
            installed_square_feet: installed,
            sandbags: bags,
            notes: tarpNotes.trim(),
          }),
        }
      )
      const result = await response.json()
      if (!response.ok || !result.ok) {
        throw new Error(result.error || "Tarp completion failed")
      }
      setTarpSquareFeet("")
      setTarpSandbags("")
      setTarpNotes("")
      successToast("Tarp completion recorded")
      await loadJob()
    } catch (err: any) {
      errorToast(err?.message || "Tarp completion failed")
    } finally {
      setCompletingTarp(false)
    }
  }

  async function closeTarpAdministratively() {
    if (!id || closingTarpAdministratively || job?.stage !== "tarp") return

    const reason = tarpOverrideReason.trim()
    if (reason.length < 10) {
      errorToast("Provide a reason of at least 10 characters")
      return
    }

    if (!window.confirm(
      "Administratively close this tarp without verified quantities or photos? " +
      "The exception and your identity will be permanently recorded."
    )) return

    setClosingTarpAdministratively(true)
    try {
      const response = await fetch(
        `${API_BASE}/admin/job/${getTenantSlug()}/${id}/complete-tarp`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${getToken()}`,
          },
          body: JSON.stringify({
            administrative_override: true,
            override_reason: reason,
          }),
        }
      )

      const result = await response.json()
      if (!response.ok || !result.ok) {
        throw new Error(result.error || "Administrative closure failed")
      }

      setTarpOverrideReason("")
      successToast("Tarp administratively closed")
      await loadJob()
    } catch (err: any) {
      errorToast(err?.message || "Administrative closure failed")
    } finally {
      setClosingTarpAdministratively(false)
    }
  }

  function tarpOverrideForm() {
    if (job?.stage !== "tarp" ||
        !["tenant_admin", "platform_owner"].includes(String(currentUser?.role))) {
      return null
    }

    return (
      <section style={card}>
        <h2>Administrative Close Tarp</h2>
        <p>
          Use only when work must be closed without complete documentation.
          This records an exception, not verified quantities or photos.
          Financial decisions remain in FOM.
        </p>
        <label style={label}>Reason for administrative closure *</label>
        <textarea
          style={textarea}
          maxLength={5000}
          value={tarpOverrideReason}
          onChange={e => setTarpOverrideReason(e.target.value)}
          placeholder="Explain why the tarp is being closed without required documentation."
        />
        <button
          type="button"
          style={button}
          disabled={closingTarpAdministratively || tarpOverrideReason.trim().length < 10}
          onClick={() => void closeTarpAdministratively()}
        >
          {closingTarpAdministratively
            ? "Recording administrative closure..."
            : "Administrative Close Tarp"}
        </button>
      </section>
    )
  }

  function tarpCompletionForm() {
    if (job?.stage !== "tarp") return null

    return (
      <section style={card}>
        <h2>{language === "es" ? "Marcar lona como completada" : "Mark Tarp Complete"}</h2>
        <p>{language === "es" ? "Registre las cantidades instaladas. La finalización se guardará en la actividad del trabajo." : "Record installed quantities. Completion will be saved in Job Activity."}</p>
        <div style={grid2}>
          <div>
            <label style={label}>{language === "es" ? "Pies cuadrados instalados *" : "Installed Square Feet *"}</label>
            <input
              type="number"
              min="0.01"
              step="any"
              style={input}
              value={tarpSquareFeet}
              onChange={e => setTarpSquareFeet(e.target.value)}
            />
          </div>
          <div>
            <label style={label}>{language === "es" ? "Cantidad de sacos de arena *" : "Number of Sandbags *"}</label>
            <input
              type="number"
              min="0"
              step="1"
              style={input}
              value={tarpSandbags}
              onChange={e => setTarpSandbags(e.target.value)}
            />
          </div>
        </div>
        <label style={label}>{language === "es" ? "Notas de finalización (opcional)" : "Completion Notes (optional)"}</label>
        <textarea
          style={textarea}
          value={tarpNotes}
          onChange={e => setTarpNotes(e.target.value)}
        />
        <button
          type="button"
          style={button}
          disabled={completingTarp}
          onClick={() => void completeTarp()}
        >
          {completingTarp ? (language === "es" ? "Registrando finalización..." : "Recording completion...") : (language === "es" ? "Marcar lona como completada" : "Mark Tarp Complete")}
        </button>

        <hr style={{ margin: "24px 0" }} />
        <h3>{language === "es" ? "Solo movilización" : "Mobilize Only"}</h3>
        <p>{language === "es"
          ? "Se acudió al trabajo, pero no se instaló una lona."
          : "Crew mobilized, but no tarp was installed."}</p>
        <label style={label}>
          {language === "es" ? "Motivo obligatorio *" : "Required Reason *"}
        </label>
        <select
          style={input}
          value={tarpMobilizeReason}
          onChange={e => setTarpMobilizeReason(e.target.value)}
        >
          <option value="">{language === "es" ? "Seleccione un motivo" : "Select a reason"}</option>
          <option value="no_tarp_needed">{language === "es" ? "No se necesita lona" : "No tarp needed"}</option>
          <option value="homeowner_already_installed">{language === "es" ? "El propietario ya instaló la lona" : "Homeowner already installed tarp"}</option>
        </select>
        <button
          type="button"
          style={{ ...button, marginTop: 12 }}
          disabled={completingTarp || !tarpMobilizeReason}
          onClick={() => void mobilizeOnly()}
        >
          {completingTarp
            ? (language === "es" ? "Guardando..." : "Saving...")
            : (language === "es" ? "Registrar solo movilización" : "Record Mobilize Only")}
        </button>
      </section>
    )
  }

  async function saveStage() {
    if (!id) return
    if (stage === "tarp_complete" && job?.stage === "tarp") {
      errorToast("Use Mark Tarp Complete to record required quantities")
      return
    }

    const pauseReason = botPauseReason.trim()

    if (botPaused && !pauseReason) {
      errorToast("Pause reason is required when pausing AI Follow-Up")
      return
    }

    setError("")
    setStatus("Saving stage...")

    const token = getToken()

    const res = await fetch(`${API_BASE}/admin/${getTenantSlug()}/jobs/${id}/stage`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        stage,
        crm_substatus: crmSubstatus,
        bot_paused: botPaused,
        bot_pause_reason: botPaused ? pauseReason : null,
      }),
    })

    const data = await res.json()

    if (!res.ok || !data.ok) {
      setStatus("")
      errorToast(data?.error || "Save stage failed")
      return
    }

    successToast("Stage saved")
    await loadJob()
  }

  async function applyIntakeDecision(nextStage: string, note: string) {
    if (!id) return

    setError("")
    setStatus("Saving intake decision...")

    const res = await fetch(`${API_BASE}/admin/job/${getTenantSlug()}/${id}/update`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${getToken()}`,
      },
      body: JSON.stringify({
        stage: nextStage,
        note,
      }),
    })

    const data = await res.json()

    if (!res.ok || !data.ok) {
      setStatus("")
      errorToast(data?.error || "Intake decision failed")
      return
    }

    setStage(nextStage)
    successToast("Intake decision saved")
    await loadJob()
  }


  useEffect(() => {
    if (!id || !getToken()) return
    let cancelled = false
    setSmsSelectedRecipients([])

    fetch(`${API_BASE}/assets/${getTenantSlug()}/job/${id}/sms-recipients`, {
      headers: { Authorization: `Bearer ${getToken()}` }
    })
      .then(async response => {
        const data = await response.json()
        if (!response.ok || !data.ok) {
          throw new Error(data.error || "Unable to load SMS recipients")
        }
        return data
      })
      .then(data => {
        if (cancelled) return
        const recipients = Array.isArray(data.recipients) ? data.recipients : []
        setSmsRecipients(recipients)
        setSmsSelectedRecipients(previous =>
          previous.filter(key =>
            recipients.some((r: {type:string;id:number}) =>
              `${r.type}:${r.id}` === key
            )
          )
        )
      })
      .catch(err => {
        if (cancelled) return
        setSmsRecipients([])
        setSmsSelectedRecipients([])
        console.error("SMS recipient lookup:", err)
      })

    return () => { cancelled = true }
  }, [id])

  function toggleSmsRecipient(key: string) {
    if (smsSendingRef.current) return
    setSmsSelectedRecipients(previous =>
      previous.includes(key)
        ? previous.filter(value => value !== key)
        : [...previous, key]
    )
  }

  async function sendManualSms() {
    if (!id || smsSendingRef.current) return

    const messageBody = smsText.trim()
    const jobPrefix = `Job #${id}: `
    const message = `${jobPrefix}${messageBody}`
    const selected = [...new Set(smsSelectedRecipients)]
    const eligible = new Set(
      smsRecipients.map(r => `${r.type}:${r.id}`)
    )

    if (!messageBody) {
      errorToast("Type a text message first")
      return
    }

    if (message.length > 1500) {
      errorToast("SMS cannot exceed 1,500 characters")
      return
    }

    if (!selected.length || selected.some(key => !eligible.has(key))) {
      errorToast("Select authorized SMS recipients")
      return
    }

    const jobId = id
    const tenantSlug = getTenantSlug()
    const token = getToken()

    if (!token) {
      errorToast("Authentication required")
      return
    }

    smsSendingRef.current = true
    setSmsSending(true)
    setError("")
    setStatus(`Sending text to ${selected.length} recipient(s)...`)

    const failedRecipientIds: string[] = []
    const failureDetails: string[] = []
    let successful = 0

    try {
      for (const key of selected) {
        const recipient = smsRecipients.find(
          r => `${r.type}:${r.id}` === key
        )

        if (!recipient) {
          failedRecipientIds.push(key)
          failureDetails.push(`${key}: recipient unavailable`)
          continue
        }

        try {
          const response = await fetch(
            `${API_BASE}/assets/${tenantSlug}/job/${jobId}/send-sms`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${token}`,
              },
              body: JSON.stringify({
                message,
                recipient_type: recipient.type,
                recipient_id: recipient.id,
              }),
            }
          )

          const data = await response.json()

          if (!response.ok || !data.ok) {
            throw new Error(data?.error || "Send rejected")
          }

          successful += 1
        } catch (err) {
          failedRecipientIds.push(key)
          failureDetails.push(
            `${recipient.label}: ${
              err instanceof Error ? err.message : "Send failed"
            }`
          )
        }
      }

      if (failedRecipientIds.length) {
        setSmsSelectedRecipients(failedRecipientIds)
        setSmsText(messageBody)
        setStatus("")
        errorToast(
          `${successful} of ${selected.length} SMS requests succeeded; ` +
          `${failedRecipientIds.length} failed. ` +
          failureDetails.join("; ")
        )
      } else {
        setSmsSelectedRecipients([])
        setSmsText("")
        setStatus("")
        successToast(
          `${successful} SMS request(s) accepted`
        )
      }

      if (successful) {
        try {
          await loadJob()
        } catch (err) {
          console.error("SMS sent, but job refresh failed:", err)
        }
      }
    } finally {
      smsSendingRef.current = false
      setSmsSending(false)
      setStatus("")
    }
  }

  async function addNote() {
    if (!id) return
    if (!noteText.trim()) {
      errorToast("Type a note first")
      return
    }

    setError("")
    setStatus("Adding note...")

    const token = getToken()
    const res = await fetch(currentUser?.role === "subcontractor"
      ? `${API_BASE}/workforce/jobs/${id}/notes`
      : `${API_BASE}/assets/${getTenantSlug()}/job/${id}/notes`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        message: noteText,
      }),
    })

    const data = await res.json()

    if (!res.ok || !data.ok) {
      setStatus("")
      errorToast(data?.error || "Add note failed")
      return
    }

    setNoteText("")
    successToast("Note added")
    if (currentUser?.role === "subcontractor") {
      await loadWorkforceNotes()
    } else {
      await loadJob()
      await loadAssets()
    }
  }

  async function deleteNote(noteId: number | string) {
    if (!id) return
    if (!window.confirm("Delete this note?")) return

    const res = await fetch(`${API_BASE}/assets/${getTenantSlug()}/job/${id}/notes/${noteId}`, {
      method: "DELETE",
    })

    const data = await res.json()

    if (!res.ok || !data.ok) {
      errorToast(data?.error || "Delete note failed")
      return
    }

    successToast("Note deleted")
    await loadAssets()
  }

  async function uploadFiles() {
    if (uploadInFlightRef.current) {
      return
    }

    if (!id || !files || files.length === 0) {
      errorToast("Choose one or more files first")
      return
    }

    const selectedFiles = Array.from(files)
    const totalBytes = selectedFiles.reduce((sum, file) => sum + file.size, 0)
    const totalMb = totalBytes / 1024 / 1024

    if (totalMb > 100) {
      errorToast(`Selected files total ${totalMb.toFixed(1)} MB. Current upload limit is 100 MB per request.`)
      return
    }

    uploadInFlightRef.current = true
    setIsUploading(true)

    const initialUploadProgress =
      `Uploading ${selectedFiles.length} file(s), ${totalMb.toFixed(1)} MB total...`

    setError("")
    setStatus(initialUploadProgress)
    setUploadProgress(initialUploadProgress)

    try {
      const token = getToken()
      let uploadedCount = 0

      for (const [index, file] of selectedFiles.entries()) {
        const formData = new FormData()
        formData.append("asset_category", uploadCategory)
        formData.append("note", fileDescriptions[index]?.trim() || "")
        formData.append("file", file)

        const currentUploadProgress =
        `Uploading file ${index + 1} of ${selectedFiles.length}: ${file.name}`

      setStatus(currentUploadProgress)
      setUploadProgress(currentUploadProgress)

        const res = await fetch(
          `${API_BASE}/assets/${getTenantSlug()}/job/${id}/upload`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
            },
            body: formData,
          }
        )

        const text = await res.text()
        let data: any = {}

        try {
          data = text ? JSON.parse(text) : {}
        } catch {
          data = {
            error:
              text ||
              "Upload failed without a readable server response",
          }
        }

        if (!res.ok || !data.ok) {
          setStatus("")
          errorToast(
            data?.error ||
              `Upload failed for ${file.name} with status ${res.status}`
          )
          return
        }

        uploadedCount += data.uploaded?.length || 0
      }

      setFiles(null)
      setFileDescriptions({})
      successToast(`Uploaded ${uploadedCount} file(s) successfully`)
      await loadAssets()
    } catch (err: any) {
      setStatus("")
      errorToast(err?.message || "Upload failed. Large files may require a stronger upload path.")
    } finally {
      uploadInFlightRef.current = false
      setIsUploading(false)
      setUploadProgress("")
      setStatus("")
    }
  }

  async function savePhotoSequence() {
    if (!id) return

    const photos = assets.filter(
      (asset: any) =>
        asset.asset_type === "photo" ||
        String(asset.mime_type || "").startsWith("image/")
    )

    const requested: Array<{
      asset: any
      sequence: number
    }> = []

    for (const asset of photos) {
      const raw = String(
        photoSequences[String(asset.id)] || ""
      ).trim()

      if (!raw) continue

      const sequence = Number(raw)

      if (!Number.isInteger(sequence) || sequence <= 0) {
        errorToast(
          `Photo Sequence must be a positive whole number. Check ${asset.note || asset.original_name || "the selected photo"}.`
        )
        return
      }

      requested.push({ asset, sequence })
    }

    if (requested.length === 0) {
      errorToast("Enter a Photo Sequence for at least one photo")
      return
    }

    const duplicateSequences = requested
      .map((item) => item.sequence)
      .filter(
        (sequence, index, all) =>
          all.indexOf(sequence) !== index
      )

    if (duplicateSequences.length > 0) {
      const duplicates = Array.from(
        new Set(duplicateSequences)
      ).sort((a, b) => a - b)

      errorToast(
        `Duplicate Photo Sequence number${duplicates.length === 1 ? "" : "s"}: ${duplicates.join(", ")}`
      )
      return
    }

    requested.sort((a, b) => a.sequence - b.sequence)

    setSavingPhotoSequence(true)

    try {
      const token = getToken()

      const res = await fetch(
        `${API_BASE}/assets/${getTenantSlug()}/job/${id}/photo-sequence`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            photo_ids: requested.map((item) =>
              Number(item.asset.id)
            ),
          }),
        }
      )

      const data = await res.json()

      if (!res.ok || !data.ok) {
        errorToast(data?.error || "Photo sequence save failed")
        return
      }

      successToast(
        `Saved photo sequence with ${requested.length} photo${requested.length === 1 ? "" : "s"}`
      )
    } catch (err: any) {
      errorToast(err?.message || "Photo sequence save failed")
    } finally {
      setSavingPhotoSequence(false)
    }
  }

  async function generatePhotoReport() {
    if (!id) return

    const photos = assets.filter(
      (asset: any) =>
        asset.asset_type === "photo" ||
        String(asset.mime_type || "").startsWith("image/")
    )

    const requested: Array<{
      asset: any
      sequence: number
    }> = []

    for (const asset of photos) {
      const raw = String(photoSequences[String(asset.id)] || "").trim()

      if (!raw) continue

      const sequence = Number(raw)

      if (!Number.isInteger(sequence) || sequence <= 0) {
        errorToast(
          `Photo Sequence must be a positive whole number. Check ${asset.note || asset.original_name || "the selected photo"}.`
        )
        return
      }

      requested.push({ asset, sequence })
    }

    if (requested.length === 0) {
      errorToast("Enter a Photo Sequence for at least one photo")
      return
    }

    const duplicateSequences = requested
      .map((item) => item.sequence)
      .filter(
        (sequence, index, all) =>
          all.indexOf(sequence) !== index
      )

    if (duplicateSequences.length > 0) {
      const duplicates = Array.from(
        new Set(duplicateSequences)
      ).sort((a, b) => a - b)

      errorToast(
        `Duplicate Photo Sequence number${duplicates.length === 1 ? "" : "s"}: ${duplicates.join(", ")}`
      )
      return
    }

    requested.sort((a, b) => a.sequence - b.sequence)

    setGeneratingPhotoReport(true)

    try {
      const token = getToken()

      const res = await fetch(
        `${API_BASE}/assets/${getTenantSlug()}/job/${id}/photo-report`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            photo_ids: requested.map((item) =>
              Number(item.asset.id)
            ),
            photo_edits: requested.map((item) => ({
              photo_id: Number(item.asset.id),
              rotation: photoRotations[String(item.asset.id)] || 0,
              location: photoLocations[String(item.asset.id)] || "",
            })),
          }),
        }
      )

      const data = await res.json()

      if (!res.ok || !data.ok) {
        errorToast(data?.error || "Photo report generation failed")
        return
      }

      successToast(
        `Photo report generated with ${requested.length} photo${requested.length === 1 ? "" : "s"} and saved to Documents`
      )

      setPhotoSequences({})
      setPhotoRotations({})
      setPhotoLocations({})
      await loadAssets()
    } catch (err: any) {
      errorToast(err?.message || "Photo report generation failed")
    } finally {
      setGeneratingPhotoReport(false)
    }
  }

  async function downloadSequencedPhotos() {
    if (!id) return

    setDownloadingPhotos(true)

    try {
      const token = getToken()
      const tenantSlug =
        getTenantSlug()

      const res = await fetch(
        `${API_BASE}/assets/${tenantSlug}/job/${id}/photo-download`,
        {
          headers: {
            Authorization:
              `Bearer ${token}`,
          },
        }
      )

      if (!res.ok) {
        let message =
          "Photo download failed"

        try {
          const data =
            await res.json()

          message =
            data?.error ||
            message
        } catch {
          // Preserve generic error for non-JSON responses.
        }

        errorToast(message)
        return
      }

      const contentType =
        String(
          res.headers.get(
            "Content-Type"
          ) || ""
        ).toLowerCase()

      if (
        contentType.includes(
          "application/json"
        )
      ) {
        const data =
          await res.json()

        if (
          !data?.ok ||
          data?.mode !==
            "individual" ||
          !Array.isArray(data?.files) ||
          data.files.length === 0
        ) {
          errorToast(
            data?.error ||
            "Photo download failed"
          )
          return
        }

        for (
          let index = 0;
          index < data.files.length;
          index += 1
        ) {
          const file =
            data.files[index]

          const assetId =
            Number(file?.asset_id)

          const filename =
            String(
              file?.filename ||
              `Photo_${index + 1}.jpg`
            )

          if (
            !Number.isInteger(assetId) ||
            assetId <= 0
          ) {
            throw new Error(
              "Navigator returned an invalid photo download"
            )
          }

          const fileRes =
            await fetch(
              `${API_BASE}/assets/${tenantSlug}/file/${assetId}`,
              {
                headers: {
                  Authorization:
                    `Bearer ${token}`,
                },
              }
            )

          if (!fileRes.ok) {
            throw new Error(
              `Photo ${index + 1} download failed`
            )
          }

          const blob =
            await fileRes.blob()

          const objectUrl =
            URL.createObjectURL(blob)

          const link =
            document.createElement("a")

          link.href =
            objectUrl

          link.download =
            filename

          document.body.appendChild(
            link
          )

          link.click()
          link.remove()

          window.setTimeout(
            () =>
              URL.revokeObjectURL(
                objectUrl
              ),
            1500
          )

          if (
            index <
            data.files.length - 1
          ) {
            await new Promise(
              (resolve) =>
                window.setTimeout(
                  resolve,
                  200
                )
            )
          }
        }

        successToast(
          `Downloaded ${data.files.length} sequenced photo${data.files.length === 1 ? "" : "s"}`
        )

        return
      }

      const blob =
        await res.blob()

      const disposition =
        res.headers.get(
          "Content-Disposition"
        ) || ""

      const filenameMatch =
        disposition.match(
          /filename="?([^"]+)"?/i
        )

      const filename =
        filenameMatch?.[1] ||
        `Job_${id}_Photos.zip`

      const objectUrl =
        URL.createObjectURL(blob)

      const link =
        document.createElement("a")

      link.href =
        objectUrl

      link.download =
        filename

      document.body.appendChild(
        link
      )

      link.click()
      link.remove()

      window.setTimeout(
        () =>
          URL.revokeObjectURL(
            objectUrl
          ),
        1500
      )

      successToast(
        "Sequenced photos downloaded as ZIP"
      )
    } catch (err: any) {
      errorToast(
        err?.message ||
        "Photo download failed"
      )
    } finally {
      setDownloadingPhotos(false)
    }
  }

  async function openFile(asset: any) {
    const viewingWindow = window.open("", "_blank")

    if (!viewingWindow) {
      errorToast("Allow pop-ups for Navigator to view files")
      return
    }

    viewingWindow.document.title = "Opening file..."
    viewingWindow.document.body.innerHTML =
      '<p style="font-family: sans-serif; padding: 24px;">Opening file...</p>'

    try {
      const token = getToken()
      const assetUrl = asset.download_url
        ? `${API_BASE}${asset.download_url}`
        : asset.url

      if (!assetUrl) {
        viewingWindow.close()
        errorToast("File URL is unavailable")
        return
      }

      const res = await fetch(assetUrl, {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      })

      if (!res.ok) {
        let message = "Open file failed"

        try {
          const data = await res.json()
          message = data?.error || message
        } catch {
          // Preserve the generic error when the response is not JSON.
        }

        viewingWindow.close()
        errorToast(message)
        return
      }

      const blob = await res.blob()
      const objectUrl = URL.createObjectURL(blob)

      viewingWindow.location.replace(objectUrl)

      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60000)
    } catch (err: any) {
      viewingWindow.close()
      errorToast(err?.message || "Open file failed")
    }
  }

  async function saveAssetMetadata(assetId: number | string) {
    if (!id) return

    const token = getToken()
    const res = await fetch(
      `${API_BASE}/assets/${getTenantSlug()}/job/${id}/file/${assetId}/metadata`,
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          note: editingAssetNote,
          asset_category: editingAssetCategory,
        }),
      }
    )

    const data = await res.json()

    if (!res.ok || !data.ok) {
      errorToast(data?.error || "Update file details failed")
      return
    }

    setEditingAssetId(null)
    setEditingAssetNote("")
    setEditingAssetCategory("Documents")
    successToast("File details updated")
    await loadAssets()
  }

  async function deletePhoto(assetId: number | string) {
    if (!id) return

    const spanish = language === "es"
    const confirmed = window.confirm(
      spanish
        ? "¿Eliminar esta foto permanentemente? Esta acción no se puede deshacer."
        : "Permanently delete this photo? This cannot be undone."
    )
    if (!confirmed) return

    try {
      const res = await fetch(
        `${API_BASE}/assets/${getTenantSlug()}/job/${id}/photo/${assetId}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${getToken()}` },
        }
      )
      const data = await res.json()

      if (!res.ok || !data.ok) {
        errorToast(data?.error || (
          spanish ? "No se pudo eliminar la foto" : "Unable to delete photo"
        ))
        return
      }

      setPhotoZoom(1)
      setSelectedPhotoId((current) => {
        if (current !== String(assetId)) return current
        const photos = assets.filter(
          (asset: any) =>
            asset.asset_type === "photo" ||
            String(asset.mime_type || "").startsWith("image/")
        )
        const index = photos.findIndex(
          (asset: any) => String(asset.id) === String(assetId)
        )
        const following = photos[index + 1] || photos[index - 1]
        return following ? String(following.id) : null
      })
      successToast(spanish ? "Foto eliminada" : "Photo deleted")
      await loadAssets()
    } catch {
      errorToast(spanish ? "No se pudo eliminar la foto" : "Unable to delete photo")
    }
  }

  async function deleteFile(assetId: number | string) {
    if (!id) return
    if (!window.confirm("Delete this file/photo?")) return

    const res = await fetch(`${API_BASE}/assets/${getTenantSlug()}/job/${id}/file/${assetId}`, {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${getToken()}`,
      },
    })

    const data = await res.json()

    if (!res.ok || !data.ok) {
      errorToast(data?.error || "Delete file failed")
      return
    }

    successToast("File deleted")
    await loadAssets()
  }

  useEffect(() => {
    getMe()
      .then((user) => {
        setCurrentUser(user)

        if (
          user &&
          ["platform_owner", "tenant_admin", "admin", "manager"].includes(user.role)
        ) {
          void loadSubcontractors()
        }
      })
      .catch(() => setCurrentUser(null))
  }, [])

  useEffect(() => {
    loadJob()
  }, [id])

  useEffect(() => {

    const photos = assets.filter(
      (asset: any) =>
        asset.asset_type === "photo" ||
        String(asset.mime_type || "").startsWith("image/")
    )

    void loadPhotoPreviews(photos)
  }, [assets])

  useEffect(() => {
    if (!currentUser) {
      return
    }

    loadAssets()

    if (currentUser.role === "subcontractor") {
      void loadWorkforceNotes()
    } else {
      loadCalendarEvents()
      loadTasks()
    }
  }, [id, currentUser])

  useEffect(() => {
    if (!selectedPhotoId || originalPhotoUrls[selectedPhotoId]) return
    const asset = assets.find((item: any) => String(item.id) === selectedPhotoId)
    if (!asset) return

    let cancelled = false
    const photoId = selectedPhotoId
    const url = asset.download_url ? `${API_BASE}${asset.download_url}` : asset.url
    if (!url) return

    void (async () => {
      try {
        const response = await fetch(url, {
          headers: { Authorization: `Bearer ${getToken()}` },
        })
        if (!response.ok) return
        const objectUrl = URL.createObjectURL(await response.blob())
        if (cancelled) { URL.revokeObjectURL(objectUrl); return }
        originalPhotoUrlsRef.current[photoId] = objectUrl
        setOriginalPhotoUrls(current => ({ ...current, [photoId]: objectUrl }))
      } catch {
        // Full-resolution inspection must never silently use a thumbnail.
      }
    })()

    return () => { cancelled = true }
  }, [selectedPhotoId, assets, originalPhotoUrls])

  useEffect(() => () => {
    Object.values(originalPhotoUrlsRef.current).forEach(url => URL.revokeObjectURL(url))
  }, [])

  function openPhoto(asset: any) {
    setPhotoZoom(1)
    setSelectedPhotoId(String(asset.id))
  }

  function renderPhotoViewer() {
    if (!selectedPhotoId) return null

    const photos = assets.filter(
      (asset: any) =>
        asset.asset_type === "photo" ||
        String(asset.mime_type || "").startsWith("image/")
    )
    const index = photos.findIndex(
      (asset: any) => String(asset.id) === selectedPhotoId
    )
    if (index < 0) return null

    const photo = photos[index]
    const previous = photos[index - 1]
    const next = photos[index + 1]
    const spanish = language === "es"

    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label={spanish ? "Visor de fotos" : "Photo viewer"}
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 20000,
          background: "rgba(0,0,0,0.94)",
          color: "#fff",
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          alignItems: "center",
          gap: 16,
          padding: 18,
          boxSizing: "border-box",
        }}
      >
        <strong>
          {spanish ? "Foto" : "Photo"} {index + 1} / {photos.length}
        </strong>
        <div style={{
          width: "min(94vw, 1200px)",
          maxHeight: "72vh",
          overflow: "auto",
          textAlign: "center",
        }}>
          {originalPhotoUrls[String(photo.id)] ? (
            <img
              src={originalPhotoUrls[String(photo.id)]}
              alt={photo.note || photo.original_name || "Job photo"}
              style={{
                maxWidth: photoZoom === 1 ? "100%" : "none",
                maxHeight: photoZoom === 1 ? "70vh" : "none",
                width: photoZoom === 1 ? "auto" : `${photoZoom * 100}%`,
                height: "auto",
                objectFit: "contain",
                transform: `rotate(${photoRotations[String(photo.id)] || 0}deg)`,
              }}
            />
          ) : (
            <span>{spanish ? "Cargando foto..." : "Loading photo..."}</span>
          )}
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
          <button type="button" style={button}
            disabled={photoZoom <= 1}
            onClick={() => setPhotoZoom(z => Math.max(1, z - 0.5))}>
            {spanish ? "− Alejar" : "− Zoom Out"}
          </button>
          <button type="button" style={button}
            disabled={photoZoom >= 3}
            onClick={() => setPhotoZoom(z => Math.min(3, z + 0.5))}>
            {spanish ? "+ Acercar" : "+ Zoom In"}
          </button>
          <button type="button" style={button}
            onClick={() => setPhotoZoom(1)}>
            {spanish ? "Restablecer" : "Reset"} ({Math.round(photoZoom * 100)}%)
          </button>
        </div>
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
          <button
            type="button"
            style={button}
            disabled={!previous}
            onClick={() => previous && openPhoto(previous)}
          >
            {spanish ? "← Anterior" : "← Back"}
          </button>
          <button
            type="button"
            style={button}
            disabled={!next}
            onClick={() => next && openPhoto(next)}
          >
            {spanish ? "Siguiente →" : "Next →"}
          </button>
          <button
            type="button"
            style={{ ...dangerButton, background: "#dc2626" }}
            onClick={() => { void deletePhoto(photo.id) }}
          >
            {spanish ? "Eliminar foto" : "Delete Photo"}
          </button>
          <button
            type="button"
            style={button}
            onClick={() => setSelectedPhotoId(null)}
          >
            {spanish ? "Cerrar" : "Close"}
          </button>
        </div>
      </div>
    )
  }

  if (currentUser?.role === "subcontractor") {
    return (
      <div style={page}>
        {renderPhotoViewer()}
        <Link to="/field" style={linkStyle}>
          {language === "es" ? "← Volver a mis trabajos asignados" : "← Back to My Assigned Jobs"}
        </Link>

        <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          flexWrap: "wrap",
        }}
      >
        <h1 style={{ color: "white" }}>Job #{id}</h1>
        <button
          type="button"
          style={linkStyle}
          onClick={() => {
            const jobId = Number(id)
            if (Number.isInteger(jobId) && jobId > 0) {
              void openFinancialOperations(jobId)
            }
          }}
        >
          {language === "es" ? "Operaciones financieras" : "Financial Operations"}
        </button>
      </div>

        {error ? <p style={danger}>{error}</p> : null}

        {!job ? (
          <section style={card}>
            <p>{language === "es" ? "Cargando trabajo asignado..." : "Loading assigned job..."}</p>
          </section>
        ) : (
          <>
            <section style={card}>
                <h2>{language === "es" ? "Mi equipo" : "My Crew"}</h2>
                <WorkforceCrewInviteForm
                  jobLabel={`#${id}`}
                  onInvite={inviteCrewMember}
                  enabled
                />
                <WorkforceAssignedCrew
                  jobId={Number(id)}
                  apiBase={API_BASE}
                  token={getToken() || ""}
                  refreshKey={workforceCrewRefresh}
                />
              </section>

            <section style={card}>
              <h2>{language === "es" ? "Detalles del trabajo" : "Job Details"}</h2>

              <p>
                <strong>{language === "es" ? "Cliente:" : "Customer:"}</strong> {job.customer_name || "—"}
              </p>

              <p>
                <strong>{language === "es" ? "Dirección:" : "Address:"}</strong>{" "}
                {[job.address1, job.city, job.state, job.zip]
                  .filter(Boolean)
                  .join(", ") || "—"}
              </p>

              <p>
                <strong>{language === "es" ? "Tipo de trabajo:" : "Job Type:"}</strong> {job.job_type || "—"}
              </p>

              <p>
                <strong>{language === "es" ? "Etapa actual:" : "Current Stage:"}</strong> {job.stage || "—"}
              </p>

              <p>
                <strong>{language === "es" ? "Asignación:" : "Assignment:"}</strong>{" "}
                {job.assignment_subject || "—"}
              </p>

              <p style={{ whiteSpace: "pre-wrap" }}>
                <strong>{language === "es" ? "Notas de asignación:" : "Assignment Notes:"}</strong>{" "}
                {job.assignment_notes || "—"}
              </p>

              <p>
                <strong>{language === "es" ? "Ubicación del daño:" : "Damage Location:"}</strong>{" "}
                {job.damage_location || "—"}
              </p>

              <p style={{ whiteSpace: "pre-wrap" }}>
                <strong>{language === "es" ? "Resumen de daños:" : "Damage Summary:"}</strong>{" "}
                {job.damage_summary || "—"}
              </p>
            </section>

            {tarpCompletionForm()}

            <section style={card}>
              <h2>{language === "es" ? "Enviar SMS" : "Send SMS"}</h2>
              <fieldset
                disabled={smsSending}
                style={{ border: "1px solid #d1d5db", padding: 12, marginBottom: 12 }}
              >
                <legend>{language === "es" ? "Enviar a" : "Send To"}</legend>
                {smsRecipients.length === 0 && (
                  <p>{language === "es"
                    ? "No hay destinatarios de SMS autorizados"
                    : "No authorized SMS recipients available"}</p>
                )}
                {smsRecipients.map(r => {
                  const key = `${r.type}:${r.id}`
                  return (
                    <label key={key} style={{
                      display: "flex", alignItems: "center",
                      gap: 8, marginBottom: 8
                    }}>
                      <input
                        type="checkbox"
                        checked={smsSelectedRecipients.includes(key)}
                        onChange={() => toggleSmsRecipient(key)}
                      />
                      <span>{r.label}</span>
                    </label>
                  )
                })}
              </fieldset>
              <div style={{ marginBottom: 8, fontWeight: 600 }}>
                {`Job #${id}: `}
                <span style={{ fontWeight: 400 }}>
                  {language === "es"
                    ? "Se agregará automáticamente al mensaje"
                    : "Automatically added to the message"}
                </span>
              </div>
              <textarea
                value={smsText}
                onChange={e => setSmsText(e.target.value)}
                disabled={smsSending}
                maxLength={Math.max(0, 1500 - `Job #${id}: `.length)}
                style={textarea}
              />
              {id && smsText.trim() && (
                <TranslateMessage
                  key={`sub-sms-${language}-${smsText}`}
                  text={smsText}
                  jobId={id}
                  language={language}
                  onUseTranslation={setSmsText}
                />
              )}
              <button
                onClick={sendManualSms}
                disabled={smsSending || !smsSelectedRecipients.length || !smsText.trim() || (`Job #${id}: `.length + smsText.trim().length) > 1500}
                style={button}
              >
                {smsSending
                  ? (language === "es" ? "Enviando..." : "Sending...")
                  : `${language === "es" ? "Enviar mensaje" : "Send Text"} (${smsSelectedRecipients.length})`}
              </button>
            </section>

            <section style={card}>
              <h2>{language === "es" ? "Agregar nota al trabajo" : "Add Job Note"}</h2>

              <textarea
                value={noteText}
                onChange={(e) => setNoteText(e.target.value)}
                placeholder={language === "es" ? "Agregar una nota para la oficina..." : "Add a note for the office..."}
                style={textarea}
              />

              <button onClick={addNote} style={button}>
                {language === "es" ? "Agregar nota" : "Add Note"}
              </button>
            </section>

            <section style={card}>
              <h2>{language === "es" ? "Actividad del trabajo" : "Job Activity"}</h2>
              <button
                type="button"
                onClick={() => void loadWorkforceNotes()}
                style={button}
              >
                {language === "es" ? "Actualizar notas del trabajo" : "Refresh Job Notes"}
              </button>

              {notes.length === 0 ? (
                <p>{language === "es" ? "No hay actividad disponible." : "No activity available."}</p>
              ) : (
                notes
                  .sort(
                    (a, b) =>
                      new Date(b.created_at).getTime() -
                      new Date(a.created_at).getTime()
                  )
                  .map((note) => (
                    <div
                      key={`${note.kind || "note"}-${note.id}`}
                      style={row}
                    >
                      <div>
                        <strong>
                          {note.created_at
                            ? new Date(note.created_at).toLocaleString()
                            : ""}
                        </strong>

                        <div style={{ marginTop: 8, marginBottom: 8 }}>
                          <span style={getActivityBadgeStyle(note)}>
                            {getWorkforceActivityDisplayLabel(note)}
                          </span>
                          {getActivityAttribution(note) && (
                            <div style={{
                              marginTop: 5,
                              fontSize: 12,
                              fontWeight: 600,
                              color: "#4b5563",
                            }}>
                              {getActivityAttribution(note)}
                            </div>
                          )}
                        </div>

                        <p
                          style={{
                            whiteSpace: "pre-wrap",
                            lineHeight: 1.45,
                          }}
                        >
                          {note.message || note.note || ""}
                        </p>
                        {id && String(note.message || note.note || "").trim() && (
                          <TranslateMessage
                            key={`translate-${note.kind || "note"}-${note.id}-${language}`}
                            text={String(note.message || note.note || "")}
                            jobId={id}
                            language={language}
                          />
                        )}
                      </div>
                    </div>
                  ))
              )}
            </section>

            <section style={card}>
              <h2>{language === "es" ? "Subir archivos / fotos" : "Upload Files / Photos"}</h2>
                {id && Number.isSafeInteger(Number(id)) && Number(id) > 0 ? (
                  <JobPhotoWorkspace
                    tenantSlug={getTenantSlug()}
                    jobId={Number(id)}
                  />
                ) : null}

              <label style={label}>{language === "es" ? "Categoría de carga" : "Upload Category"}</label>
              <select
                value={uploadCategory}
                onChange={(e) => setUploadCategory(e.target.value)}
                style={input}
              >
                <option value="Documents">{language === "es" ? "Documentos" : "Documents"}</option>
                <option value="Roof">{language === "es" ? "Techo" : "Roof"}</option>
                <option value="Tarp">{language === "es" ? "Lona" : "Tarp"}</option>
                <option value="Repairs">{language === "es" ? "Reparaciones" : "Repairs"}</option>
              </select>

              <input
                type="file"
                multiple
                onChange={(e) => setFiles(e.target.files)}
                style={input}
              />

              <button onClick={uploadFiles} style={button}>
                {language === "es" ? "Subir archivos seleccionados" : "Upload Selected Files"}
              </button>

              {files && files.length > 0 ? (
                <p>
                  {files.length} {language === "es" ? "archivo(s) seleccionado(s) para" : "file(s) selected for"} {uploadCategory}
                </p>
              ) : null}
            </section>

            <section style={card}>
              <h2>{language === "es" ? "Archivos / fotos" : "Files / Photos"}</h2>

              {assets.length === 0 ? (
                <p>{language === "es" ? "Todavía no se han subido archivos." : "No files uploaded yet."}</p>
              ) : (
                assets.map((asset) => (
                  <div key={asset.id} style={row}>
                    {/* navi-subcontractor-photo-thumbnail-20261015 */}
                    {(asset.asset_type === "photo" ||
                      String(asset.mime_type || "").startsWith("image/")) && (
                      <button
                        type="button"
                        onClick={() => openPhoto(asset)}
                        style={{
                          padding: 0,
                          border: 0,
                          background: "transparent",
                          cursor: "pointer",
                        }}
                      >
                        {photoPreviewUrls[String(asset.id)] ? (
                          <img
                            src={photoPreviewUrls[String(asset.id)]}
                            alt={asset.original_name || "Job photo"}
                            style={{
                              width: 140,
                              height: 110,
                              objectFit: "cover",
                              borderRadius: 8,
                            }}
                          />
                        ) : (
                          <span>
                            {language === "es" ? "Cargando foto..." : "Loading photo..."}
                          </span>
                        )}
                      </button>
                    )}
                    <div>
                      <strong>
                        {asset.original_name ||
                          asset.file_name ||
                          "File"}
                      </strong>

                      <p>
                        <strong>{language === "es" ? "Categoría:" : "Category:"}</strong>{" "}
                        {asset.asset_category || "Documents"}
                      </p>

                      <p>
                        <strong>{language === "es" ? "Fecha de carga:" : "Uploaded:"}</strong>{" "}
                        {asset.created_at
                          ? new Date(asset.created_at).toLocaleString()
                          : (language === "es" ? "Fecha no disponible" : "Date unavailable")}
                      </p>

                      <p>
                        {asset.mime_type || "file"} —{" "}
                        {asset.size_bytes
                          ? `${Math.round(
                              Number(asset.size_bytes) / 1024
                            )} KB`
                          : (language === "es" ? "tamaño desconocido" : "unknown size")}
                      </p>

                      <button
                        onClick={() =>
                            asset.asset_type === "photo" ||
                            String(asset.mime_type || "").startsWith("image/")
                              ? openPhoto(asset)
                              : openFile(asset)
                          }
                        style={button}
                      >
                        {language === "es" ? "Abrir archivo" : "Open File"}
                      </button>
                    </div>
                  </div>
                ))
              )}
            </section>
          </>
        )}
      </div>
    )
  }

  return (
    <div style={page}>
        {renderPhotoViewer()}
      {toast ? (
        <div style={{
          position: "fixed",
          top: 18,
          right: 18,
          zIndex: 9999,
          padding: "12px 16px",
          borderRadius: 12,
          fontWeight: 900,
          color: "#ffffff",
          background: toast.type === "success" ? "#16a34a" : "#dc2626",
          boxShadow: "0 12px 30px rgba(0,0,0,0.28)",
        }}>
          {toast.type === "success" ? "✓ " : "✕ "}{toast.message}
        </div>
      ) : null}
      <Link to="/job-admin" style={linkStyle}>← Back to Job Admin</Link>

      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          flexWrap: "wrap",
        }}
      >
        <h1 style={{ color: "white" }}>Job #{id}{job?.external_crm === "navigator_repeat_tarp" && job?.external_job_id ? ` · ${job.external_job_id}` : ""}</h1>
        {getTenantSlug() === "g2g-roofing" &&
          currentUser &&
          ["platform_owner", "tenant_admin", "admin", "manager"].includes(currentUser.role) &&
          job ? (
            <button
              type="button"
              style={button}
              disabled={creatingAdditionalTarp}
              onClick={() => void createAdditionalTarpJob()}
            >
              {creatingAdditionalTarp
                ? "Creating additional tarp..."
                : "Create Additional Tarp Job"}
            </button>
          ) : null}
        <button
          type="button"
          style={linkStyle}
          onClick={() => {
            const jobId = Number(id)
            if (Number.isInteger(jobId) && jobId > 0) {
              void openFinancialOperations(jobId)
            }
          }}
        >
          Financial Operations
        </button>
      </div>

      {status && <p style={success}>{status}</p>}
      {error && <p style={danger}>{error}</p>}

      <section style={card}>
        <div style={sectionHeader}>
          <h2>Job / Customer Details</h2>

          {!isEditing ? (
            <button onClick={() => setIsEditing(true)} style={button}>
              Edit Customer / Claim Data
            </button>
          ) : (
            <div style={buttonRow}>
              <button onClick={saveCustomerClaimData} style={button}>Save Changes</button>
              <button onClick={archiveCustomerFile} style={dangerButton}>Archive / Remove Customer File</button>
              <button onClick={cancelEdit} style={button}>Cancel</button>
            </div>
          )}
        </div>

        {job ? (
          !isEditing ? (
            <>
              <div style={grid2}>
                <div>
                  <h3 style={{ marginTop: 0 }}>Job / Customer Details</h3>

                  <p><strong>Customer:</strong> {job.customer_name || "—"}</p>
                  <p><strong>Phone:</strong> {job.customer_phone || "—"}</p>
                  <p><strong>Email:</strong> {job.customer_email || "—"}</p>

                  <p><strong>Secondary Contact:</strong> {job.secondary_contact_name || "—"}</p>
                  <p><strong>Secondary Type:</strong> {job.secondary_contact_type || "—"}</p>
                  <p><strong>Secondary Phone:</strong> {job.secondary_contact_phone || "—"}</p>
                  <p><strong>Secondary Email:</strong> {job.secondary_contact_email || "—"}</p>

                  <p><strong>Address:</strong> {[job.address1, job.city, job.state, job.zip].filter(Boolean).join(", ") || "—"}</p>
                  <p><strong>Source:</strong> {job.lead_source || "—"}</p>
                  <p><strong>Source Detail:</strong> {job.lead_source_detail || "—"}</p>
                  <p><strong>Job Type:</strong> {job.job_type || "—"}</p>
                  <p><strong>Current Stage:</strong> {job.stage || "lead"}</p>
                  <p>
                    <strong>Stage Since:</strong>{" "}
                    {(() => {
                      const days = currentStageAgeDays(
                        job.current_stage_entered_at
                      )

                      if (days === null) {
                        return "UNKNOWN"
                      }

                      return `${days} ${days === 1 ? "day" : "days"}`
                    })()}
                  </p>
                </div>

                <div>
                  <h3 style={{ marginTop: 0 }}>Claim / Insurance Info</h3>

                  <p><strong>Carrier:</strong> {job.carrier || "—"}</p>
                  <p><strong>Claim #:</strong> {job.claim_number || "—"}</p>
                  <p><strong>DOL:</strong> {job.date_of_loss || "—"}</p>
                  <p><strong>Policy Holder:</strong> {job.policy_holder || "—"}</p>
                  <p><strong>Adjuster:</strong> {job.adjuster_name || "—"}</p>
                  <p><strong>Adjuster Phone:</strong> {job.adjuster_phone || "—"}</p>
                  <p><strong>Adjuster Email:</strong> {job.adjuster_email || "—"}</p>
                  <p><strong>Damage Location:</strong> {job.damage_location || "—"}</p>
                  <p><strong>Damage Summary:</strong> {job.damage_summary || "—"}</p>
                </div>
              </div>

              {(job.stage === "intake_pending" || job.stage === "lead") && (
                <>
                  <hr style={hr} />

                  <div style={decisionBox}>
                    <div style={decisionTitle}>Intake Decision</div>

                    <div style={decisionHelp}>
                      Use these after a human reviews the AI voice intake.
                    </div>

                    <div style={decisionButtons}>
                      <button
                        style={primaryButton}
                        onClick={() =>
                          applyIntakeDecision(
                            "lead",
                            "Qualified from AI voice intake after manual review."
                          )
                        }
                      >
                        Qualify as Lead
                      </button>

                      <button
                        style={secondaryButton}
                        onClick={() =>
                          applyIntakeDecision(
                            "intake_pending",
                            "More information requested after AI voice intake review."
                          )
                        }
                      >
                        Request More Info
                      </button>

                      <button
                        style={dangerButton}
                        onClick={() =>
                          applyIntakeDecision(
                            "disqualified",
                            "Disqualified after AI voice intake review."
                          )
                        }
                      >
                        Disqualify
                      </button>
                    </div>
                  </div>
                </>
              )}
            </>
          ) : (
            <>
              <label style={label}>Customer Name</label>
              <input value={form.customer_name || ""} onChange={(e) => setField("customer_name", e.target.value)} style={input} />

              <label style={label}>Phone</label>
              <input value={form.customer_phone || ""} onChange={(e) => setField("customer_phone", e.target.value)} style={input} />

              <label style={label}>Email</label>
              <input value={form.customer_email || ""} onChange={(e) => setField("customer_email", e.target.value)} style={input} />

              <label style={label}>Job Type</label>
              <input
                value={form.job_type || ""}
                onChange={(e) => setField("job_type", e.target.value)}
                style={input}
                placeholder="Enter job type"
              />

              <hr style={hr} />
              <h3>Secondary Contact</h3>

              <label style={label}>Secondary Contact Name</label>
              <input value={form.secondary_contact_name || ""} onChange={(e) => setField("secondary_contact_name", e.target.value)} style={input} />

              <label style={label}>Secondary Contact Type</label>
              <select value={form.secondary_contact_type || ""} onChange={(e) => setField("secondary_contact_type", e.target.value)} style={input}>
                <option value="">Select type...</option>
                <option value="Spouse">Spouse</option>
                <option value="Homeowner">Homeowner</option>
                <option value="Tenant">Tenant</option>
                <option value="Property Manager">Property Manager</option>
                <option value="Office">Office</option>
                <option value="Emergency Contact">Emergency Contact</option>
                <option value="Other">Other</option>
              </select>

              <label style={label}>Secondary Phone</label>
              <input value={form.secondary_contact_phone || ""} onChange={(e) => setField("secondary_contact_phone", e.target.value)} style={input} />

              <label style={label}>Secondary Email</label>
              <input value={form.secondary_contact_email || ""} onChange={(e) => setField("secondary_contact_email", e.target.value)} style={input} />

              <hr style={hr} />

              <label style={label}>Address</label>
              <input value={form.address1 || ""} onChange={(e) => setField("address1", e.target.value)} style={input} />

              <label style={label}>City</label>
              <input value={form.city || ""} onChange={(e) => setField("city", e.target.value)} style={input} />

              <label style={label}>State</label>
              <input value={form.state || ""} onChange={(e) => setField("state", e.target.value)} style={input} />

              <label style={label}>Zip</label>
              <input value={form.zip || ""} onChange={(e) => setField("zip", e.target.value)} style={input} />

              <hr style={hr} />

              <h3>Lead Source</h3>

              <label style={label}>Lead Source</label>
              <select
                value={form.lead_source || ""}
                onChange={(e) => setField("lead_source", e.target.value)}
                style={input}
              >
                <option value="">Select source...</option>
                <option value="Accuserve">Accuserve</option>
                <option value="Alacrity">Alacrity</option>
                <option value="Altimeter Solutions">Altimeter Solutions</option>
                <option value="Hancock">Hancock</option>
                <option value="Heritage">Heritage</option>
                <option value="Unique">Unique</option>
                <option value="TPA">TPA</option>
                <option value="Referral">Referral</option>
                <option value="Storm">Storm</option>
                <option value="SEO">SEO</option>
                <option value="Estimator">Estimator</option>
                <option value="GC Outreach">GC Outreach</option>
                <option value="Realtor Outreach">Realtor Outreach</option>
                <option value="Legacy Tarp Recovery">Legacy Tarp Recovery</option>
                <option value="Adjuster Outreach">Adjuster Outreach</option>
                <option value="Property Manager Outreach">Property Manager Outreach</option>
                <option value="HOA Outreach">HOA Outreach</option>
                <option value="Phone Call">Phone Call</option>
                <option value="Website">Website</option>
                <option value="Facebook">Facebook</option>
                <option value="Google">Google</option>
                <option value="Other">Other</option>
              </select>

              {form.lead_source === "Other" ? (
                <>
                  <label style={label}>Custom Lead Source</label>
                  <input
                    value={form.lead_source_detail || ""}
                    onChange={(e) => setField("lead_source_detail", e.target.value)}
                    placeholder="Enter custom source..."
                    style={input}
                  />
                </>
              ) : (
                <>
                  <label style={label}>Lead Source Detail</label>
                  <input
                    value={form.lead_source_detail || ""}
                    onChange={(e) => setField("lead_source_detail", e.target.value)}
                    placeholder="Optional detail, campaign, company, or note..."
                    style={input}
                  />
                </>
              )}

              <hr style={hr} />

              <h3>Claim / Insurance Info</h3>

              <label style={label}>Carrier</label>
              <input value={form.carrier || ""} onChange={(e) => setField("carrier", e.target.value)} style={input} />

              <label style={label}>Claim #</label>
              <input value={form.claim_number || ""} onChange={(e) => setField("claim_number", e.target.value)} style={input} />

              <label style={label}>DOL</label>
              <input
                type="date"
                value={form.date_of_loss ? String(form.date_of_loss).slice(0, 10) : ""}
                onChange={(e) => setField("date_of_loss", e.target.value)}
                style={input}
              />

              <label style={label}>Policy Holder</label>
              <input value={form.policy_holder || ""} onChange={(e) => setField("policy_holder", e.target.value)} style={input} />

              <label style={label}>Adjuster</label>
              <input value={form.adjuster_name || ""} onChange={(e) => setField("adjuster_name", e.target.value)} style={input} />

              <label style={label}>Adjuster Phone</label>
              <input value={form.adjuster_phone || ""} onChange={(e) => setField("adjuster_phone", e.target.value)} style={input} />

              <label style={label}>Adjuster Email</label>
              <input value={form.adjuster_email || ""} onChange={(e) => setField("adjuster_email", e.target.value)} style={input} />

              <label style={label}>Damage Location</label>
              <input value={form.damage_location || ""} onChange={(e) => setField("damage_location", e.target.value)} style={input} />

              <label style={label}>Damage Summary</label>
              <textarea value={form.damage_summary || ""} onChange={(e) => setField("damage_summary", e.target.value)} style={textarea} />
            </>
          )
        ) : (
          <p>Loading job...</p>
        )}
      </section>

      {currentUser &&
      ["platform_owner", "tenant_admin", "admin", "manager"].includes(currentUser.role) ? (
        <section style={card}>
          <h2>Subcontractor Assignment</h2>

          <div style={grid2}>
            <div>
              <label style={label}>Assign Subcontractor</label>
              <select
                value={selectedSubcontractorId}
                onChange={(e) => setSelectedSubcontractorId(e.target.value)}
                style={input}
              >
                <option value="">Select subcontractor...</option>
                {subcontractors.map((subcontractor) => (
                  <option key={subcontractor.id} value={subcontractor.id}>
                    {subcontractor.full_name} — {subcontractor.email}
                  </option>
                ))}
              </select>

              <button onClick={assignSubcontractor} style={button}>
                Assign Subcontractor
              </button>
            </div>

            <div>
              <h3 style={{ marginTop: 0 }}>Current Assignments</h3>

              {crewAssignments.length === 0 ? (
                <p>No subcontractor assignments.</p>
              ) : (
                crewAssignments.map((assignment) => (
                  <div key={assignment.id} style={row}>
                    <div>
                      <div style={{ fontWeight: 800 }}>
                        {assignment.crew_name || "Unnamed Subcontractor"}
                      </div>
                      <div style={{ opacity: 0.8, marginTop: 4 }}>
                        Status: {["PENDING", "active"].includes(String(assignment.status)) ? "ASSIGNED" : (assignment.status || "—")}
                      </div>
                      <div style={{ opacity: 0.7, marginTop: 4 }}>
                        Assigned by: {assignment.assigned_by || "—"}
                      </div>
                      <div style={{ opacity: 0.7, marginTop: 4 }}>
                        Assigned:{" "}
                        {assignment.assigned_at
                          ? new Date(assignment.assigned_at).toLocaleString()
                          : "—"}
                      </div>
                      {assignment.app_user_id &&
                      ["PENDING", "active"].includes(String(assignment.status)) ? (
                        <button
                          type="button"
                          onClick={() => revokeSubcontractor(assignment)}
                          style={{ ...dangerButton, marginTop: 10 }}
                        >
                          Revoke Access
                        </button>
                      ) : null}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </section>
      ) : null}

      {currentUser &&
      ["platform_owner", "tenant_admin", "admin", "manager"].includes(currentUser.role) ? (
        <section style={card}>
          <h2>Assigned Crews</h2>
          <WorkforceJobCrewSelector
            jobId={Number(id)}
            apiBase={API_BASE}
            refreshKey={workforceCrewRefresh}
            onAssigned={() => setWorkforceCrewRefresh(value => value + 1)}
          />
          <WorkforceAssignedCrew
            jobId={Number(id)}
            apiBase={API_BASE}
            token={getToken() || ""}
            refreshKey={workforceCrewRefresh}
          />
        </section>
      ) : null}

      <div id="tarp-completion-options">
        {tarpCompletionForm()}
        {tarpOverrideForm()}
      </div>

      <section style={card}>
        <h2>Stage / Bot Controls</h2>

        <div style={grid2}>
          <div>
            <label style={label}>Stage</label>
            <select
              value={stage}
              onChange={(e) => {
                const next = e.target.value

                if (next === "tarp_complete" &&
                    job?.stage !== "tarp_complete") {
                  if (job?.stage === "tarp") {
                    setStage("tarp")
                    document
                      .getElementById("tarp-completion-options")
                      ?.scrollIntoView({
                        behavior: "smooth",
                        block: "start",
                      })
                    return
                  }

                  errorToast(
                    "A job must be in Tarp before using the protected completion workflow"
                  )
                  return
                }

                setStage(next)
              }}
              style={input}
            >
              {getTenantSlug() === "actual-assistant-llc"
                ? ACTUAL_ASSISTANT_STAGES.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}
                    </option>
                  ))
                : STAGES.map((item) => (
                    <option key={item} value={item}>
                      {stageDisplayLabel(item)}
                    </option>
                  ))}
            </select>
          </div>

          <div>
            <label style={label}>CRM Substatus</label>
            <input value={crmSubstatus} onChange={(e) => setCrmSubstatus(e.target.value)} style={input} />

            <label style={checkRow}>
              <input
                type="checkbox"
                checked={botPaused}
                onChange={(e) => {
                  const checked = e.target.checked
                  setBotPaused(checked)

                  if (!checked) {
                    setBotPauseReason("")
                  }
                }}
              />
              Pause bot for this job
            </label>

            {botPaused ? (
              <div style={{ marginTop: 8 }}>
                <label style={label}>Pause reason *</label>
                <input
                  value={botPauseReason}
                  onChange={(e) => setBotPauseReason(e.target.value)}
                  placeholder="Waiting on adjuster, waiting on TPA, customer requested hold..."
                  style={input}
                />
              </div>
            ) : null}

            <button onClick={saveStage} style={button}>Save Stage</button>

            {id ? (
              <div
                style={{
                  display: "flex",
                  gap: 10,
                  flexWrap: "wrap",
                  marginTop: 10,
                }}
              >
                <Link
                  to={`/document-pipeline?jobId=${id}&type=contract`}
                  style={{
                    ...button,
                    display: "inline-block",
                    background: "#2563eb",
                    color: "white",
                    textDecoration: "none",
                    borderRadius: 8,
                  }}
                >
                  Create Contract
                </Link>

                <Link
                  to={`/document-pipeline?jobId=${id}&type=change_order`}
                  style={{
                    ...button,
                    display: "inline-block",
                    background: "#2563eb",
                    color: "white",
                    textDecoration: "none",
                    borderRadius: 8,
                  }}
                >
                  Create Change Order
                </Link>

                <Link
                  to={`/document-pipeline?jobId=${id}&type=supplement`}
                  style={{
                    ...button,
                    display: "inline-block",
                    background: "#2563eb",
                    color: "white",
                    textDecoration: "none",
                    borderRadius: 8,
                  }}
                >
                  Create Supplement
                </Link>
              </div>
            ) : null}
          </div>
        </div>
      </section>

            <div
        style={{
          marginTop: 16,
          marginBottom: 16,
          border: "1px solid #e5e7eb",
          borderRadius: 8,
          padding: 12,
        }}
      >
        <details>
          <summary
            style={{
              cursor: "pointer",
              fontWeight: 700,
            }}
          >
            Production History
          </summary>

          <div
            style={{
              marginTop: 12,
              display: "grid",
              gap: 10,
            }}
          >
            {notes
              .filter((item: any) => {
                const kind = String(item?.kind || "").toLowerCase()

                return (
                  kind === "manual_stage_updated" ||
                  kind === "calendar_stage_event_created" ||
                  kind === "calendar_stage_event_rescheduled" ||
                  kind === "calendar_event_rescheduled" ||
                  kind === "production_planner_explanation_updated"
                )
              })
              .slice()
              .sort(
                (a: any, b: any) =>
                  new Date(b?.created_at || 0).getTime() -
                  new Date(a?.created_at || 0).getTime()
              )
              .map((item: any) => (
                <div
                  key={`production-history-${item.id}`}
                  style={{
                    borderLeft: isProductionCalendarActivity(item)
                      ? "3px solid #dc2626"
                      : "3px solid #d1d5db",
                    paddingLeft: 10,
                  }}
                >
                  <div
                    style={{
                      fontSize: 12,
                      fontWeight: 700,
                      color: isProductionCalendarActivity(item)
                        ? "#dc2626"
                        : "#374151",
                    }}
                  >
                    {getActivityLabel(item)}
                  </div>

                  {item.created_at ? (
                    <div
                      style={{
                        marginTop: 2,
                        fontSize: 12,
                        color: "#6b7280",
                      }}
                    >
                      {new Date(item.created_at).toLocaleString()}
                    </div>
                  ) : null}

                  {getActivityAttribution(item) ? (
                    <div
                      style={{
                        marginTop: 4,
                        fontSize: 12,
                        fontWeight: 600,
                        color: "#4b5563",
                      }}
                    >
                      {getActivityAttribution(item)}
                    </div>
                  ) : null}

                  {item.message ? (
                    <div
                      style={{
                        marginTop: 4,
                        fontSize: 13,
                      }}
                    >
                      {item.message}
                    </div>
                  ) : null}
                </div>
              ))}

            {!notes.some((item: any) => {
              const kind = String(item?.kind || "").toLowerCase()

              return (
                kind === "manual_stage_updated" ||
                kind === "calendar_stage_event_created" ||
                kind === "calendar_stage_event_rescheduled" ||
                kind === "calendar_event_rescheduled" ||
                kind === "production_planner_explanation_updated"
              )
            }) ? (
              <div
                style={{
                  fontSize: 13,
                  color: "#6b7280",
                }}
              >
                No production history recorded yet.
              </div>
            ) : null}
          </div>
        </details>
      </div>

<section style={card}>
        <h2>Tasks</h2>

        <div
          style={{
            display: "grid",
            gap: 10,
            marginBottom: 18,
          }}
        >
          <input
            value={taskTitle}
            onChange={(e) => setTaskTitle(e.target.value)}
            placeholder="Task title"
            style={input}
          />

          <input
            type="date"
            value={taskDate}
            onChange={(e) => setTaskDate(e.target.value)}
            onClick={(e) => {
              const input = e.currentTarget as HTMLInputElement & {
                showPicker?: () => void
              }
              input.showPicker?.()
            }}
            style={input}
          />

          <select
            value={taskStage}
            onChange={(e) => setTaskStage(e.target.value)}
            style={input}
          >
            <option value="">No stage classification</option>
            {STAGES.map((stageValue) => (
              <option key={stageValue} value={stageValue}>
                {stageDisplayLabel(stageValue)}
              </option>
            ))}
          </select>

          <select
            value={taskAssignedUserId}
            onChange={(e) => setTaskAssignedUserId(e.target.value)}
            style={input}
          >
            <option value="">Unassigned</option>
            {taskAssignableUsers.map((user: any) => (
              <option key={String(user.id)} value={String(user.id)}>
                {user.full_name || user.email}
              </option>
            ))}
          </select>

          <textarea
            value={taskNotes}
            onChange={(e) => setTaskNotes(e.target.value)}
            placeholder="Task notes"
            style={{ ...input, minHeight: 80 }}
          />

          <div>
            <button onClick={createJobTask} style={button}>
              Add Task
            </button>
          </div>
        </div>

        {tasks.length === 0 ? (
          <p>No tasks linked to this job yet.</p>
        ) : (
          tasks.map((task: any) => {
          const normalTaskPresentation = stagePresentation(
            task.stage_classification || task.event_type || ""
          )

          const taskDueTime = new Date(
            task.end_time || task.start_time || 0
          ).getTime()

          const isOverdue =
            !task.completed_at &&
            Number.isFinite(taskDueTime) &&
            taskDueTime > 0 &&
            taskDueTime < Date.now()

          const taskPresentation = isOverdue
            ? {
                backgroundColor: "#7e22ce",
                borderColor: "#6b21a8",
                color: "#ffffff",
              }
            : normalTaskPresentation

          return (

            <div
              key={task.id}
              style={{
                ...row,
                borderLeft: `4px solid ${taskPresentation?.backgroundColor || "#64748b"}`,
                paddingLeft: 12,
              }}
            >
              <div style={{ width: "100%" }}>
                <strong>{task.title || "Task"}</strong>

                {task.start_time ? (
                  <div style={{ marginTop: 4, fontSize: 13 }}>
                    {new Date(task.start_time).toLocaleDateString()}
                  </div>
                ) : null}

                {task.stage_classification ? (
                  <div style={{ marginTop: 4, fontSize: 12 }}>
                    {stageDisplayLabel(task.stage_classification)}
                  </div>
                ) : null}

                {task.assigned_user_name ? (
                  <div style={{ marginTop: 4, fontSize: 13 }}>
                    Assigned to {task.assigned_user_name}
                  </div>
                ) : null}

                {task.completed_at ? (
                  <div style={{ marginTop: 4, fontSize: 12, fontWeight: 700 }}>
                    Completed
                  </div>
                ) : (
                  <button
                    onClick={() => completeJobTask(task)}
                    style={{ ...button, marginTop: 8 }}
                  >
                    Complete Task
                  </button>
                )}

                {task.notes ? (
                  <div
                    style={{
                      marginTop: 6,
                      whiteSpace: "pre-wrap",
                    }}
                  >
                    {task.notes}
                  </div>
                ) : null}
              </div>
            </div>
          )
        })
        )}
      </section>

      <section style={card}>
        <h2>Linked Calendar Events</h2>

        {calendarEvents.length === 0 ? (
          <p>No calendar events linked to this job yet.</p>
        ) : (
          calendarEvents.map((event) => (
            <div key={event.id} style={row}>
              <div style={{ width: "100%" }}>
                <div style={grid2}>
                  <div>
                    <label style={label}>Title</label>
                    <input
                      value={event.title || ""}
                      onChange={(e) => setCalendarField(event.id, "title", e.target.value)}
                      style={input}
                    />
                  </div>

                  <div>
                    <label style={label}>Event Type</label>
                    <select
                      value={event.event_type || "general"}
                      onChange={(e) => setCalendarField(event.id, "event_type", e.target.value)}
                      style={input}
                    >
                      <option value="general">general</option>
                      <option value="callback">callback</option>
                      <option value="inspection">inspection</option>
                      <option value="production">production</option>
                      <option value="follow_up">follow_up</option>
                    </select>
                  </div>

                  <div>
                    <label style={label}>Start Time</label>
                    <input
                      type="datetime-local"
                      value={event.start_time || ""}
                      onChange={(e) => setCalendarField(event.id, "start_time", e.target.value)}
                      style={input}
                    />
                  </div>

                  <div>
                    <label style={label}>End Time</label>
                    <input
                      type="datetime-local"
                      value={event.end_time || ""}
                      onChange={(e) => setCalendarField(event.id, "end_time", e.target.value)}
                      style={input}
                    />
                  </div>
                </div>

                <label style={label}>Location</label>
                <input
                  value={event.location || ""}
                  onChange={(e) => setCalendarField(event.id, "location", e.target.value)}
                  style={input}
                />

                <label style={label}>Notes</label>
                <textarea
                  value={event.notes || ""}
                  onChange={(e) => setCalendarField(event.id, "notes", e.target.value)}
                  style={textarea}
                />

                {dirtyCalendarEventIds.has(String(event.id)) ? (
<button onClick={() => saveCalendarEvent(event)} style={button}>
                  Save Calendar Event
                </button>
) : (
  <div
    style={{
      marginTop: 8,
      fontSize: 12,
      fontWeight: 600,
      color: "#6b7280",
    }}
  >
    Saved calendar event
  </div>
)}
              </div>
            </div>
          ))
        )}
      </section>

      <section style={card}>
        <h2>Send SMS</h2>
        <fieldset
          disabled={smsSending}
          style={{ border: "1px solid #d1d5db", padding: 12, marginBottom: 12 }}
        >
          <legend>Send To</legend>
          {smsRecipients.length === 0 && (
            <p>No authorized SMS recipients available</p>
          )}
          {smsRecipients.map(r => {
            const key = `${r.type}:${r.id}`
            return (
              <label key={key} style={{
                display: "flex", alignItems: "center",
                gap: 8, marginBottom: 8
              }}>
                <input
                  type="checkbox"
                  checked={smsSelectedRecipients.includes(key)}
                  onChange={() => toggleSmsRecipient(key)}
                />
                <span>{r.label}</span>
              </label>
            )
          })}
        </fieldset>
        <div style={{ marginBottom: 8, fontWeight: 600 }}>
          {`Job #${id}: `}
          <span style={{ fontWeight: 400 }}>
            Automatically added to the message
          </span>
        </div>
        <textarea
          value={smsText}
          onChange={(e) => setSmsText(e.target.value)}
          disabled={smsSending}
          maxLength={Math.max(0, 1500 - `Job #${id}: `.length)}
          style={textarea}
        />
        {id && smsText.trim() && (
          <div style={{ marginTop: 10 }}>
            <TranslateMessage
              key={`sms-preview-${language}-${smsText}`}
              onUseTranslation={setSmsText}
              text={smsText}
              jobId={id}
              language={language}
            />
          </div>
        )}
        <button
          onClick={sendManualSms}
          disabled={smsSending || !smsSelectedRecipients.length || !smsText.trim() || (`Job #${id}: `.length + smsText.trim().length) > 1500}
          style={button}
        >
          {smsSending
            ? "Sending..."
            : `Send Text (${smsSelectedRecipients.length})`}
        </button>
      </section>

      <section style={card}>
        <h2>Add Note</h2>
        <textarea value={noteText} onChange={(e) => setNoteText(e.target.value)} placeholder="Add a staff note..." style={textarea} />
        {id && noteText.trim() && (
          <div style={{ marginTop: 10, marginBottom: 10 }}>
            <TranslateMessage
              key={`office-note-preview-${language}`}
              text={noteText}
              jobId={id}
              language={language}
              onUseTranslation={setNoteText}
            />
          </div>
        )}
        <button onClick={addNote} style={button}>Add Note</button>
      </section>

      <section style={card}>
        <h2>Notes</h2>

        {notes.length === 0 ? (
          <p>No activity yet.</p>
        ) : (
          notes
            .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
            .map((note) => (
              <div key={`${note.kind || "note"}-${note.id}`} style={row}>
                <div>
                  <strong>
                    {note.created_at
                      ? new Date(note.created_at).toLocaleString()
                      : ""}
                  </strong>

                  <div style={{ marginTop: 8, marginBottom: 8 }}>
                    <span style={getActivityBadgeStyle(note)}>
                      {getWorkforceActivityDisplayLabel(note)}
                    </span>
                    {getActivityAttribution(note) && (
                      <div style={{
                        marginTop: 5,
                        fontSize: 12,
                        fontWeight: 600,
                        color: "#4b5563",
                      }}>
                        {getActivityAttribution(note)}
                      </div>
                    )}
                  </div>

                  <p
                    style={{
                      whiteSpace: "pre-wrap",
                      lineHeight: 1.45,
                      overflowWrap: "anywhere",
                      wordBreak: "break-word",
                      maxWidth: "100%",
                    }}
                  >
                    {note.message || note.note || ""}
                  </p>
                  {id && String(note.message || note.note || "").trim() && (
                    <TranslateMessage
                      key={`translate-office-${note.kind || "note"}-${note.id}-${language}`}
                      text={String(note.message || note.note || "")}
                      jobId={id}
                      language={language}
                    />
                  )}
                </div>

                {note.kind ? null : (
                  <button
                    onClick={() => deleteNote(note.id)}
                    style={dangerButton}
                  >
                    Delete Note
                  </button>
                )}
              </div>
            ))
        )}
      </section>

      <section style={card}>
        <h2>Upload Files / Photos</h2>

        <label style={label}>Upload Category</label>
        <select
          value={uploadCategory}
          onChange={(e) => setUploadCategory(e.target.value)}
          disabled={isUploading}
          style={input}
        >
          <option value="Documents">Documents</option>
          <option value="Roof">Roof</option>
          <option value="Tarp">Tarp</option>
          <option value="Repairs">Repairs</option>
        </select>

        <input
          type="file"
          multiple
          disabled={isUploading}
          onChange={(e) => {
            const selected = e.target.files
            setFiles(selected)

            if (!selected) {
              setFileDescriptions({})
              return
            }

            const initialDescriptions: Record<number, string> = {}

            Array.from(selected).forEach((_, index) => {
              initialDescriptions[index] = ""
            })

            setFileDescriptions(initialDescriptions)
          }}
          style={input}
        />

        {files && files.length > 0 ? (
          <div style={{ marginBottom: 14 }}>
            {Array.from(files).map((file, index) => (
              <div
                key={`${file.name}-${file.lastModified}-${index}`}
                style={{
                  background: "#1f2937",
                  borderRadius: 10,
                  padding: 12,
                  marginBottom: 10,
                }}
              >
                <strong>{file.name}</strong>

                <label style={{ ...label, marginTop: 10 }}>
                  Document Description
                </label>

                <textarea
                  value={fileDescriptions[index] || ""}
                  onChange={(e) =>
                    setFileDescriptions((current) => ({
                      ...current,
                      [index]: e.target.value,
                    }))
                  }
                  style={textarea}
                  placeholder="Example: Living room ceiling water damage above fireplace"
                />
              </div>
            ))}

            <p>
              {files.length} file(s) selected for {uploadCategory}
            </p>
          </div>
        ) : null}

        <button
          onClick={uploadFiles}
          disabled={isUploading}
          style={{
            ...button,
            opacity: isUploading ? 0.72 : 1,
            cursor: isUploading ? "wait" : "pointer",
          }}
        >
          {isUploading ? "⏳ Uploading..." : "Upload Selected Files"}
        </button>

        {isUploading && uploadProgress ? (
          <p
            style={{
              ...success,
              marginTop: 10,
              marginBottom: 0,
              fontWeight: 800,
            }}
          >
            ⏳ {uploadProgress}
          </p>
        ) : null}
      </section>

      {(() => {
        const photos = assets.filter(
          (asset: any) =>
            asset.asset_type === "photo" ||
            String(asset.mime_type || "").startsWith("image/")
        )

        const documents = assets.filter(
          (asset: any) =>
            !(
              asset.asset_type === "photo" ||
              String(asset.mime_type || "").startsWith("image/")
            )
        )

        const formatUploadDate = (value: any) => {
          if (!value) return "Unknown upload time"

          const date = new Date(value)

          if (Number.isNaN(date.getTime())) {
            return "Unknown upload time"
          }

          return date.toLocaleString()
        }

        const beginDescriptionEdit = (asset: any) => {
          setEditingAssetId(asset.id)
          setEditingAssetNote(asset.note || "")
          setEditingAssetCategory(asset.asset_category || "Documents")
        }

        const renderPhoto = (asset: any, workspace = false) => (
          <div key={asset.id} style={photoCard}>
            {workspace ? (
              <div style={photoSequenceRow}>
                <label
                  htmlFor={`photo-sequence-${asset.id}`}
                  style={{ fontWeight: 800 }}
                >
                  Photo Sequence (1, 2, 3...)
                </label>

                <input
                  id={`photo-sequence-${asset.id}`}
                  type="number"
                  min="1"
                  step="1"
                  value={photoSequences[String(asset.id)] || ""}
                  onChange={(e) => {
                    const value = e.target.value

                    setPhotoSequences((current) => ({
                      ...current,
                      [String(asset.id)]: value,
                    }))
                  }}
                  placeholder="Blank = exclude"
                  style={photoSequenceInput}
                />
              </div>
            ) : null}

            {workspace ? (
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  gap: 10,
                  marginBottom: 10,
                }}
              >
                <button
                  type="button"
                  onClick={() =>
                    setPhotoRotations((current) => ({
                      ...current,
                      [String(asset.id)]:
                        ((current[String(asset.id)] || 0) + 270) % 360,
                    }))
                  }
                  style={secondaryButton}
                >
                  Rotate Left
                </button>

                <button
                  type="button"
                  onClick={() =>
                    setPhotoRotations((current) => ({
                      ...current,
                      [String(asset.id)]:
                        ((current[String(asset.id)] || 0) + 90) % 360,
                    }))
                  }
                  style={secondaryButton}
                >
                  Rotate Right
                </button>

                <label
                  htmlFor={`photo-location-${asset.id}`}
                  style={{ fontWeight: 800 }}
                >
                  Location in Photo
                </label>

                <select
                  id={`photo-location-${asset.id}`}
                  value={photoLocations[String(asset.id)] || ""}
                  onChange={(e) =>
                    setPhotoLocations((current) => ({
                      ...current,
                      [String(asset.id)]: e.target.value,
                    }))
                  }
                  style={{
                    ...input,
                    width: "auto",
                    minWidth: 170,
                    margin: 0,
                  }}
                >
                  <option value="">Not specified</option>
                  <option value="Front">Front</option>
                  <option value="Right">Right</option>
                  <option value="Rear">Rear</option>
                  <option value="Left">Left</option>
                </select>

                {(photoRotations[String(asset.id)] ||
                  photoLocations[String(asset.id)]) ? (
                  <button
                    type="button"
                    onClick={() => {
                      setPhotoRotations((current) => ({
                        ...current,
                        [String(asset.id)]: 0,
                      }))
                      setPhotoLocations((current) => ({
                        ...current,
                        [String(asset.id)]: "",
                      }))
                    }}
                    style={secondaryButton}
                  >
                    Reset Photo Options
                  </button>
                ) : null}
              </div>
            ) : null}

            <button
              type="button"
              onClick={() => openPhoto(asset)}
              style={photoPreviewButton}
              title="Open full size"
            >
              {photoPreviewUrls[String(asset.id)] ? (
                <img
                  src={photoPreviewUrls[String(asset.id)]}
                  alt={
                    asset.note ||
                    asset.original_name ||
                    asset.file_name ||
                    "Job photo"
                  }
                  style={{
                    ...photoPreviewImage,
                    transform: `rotate(${photoRotations[String(asset.id)] || 0}deg)`,
                    transition: "transform 160ms ease",
                  }}
                />
              ) : (
                <div style={photoPreviewPlaceholder}>
                  Loading photo...
                </div>
              )}
            </button>

            {String(editingAssetId) === String(asset.id) ? (
              <>
                <label style={{ ...label, marginTop: 12 }}>
                  Description
                </label>

                <textarea
                  value={editingAssetNote}
                  onChange={(e) => setEditingAssetNote(e.target.value)}
                  style={textarea}
                  placeholder="Enter a description for this photo"
                />

                <label style={{ ...label, marginTop: 10 }}>
                  Category
                </label>
                <select
                  value={editingAssetCategory}
                  onChange={(e) => setEditingAssetCategory(e.target.value)}
                  style={input}
                >
                  {[...new Set([
                    "Documents", "Roof", "Tarp", "Repairs",
                    "Exterior", "Interior", "Damage",
                    "Before", "During", "After", "Other",
                    editingAssetCategory,
                  ])].map((category) => (
                    <option key={category} value={category}>
                      {category}
                    </option>
                  ))}
                </select>

                <div style={buttonRow}>
                  <button
                    onClick={() => saveAssetMetadata(asset.id)}
                    style={button}
                  >
                    Save Description / Category
                  </button>

                  <button
                    onClick={() => {
                      setEditingAssetId(null)
                      setEditingAssetNote("")
                      setEditingAssetCategory("Documents")
                    }}
                    style={secondaryButton}
                  >
                    Cancel
                  </button>
                </div>
              </>
            ) : (
              <>
                <p style={photoDescription}>
                  <strong>Description:</strong>{" "}
                  {asset.note || "No description"}
                </p>

                <p style={photoMeta}>
                  <strong>Category:</strong>{" "}
                  {asset.asset_category || "Documents"}
                </p>

                <p style={photoMeta}>
                  <strong>Uploaded by:</strong>{" "}
                  {asset.uploaded_by || "Unknown"} —{" "}
                  {formatUploadDate(asset.created_at)}
                </p>

                <div style={buttonRow}>
                  {workspace ? (
                    <button
                      onClick={() => beginDescriptionEdit(asset)}
                      style={button}
                    >
                      Edit Description
                    </button>
                  ) : null}

                  <button
                    onClick={() => openPhoto(asset)}
                    style={button}
                  >
                    Open Full Size
                  </button>
                    <button
                      type="button"
                      onClick={() => deletePhoto(asset.id)}
                      style={{ ...dangerButton, background: "#dc2626", color: "#fff", fontWeight: 800 }}
                    >
                      {language === "es" ? "Eliminar foto" : "Delete Photo"}
                    </button>
                </div>
              </>
            )}
          </div>
        )

        const renderDocument = (asset: any) => (
          <div key={asset.id} style={documentRow}>
            <div style={{ flex: 1 }}>
              {String(editingAssetId) === String(asset.id) ? (
                <>
                  <label style={label}>Document Description</label>
                  <textarea
                    value={editingAssetNote}
                    onChange={(e) => setEditingAssetNote(e.target.value)}
                    style={textarea}
                    placeholder="Enter a description for this file"
                  />

                  <label style={label}>Category</label>
                  <select
                    value={editingAssetCategory}
                    onChange={(e) =>
                      setEditingAssetCategory(e.target.value)
                    }
                    style={input}
                  >
                    <option value="Documents">Documents</option>
                    <option value="Roof">Roof</option>
                    <option value="Tarp">Tarp</option>
                    <option value="Repairs">Repairs</option>
                  </select>

                  <div style={buttonRow}>
                    <button
                      onClick={() => saveAssetMetadata(asset.id)}
                      style={button}
                    >
                      Save Details
                    </button>

                    <button
                      onClick={() => {
                        setEditingAssetId(null)
                        setEditingAssetNote("")
                        setEditingAssetCategory("Documents")
                      }}
                      style={secondaryButton}
                    >
                      Cancel
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <strong>
                    {asset.note ||
                      asset.original_name ||
                      asset.file_name ||
                      "Document"}
                  </strong>

                  {asset.note ? (
                    <p style={photoMeta}>
                      <strong>Original file:</strong>{" "}
                      {asset.original_name ||
                        asset.file_name ||
                        "Document"}
                    </p>
                  ) : null}

                  <p style={photoMeta}>
                    <strong>Category:</strong>{" "}
                    {asset.asset_category || "Documents"}
                  </p>

                  <p style={photoMeta}>
                    <strong>Uploaded by:</strong>{" "}
                    {asset.uploaded_by || "Unknown"} —{" "}
                    {formatUploadDate(asset.created_at)}
                  </p>

                  <div style={buttonRow}>
                    <button
                      onClick={() => openFile(asset)}
                      style={button}
                    >
                      Open Document
                    </button>

                    {showAllDocuments ? (
                      <button
                        onClick={() => beginDescriptionEdit(asset)}
                        style={button}
                      >
                        Edit Description / Category
                      </button>
                    ) : null}
                  </div>
                </>
              )}
            </div>

            {showAllDocuments ? (
              <button
                onClick={() => deleteFile(asset.id)}
                style={dangerButton}
              >
                Delete File
              </button>
            ) : null}
          </div>
        )

        return (
          <>
            <section style={card}>
              <div style={sectionHeader}>
                <div>
                  <h2 style={{ marginBottom: 4 }}>Photos</h2>
                  <div style={sectionCount}>
                    {photos.length} photo{photos.length === 1 ? "" : "s"}
                  </div>
                </div>

                {photos.length > 0 ? (
                  <button
                    onClick={() => setShowAllPhotos((current) => !current)}
                    style={button}
                  >
                    {showAllPhotos ? "Show Recent Photos" : "View All Photos"}
                  </button>
                ) : null}
              </div>

              {photos.length === 0 ? (
                <p>No photos uploaded yet.</p>
              ) : showAllPhotos ? (
                <>
                  <p style={{ opacity: 0.8 }}>
                    Enter a Photo Sequence only for photos you want in the
                    photo report. Leave it blank to exclude a photo.
                  </p>

                  <div style={{ ...buttonRow, marginBottom: 16 }}>
                    <button
                      onClick={savePhotoSequence}
                      disabled={savingPhotoSequence}
                      style={{
                        ...button,
                        fontWeight: 900,
                        opacity: savingPhotoSequence ? 0.65 : 1,
                      }}
                    >
                      {savingPhotoSequence
                        ? "Saving Sequence..."
                        : "Save Sequencing"}
                    </button>

                    <button
                      onClick={generatePhotoReport}
                      disabled={generatingPhotoReport}
                      style={{
                        ...button,
                        fontWeight: 900,
                        opacity: generatingPhotoReport ? 0.65 : 1,
                      }}
                    >
                      {generatingPhotoReport
                        ? "Generating Photo Report..."
                        : "Generate Photo Report"}
                    </button>

                    <button
                      onClick={downloadSequencedPhotos}
                      disabled={downloadingPhotos}
                      style={{
                        ...button,
                        fontWeight: 900,
                        opacity: downloadingPhotos ? 0.65 : 1,
                      }}
                    >
                      {downloadingPhotos
                        ? "Downloading Photos..."
                        : "Download Photos"}
                    </button>
                  </div>

                  <div style={photoGrid}>
                    {photos.map((asset: any) =>
                      renderPhoto(asset, true)
                    )}
                  </div>
                </>
              ) : (
                <div style={recentPhotoGrid}>
                  {photos
                    .slice(0, 3)
                    .map((asset: any) => renderPhoto(asset, false))}
                </div>
              )}
            </section>

            <section style={card}>
              <div style={sectionHeader}>
                <div>
                  <h2 style={{ marginBottom: 4 }}>Documents</h2>
                  <div style={sectionCount}>
                    {documents.length} document
                    {documents.length === 1 ? "" : "s"}
                  </div>
                </div>

                {documents.length > 3 || showAllDocuments ? (
                  <button
                    onClick={() =>
                      setShowAllDocuments((current) => !current)
                    }
                    style={button}
                  >
                    {showAllDocuments
                      ? "Show Recent Documents"
                      : "View All Documents"}
                  </button>
                ) : null}
              </div>

              {documents.length === 0 ? (
                <p>No documents uploaded yet.</p>
              ) : (
                (showAllDocuments
                  ? documents
                  : documents.slice(0, 3)
                ).map((asset: any) => renderDocument(asset))
              )}
            </section>
          </>
        )
      })()}
    </div>
  )
}

const page: CSSProperties = { padding: 20, maxWidth: 1100, margin: "0 auto" }
const card: CSSProperties = { background: "#111827", color: "white", borderRadius: 14, padding: 20, marginBottom: 20 }
const sectionHeader: CSSProperties = { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }
const row: CSSProperties = { display: "flex", justifyContent: "space-between", gap: 20, background: "#1f2937", borderRadius: 10, padding: 14, marginBottom: 10 }

const photoGrid: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
  gap: 18,
  alignItems: "start",
}

const recentPhotoGrid: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
  gap: 14,
  alignItems: "start",
}

const photoCard: CSSProperties = {
  background: "#1f2937",
  borderRadius: 12,
  padding: 12,
  minWidth: 0,
}

const photoPreviewButton: CSSProperties = {
  display: "block",
  width: "100%",
  border: "none",
  padding: 0,
  background: "#0b1220",
  borderRadius: 10,
  overflow: "hidden",
  cursor: "pointer",
}

const photoPreviewImage: CSSProperties = {
  display: "block",
  width: "100%",
  height: 280,
  objectFit: "contain",
  background: "#0b1220",
}

const photoPreviewPlaceholder: CSSProperties = {
  height: 280,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  color: "#cbd5e1",
}

const photoSequenceRow: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 12,
  marginBottom: 10,
}

const photoSequenceInput: CSSProperties = {
  width: 140,
  padding: 9,
  fontSize: 15,
}

const photoDescription: CSSProperties = {
  whiteSpace: "pre-wrap",
  lineHeight: 1.45,
  marginBottom: 8,
}

const photoMeta: CSSProperties = {
  margin: "6px 0",
  opacity: 0.9,
}

const documentRow: CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  gap: 20,
  background: "#1f2937",
  borderRadius: 10,
  padding: 14,
  marginBottom: 10,
}

const sectionCount: CSSProperties = {
  fontSize: 13,
  opacity: 0.72,
}

const badge: CSSProperties = {
  display: "inline-block",
  padding: "4px 9px",
  borderRadius: 999,
  background: "#374151",
  color: "white",
  fontSize: 12,
  fontWeight: 800,
  letterSpacing: 0.3,
}
const input: CSSProperties = { display: "block", width: "100%", boxSizing: "border-box", padding: 10, marginBottom: 12, fontSize: 16 }
const textarea: CSSProperties = { display: "block", width: "100%", boxSizing: "border-box", padding: 10, minHeight: 90, marginBottom: 12, fontSize: 16, lineHeight: 1.45 }
const label: CSSProperties = { display: "block", marginBottom: 6 }
const checkRow: CSSProperties = { display: "flex", alignItems: "center", gap: 10, marginBottom: 12 }
const buttonRow: CSSProperties = { display: "flex", gap: 10, flexWrap: "wrap" }
const button: CSSProperties = { padding: "10px 14px", cursor: "pointer" }

const grid2: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
  gap: 16,
  alignItems: "start",
}

const dangerButton: CSSProperties = { padding: "10px 14px", cursor: "pointer", background: "#7f1d1d", color: "white", border: "none", borderRadius: 8 }
const linkStyle: CSSProperties = { color: "#93c5fd" }
const success: CSSProperties = { color: "#86efac" }
const danger: CSSProperties = { color: "#fca5a5" }
const hr: CSSProperties = { borderColor: "#374151", margin: "18px 0" }


const decisionBox: CSSProperties = {
  marginTop: 12,
  padding: 14,
  borderRadius: 14,
  background: "rgba(255,255,255,0.07)",
  border: "1px solid rgba(255,255,255,0.12)",
}

const decisionTitle: CSSProperties = {
  fontWeight: 800,
  marginBottom: 4,
}

const decisionHelp: CSSProperties = {
  fontSize: 13,
  opacity: 0.75,
  marginBottom: 10,
}

const decisionButtons: CSSProperties = {
  display: "flex",
  gap: 10,
  flexWrap: "wrap",
}

const primaryButton: CSSProperties = {
  color: "#fff",
  background: "linear-gradient(90deg, #2563eb 0%, #4aa8ff 100%)",
  border: "none",
  padding: "10px 14px",
  borderRadius: 12,
  cursor: "pointer",
  fontWeight: 700,
}

const secondaryButton: CSSProperties = {
  color: "#fff",
  background: "rgba(255,255,255,0.08)",
  border: "1px solid rgba(255,255,255,0.16)",
  padding: "10px 14px",
  borderRadius: 12,
  cursor: "pointer",
  fontWeight: 700,
}
