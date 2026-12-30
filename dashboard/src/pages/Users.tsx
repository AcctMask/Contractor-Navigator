import { getMe, getToken } from "../lib/auth"
import { useLanguage } from "../context/LanguageContext"
import WorkforceCompanyCrew from "../components/WorkforceCompanyCrew"
import { useEffect, useMemo,
  useRef, useState } from "react"
import { getTenantSlug } from "../lib/tenant"
import {
  normalizeWorkforceLanguage,
  type WorkforceLanguage,
} from "../lib/workforceLanguage"

const API_BASE = import.meta.env.VITE_API_BASE
type UserRow = {
  id?: string | number | null
  email: string
  full_name?: string | null
  mobile_phone?: string | null
  role: string
  is_active?: boolean
  financials_authorized?: boolean
  preferred_language?: "en" | "es"
  deactivated_at?: string | null
  created_at?: string
  updated_at?: string
  subcontractor_company_id?: string | number | null
  subcontractor_company_name?: string | null
}

type InvitationRow = {
  id?: string | number | null
  email: string
  full_name?: string | null
  role: string
  invite_token?: string | null
  accepted_at?: string | null
  expires_at?: string | null
  created_at?: string
}

function formatDate(value?: string | null) {
  if (!value) return "—"
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString()
}

function getUserKey(user: UserRow, index: number) {
  return String(user.id ?? user.email ?? `user-${index}`)
}

function getInvitationKey(invite: InvitationRow, index: number) {
  return String(invite.id ?? invite.invite_token ?? invite.email ?? `invite-${index}`)
}

function getAppOrigin() {
  return "https://contractor-navigator.vercel.app"
}

export default function UsersPage() {
  const { t } = useLanguage()
  const [users, setUsers] = useState<UserRow[]>([])
  const [invitations, setInvitations] = useState<InvitationRow[]>([])
  const [email, setEmail] = useState("")
  const [mobilePhone, setMobilePhone] = useState("")
  const [fullName, setFullName] = useState("")
  const [role, setRole] = useState("admin")
  const [presentationInvitationAvailable, setPresentationInvitationAvailable] = useState(false)
  const [subcontractorCompanyName, setSubcontractorCompanyName] = useState("")
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [status, setStatus] = useState("Loading users and invitations...")
  const [error, setError] = useState("")
  const [copied, setCopied] = useState(false)
  const [mfaEnrollment, setMfaEnrollment] = useState<{ enrollmentLink: string; oneTimeGrant: string; expiresAt: string } | null>(null)
  const [mfaEnrollmentError, setMfaEnrollmentError] = useState("")
  const [mfaEnrollmentLoading, setMfaEnrollmentLoading] = useState(false)
  const [mfaRegistered, setMfaRegistered] = useState(false)
  const [mfaStatusChecking, setMfaStatusChecking] = useState(false)
  async function checkPashLocRegistration() {
    setMfaStatusChecking(true)
    setMfaEnrollmentError("")
    try {
      const res = await fetch(`${API_BASE}/auth/me/mfa/signed/device-status`, {
        headers: { Authorization: `Bearer ${getToken()}` },
        cache: "no-store",
      })
      const json = await res.json()
      if (!res.ok || json.ok !== true || typeof json.registered !== "boolean")
        throw new Error(json.error || "Unable to verify device registration")
      setMfaRegistered(json.registered)
      if (!json.registered) setMfaEnrollmentError("Registration is not confirmed yet. Open the registration link on the device you intend to use for approvals, then check again.")
    } catch (err) {
      setMfaEnrollmentError(err instanceof Error ? err.message : "Verification unavailable")
    } finally { setMfaStatusChecking(false) }
  }

  async function startPashLocEnrollment() {
    setMfaEnrollmentLoading(true)
    setMfaEnrollmentError("")
    setMfaEnrollment(null)
    try {
      const res = await fetch(`${API_BASE}/auth/me/mfa/signed/enrollment`, {
        method: "POST",
        headers: { Authorization: `Bearer ${getToken()}` },
      })
      const json = await res.json()
      if (!res.ok || json.ok !== true || typeof json.enrollmentLink !== "string" ||
          typeof json.oneTimeGrant !== "string") throw new Error(json.error || "Enrollment unavailable")
      setMfaEnrollment(json)
    } catch (err) {
      setMfaEnrollmentError(err instanceof Error ? err.message : "Enrollment unavailable")
    } finally { setMfaEnrollmentLoading(false) }
  }


  async function replacePashLocSigningDevice() {
    setMfaEnrollmentLoading(true)
    setMfaEnrollmentError("")
    setMfaEnrollment(null)
    try {
      const res = await fetch(`${API_BASE}/auth/me/mfa/signed/replace-device`, {
        method: "POST", headers: { Authorization: `Bearer ${getToken()}` },
      })
      const json = await res.json()
      if (!res.ok || json.ok !== true || typeof json.enrollmentLink !== "string" ||
          typeof json.oneTimeGrant !== "string") throw new Error(json.error || "Replacement unavailable")
      setMfaEnrollment(json)
    } catch (err) {
      setMfaEnrollmentError(err instanceof Error ? err.message : "Replacement unavailable")
    } finally { setMfaEnrollmentLoading(false) }
  }

  const [currentUserId, setCurrentUserId] =
    useState<number | null>(null)

  const [selectedUser, setSelectedUser] =
    useState<UserRow | null>(null)
  const [oimAuthorized, setOimAuthorized] = useState(false)
  const [oimAccessLoading, setOimAccessLoading] = useState(false)
  useEffect(() => {
    if (!selectedUser?.id) { setOimAuthorized(false); return }
    let cancelled = false
    setOimAccessLoading(true)
    fetch(API_BASE + "/operational-intelligence/access/" + getTenantSlug() + "/" + selectedUser.id, {
      headers: { Authorization: "Bearer " + getToken() },
      cache: "no-store",
    }).then(async response => {
      const body = await response.json()
      if (!response.ok || !body.ok) throw new Error("OIM permission could not be loaded")
      if (!cancelled) setOimAuthorized(body.authorized === true)
    }).catch(() => { if (!cancelled) setOimAuthorized(false) })
      .finally(() => { if (!cancelled) setOimAccessLoading(false) })
    return () => { cancelled = true }
  }, [selectedUser?.id])

  async function setManagedOimAuthorized(user: UserRow, authorized: boolean) {
    if (!user.id) return
    setManaging(true)
    setManageError("")
    try {
      const response = await fetch(API_BASE + "/operational-intelligence/access/" + getTenantSlug() + "/" + user.id, {
        method: "PATCH",
        headers: { Authorization: "Bearer " + getToken(), "Content-Type": "application/json" },
        body: JSON.stringify({ authorized }),
      })
      const body = await response.json()
      if (!response.ok || body.ok !== true) throw new Error(body.error || "OIM permission update failed")
      setOimAuthorized(authorized)
      window.dispatchEvent(new Event("navigator-oim-access-updated"))
      setManageStatus(authorized ? "Operational Intelligence authorized" : "Operational Intelligence revoked")
    } catch (error) {
      setManageError(error instanceof Error ? error.message : "OIM permission update failed")
    } finally { setManaging(false) }
  }

  const managePanelRef =
    useRef<HTMLElement | null>(null)

  const [managedRole, setManagedRole] =
    useState("staff")

  const [
    managedFullName,
    setManagedFullName,
  ] = useState("")

  const [
    managedMobilePhone,
    setManagedMobilePhone,
  ] = useState("")

  const [
    managedSubcontractorCompanyName,
    setManagedSubcontractorCompanyName,
  ] = useState("")

  const [managedPreferredLanguage, setManagedPreferredLanguage] =
    useState<WorkforceLanguage>("en")

  const [newPassword, setNewPassword] =
    useState("")

  const [
    confirmNewPassword,
    setConfirmNewPassword,
  ] = useState("")

  const [managing, setManaging] =
    useState(false)

  const [
    manageStatus,
    setManageStatus,
  ] = useState("")

  const [
    manageError,
    setManageError,
  ] = useState("")

  const activeUsers =
    useMemo(
      () =>
        users.filter(
          (user) =>
            user.is_active !== false
        ),
      [users]
    )

  const formerUsers =
    useMemo(
      () =>
        users.filter(
          (user) =>
            user.is_active === false
        ),
      [users]
    )

  const invitePreviewUrl = useMemo(() => {
    const latest = invitations.find((item) => !item.accepted_at && item.invite_token)
    if (!latest?.invite_token) return ""
    return `${getAppOrigin()}/accept-invite/${latest.invite_token}`
  }, [invitations])

  async function loadAll() {
    setLoading(true)
    setError("")
    setStatus("Loading users and invitations...")

    try {
      const token = getToken()
      const authHeaders = {
        Authorization: `Bearer ${token}`,
      }

      const [
        usersRes,
        invitesRes,
        currentUser,
      ] = await Promise.all([
        fetch(
          `${API_BASE}/auth/${getTenantSlug()}/users`,
          {
            headers:
              authHeaders,
          }
        ),
        fetch(
          `${API_BASE}/auth/${getTenantSlug()}/invitations`,
          {
            headers:
              authHeaders,
          }
        ),
        getMe(),
      ])

      const usersJson =
        await usersRes.json()

      const invitesJson =
        await invitesRes.json()

      if (
        !usersRes.ok ||
        !usersJson?.ok
      ) {
        throw new Error(
          usersJson?.error ||
            "Failed to load users"
        )
      }

      if (
        !invitesRes.ok ||
        !invitesJson?.ok
      ) {
        throw new Error(
          invitesJson?.error ||
            "Failed to load invitations"
        )
      }

      setUsers(
        Array.isArray(
          usersJson.users
        )
          ? usersJson.users
          : []
      )

      setInvitations(
        Array.isArray(
          invitesJson.invitations
        )
          ? invitesJson.invitations
          : []
      )

      setCurrentUserId(
        currentUser?.id ??
          null
      )
      setPresentationInvitationAvailable(
        currentUser?.presentation_invitation_available === true
      )

      setStatus("Loaded")
    } catch (err: any) {
      console.error(err)
      setError(err?.message || "Failed to load users page")
      setStatus("Load failed")
    } finally {
      setLoading(false)
    }
  }

  async function handleInviteSubmit(e: React.FormEvent) {
    e.preventDefault()

    if (!fullName.trim()) {
      setError("Full name is required")
      return
    }

    if (!email.trim()) {
      setError("Email is required")
      return
    }

    if (!mobilePhone.trim()) {
      setError("Mobile phone is required")
      return
    }

    if (role === "subcontractor" && !subcontractorCompanyName.trim()) {
      setError("Company name is required for subcontractors")
      return
    }

    setSubmitting(true)
    setError("")
    setCopied(false)
    setStatus("Creating invitation...")

    try {
      const token = getToken()

      const res = await fetch(`${API_BASE}/auth/${getTenantSlug()}/invite`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          email: email.trim(),
          full_name: fullName.trim(),
          mobile_phone: mobilePhone.trim(),
          role,
          subcontractor_company_name:
            role === "subcontractor"
              ? subcontractorCompanyName.trim()
              : undefined,
        }),
      })

      const json = await res.json().catch(() => ({}))

      if (!res.ok) {
        throw new Error(json?.error || json?.message || "Invite failed")
      }

      setEmail("")
      setFullName("")
      setMobilePhone("")
      setRole("admin")
      setSubcontractorCompanyName("")

      const finalStatus =
        json?.email_sent
          ? json?.tenant_notification_sent
            ? "Invitation emailed successfully"
            : "Invitation emailed; confirmation notice was not sent"
          : "Invitation created — email was not sent"

      await loadAll()

      setStatus(finalStatus)

      if (!json?.email_sent) {
        setError(
          json?.email_error ||
            "Invitation was created, but the email was not sent. Copy Invite URL remains available."
        )
      } else if (
        !json?.tenant_notification_sent &&
        json?.tenant_notification_error
      ) {
        setError(
          json.tenant_notification_error
        )
      }
    } catch (err: any) {
      console.error(err)
      setError(err?.message || "Invite failed")
      setStatus("Invite failed")
    } finally {
      setSubmitting(false)
    }
  }

  async function handleCopyInvite() {
    if (!invitePreviewUrl) return

    try {
      await navigator.clipboard.writeText(invitePreviewUrl)
      setCopied(true)
      setStatus("Invite URL copied")
    } catch (err: any) {
      console.error(err)
      setError(err?.message || "Could not copy invite URL")
    }
  }

  function openManageUser(
    user: UserRow
  ) {
    setSelectedUser(user)

    window.setTimeout(() => {
      managePanelRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      })
    }, 0)
    setManagedRole(
      user.role ||
        "staff"
    )
    setManagedFullName(
      user.full_name ||
        ""
    )

    setManagedMobilePhone(
      user.mobile_phone ||
        ""
    )
    setManagedPreferredLanguage(
      normalizeWorkforceLanguage(user.preferred_language)
    )
    setManagedSubcontractorCompanyName(
      user.subcontractor_company_name ||
        ""
    )
    setNewPassword("")
    setConfirmNewPassword("")
    setManageError("")
    setManageStatus("")
  }

  function closeManageUser() {
    setSelectedUser(null)
    setManagedPreferredLanguage("en")
    setManagedFullName("")
    setManagedMobilePhone("")
    setManagedSubcontractorCompanyName("")
    setNewPassword("")
    setConfirmNewPassword("")
    setManageError("")
    setManageStatus("")
  }

  async function saveManagedPreferredLanguage() {
    if (!selectedUser?.id) return

    setManaging(true)
    setManageError("")
    setManageStatus("Saving language...")

    try {
      const res = await fetch(
        `${API_BASE}/auth/${getTenantSlug()}/users/${selectedUser.id}/language`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${getToken()}`,
          },
          body: JSON.stringify({
            preferred_language: managedPreferredLanguage,
          }),
        }
      )

      const json = await res.json().catch(() => ({}))

      if (!res.ok || !json?.ok) {
        throw new Error(
          json?.error || "Language update failed"
        )
      }

      setSelectedUser((current) =>
        current
          ? {
              ...current,
              preferred_language: json.user.preferred_language,
            }
          : current
      )

      setManageStatus("Language preference saved")
      await loadAll()
    } catch (err: any) {
      setManageError(
        err?.message || "Language update failed"
      )
      setManageStatus("")
    } finally {
      setManaging(false)
    }
  }

  async function saveManagedFullName() {
    if (
      !selectedUser?.id
    ) {
      return
    }

    const nextFullName =
      managedFullName
        .trim()
        .replace(/\s+/g, " ")

    if (!nextFullName) {
      setManageError(
        "Full name is required"
      )
      setManageStatus("")
      return
    }

    setManaging(true)
    setManageError("")
    setManageStatus(
      "Saving name..."
    )

    try {
      const res =
        await fetch(
          `${API_BASE}/auth/${getTenantSlug()}/users/${selectedUser.id}/full-name`,
          {
            method:
              "PATCH",
            headers: {
              "Content-Type":
                "application/json",
              Authorization:
                `Bearer ${getToken()}`,
            },
            body:
              JSON.stringify({
                full_name:
                  nextFullName,
              }),
          }
        )

      const json =
        await res.json()
          .catch(() => ({}))

      if (
        !res.ok ||
        !json?.ok
      ) {
        throw new Error(
          json?.error ||
            "User name update failed"
        )
      }

      setSelectedUser(
        json.user
      )

      setManagedFullName(
        json.user?.full_name ||
          nextFullName
      )

      setManageStatus(
        "User name updated successfully"
      )

      await loadAll()
    } catch (err: any) {
      setManageError(
        err?.message ||
          "User name update failed"
      )
      setManageStatus("")
    } finally {
      setManaging(false)
    }
  }


  async function saveManagedMobilePhone() {
    if (
      !selectedUser?.id
    ) {
      return
    }

    if (!managedMobilePhone.trim()) {
      setManageError(
        "Mobile phone is required"
      )
      setManageStatus("")
      return
    }

    setManaging(true)
    setManageError("")
    setManageStatus(
      "Saving mobile phone..."
    )

    try {
      const res =
        await fetch(
          `${API_BASE}/auth/${getTenantSlug()}/users/${selectedUser.id}/mobile-phone`,
          {
            method:
              "PATCH",
            headers: {
              "Content-Type":
                "application/json",
              Authorization:
                `Bearer ${getToken()}`,
            },
            body:
              JSON.stringify({
                mobile_phone:
                  managedMobilePhone.trim(),
              }),
          }
        )

      const json =
        await res.json()
          .catch(() => ({}))

      if (
        !res.ok ||
        !json?.ok
      ) {
        throw new Error(
          json?.error ||
            "Mobile phone update failed"
        )
      }

      setSelectedUser(
        json.user
      )

      setManagedMobilePhone(
        json.user?.mobile_phone ||
          managedMobilePhone
      )

      setManageStatus(
        "Mobile phone updated successfully"
      )

      await loadAll()
    } catch (err: any) {
      setManageError(
        err?.message ||
          "Mobile phone update failed"
      )
      setManageStatus("")
    } finally {
      setManaging(false)
    }
  }

  async function saveManagedRole() {
    if (
      !selectedUser?.id
    ) {
      return
    }

    setManaging(true)
    setManageError("")
    setManageStatus(
      "Saving role..."
    )

    try {
      const res =
        await fetch(
          `${API_BASE}/auth/${getTenantSlug()}/users/${selectedUser.id}/role`,
          {
            method:
              "PATCH",
            headers: {
              "Content-Type":
                "application/json",
              Authorization:
                `Bearer ${getToken()}`,
            },
            body:
              JSON.stringify({
                role:
                  managedRole,
              }),
          }
        )

      const json =
        await res.json()
          .catch(() => ({}))

      if (
        !res.ok ||
        !json?.ok
      ) {
        throw new Error(
          json?.error ||
            "Role update failed"
        )
      }

      setSelectedUser(
        json.user
      )

      setManagedRole(
        json.user?.role ||
          managedRole
      )

      setManageStatus(
        "Role updated successfully"
      )

      await loadAll()
    } catch (err: any) {
      setManageError(
        err?.message ||
          "Role update failed"
      )
      setManageStatus("")
    } finally {
      setManaging(false)
    }
  }

  async function saveManagedSubcontractorCompany() {
    if (
      !selectedUser?.id ||
      selectedUser.role !== "subcontractor"
    ) {
      return
    }

    if (
      !managedSubcontractorCompanyName.trim()
    ) {
      setManageError(
        "Company name is required for subcontractors"
      )
      return
    }

    setManaging(true)
    setManageError("")
    setManageStatus(
      "Saving subcontractor company..."
    )

    try {
      const res =
        await fetch(
          `${API_BASE}/auth/${getTenantSlug()}/users/${selectedUser.id}/subcontractor-company`,
          {
            method:
              "PATCH",
            headers: {
              "Content-Type":
                "application/json",
              Authorization:
                `Bearer ${getToken()}`,
            },
            body:
              JSON.stringify({
                company_name:
                  managedSubcontractorCompanyName.trim(),
              }),
          }
        )

      const json =
        await res.json()
          .catch(() => ({}))

      if (
        !res.ok ||
        !json?.ok
      ) {
        throw new Error(
          json?.error ||
            "Subcontractor company update failed"
        )
      }

      setSelectedUser(
        json.user
      )

      setManagedSubcontractorCompanyName(
        json.user
          ?.subcontractor_company_name ||
          managedSubcontractorCompanyName
      )

      setManageStatus(
        "Subcontractor company updated successfully"
      )

      await loadAll()
    } catch (err: any) {
      setManageError(
        err?.message ||
          "Subcontractor company update failed"
      )
      setManageStatus("")
    } finally {
      setManaging(false)
    }
  }

  async function setManagedFinancialsAuthorized(
    user: UserRow,
    financialsAuthorized: boolean
  ) {
    if (!user.id) return

    setManaging(true)
    setManageError("")
    setManageStatus(
      financialsAuthorized
        ? "Authorizing Financial Operations..."
        : "Revoking Financial Operations..."
    )

    try {
      const res =
        await fetch(
          `${API_BASE}/auth/${getTenantSlug()}/users/${user.id}/financials-authorized`,
          {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${getToken()}`,
            },
            body: JSON.stringify({
              financials_authorized:
                financialsAuthorized,
            }),
          }
        )

      const json =
        await res.json()
          .catch(() => ({}))

      if (!res.ok || !json?.ok) {
        throw new Error(
          json?.error ||
            "Financial Operations authorization update failed"
        )
      }

      if (
        selectedUser &&
        String(selectedUser.id) ===
          String(user.id)
      ) {
        setSelectedUser(json.user)
      }

      await loadAll()

      setManageStatus(
        financialsAuthorized
          ? "Financial Operations authorized"
          : "Financial Operations access revoked"
      )
    } catch (err: any) {
      setManageError(
        err?.message ||
          "Financial Operations authorization update failed"
      )
      setManageStatus("")
    } finally {
      setManaging(false)
    }
  }

  async function resetManagedPassword() {
    if (
      !selectedUser?.id
    ) {
      return
    }

    if (
      newPassword.length < 6
    ) {
      setManageError(
        "New password must be at least 6 characters"
      )
      return
    }

    if (
      newPassword !==
      confirmNewPassword
    ) {
      setManageError(
        "Passwords do not match"
      )
      return
    }

    setManaging(true)
    setManageError("")
    setManageStatus(
      "Resetting password..."
    )

    try {
      const res =
        await fetch(
          `${API_BASE}/auth/${getTenantSlug()}/users/${selectedUser.id}/reset-password`,
          {
            method:
              "POST",
            headers: {
              "Content-Type":
                "application/json",
              Authorization:
                `Bearer ${getToken()}`,
            },
            body:
              JSON.stringify({
                newPassword,
              }),
          }
        )

      const json =
        await res.json()
          .catch(() => ({}))

      if (
        !res.ok ||
        !json?.ok
      ) {
        throw new Error(
          json?.error ||
            "Password reset failed"
        )
      }

      setNewPassword("")
      setConfirmNewPassword("")

      setManageStatus(
        "Password reset successfully"
      )

      await loadAll()
    } catch (err: any) {
      setManageError(
        err?.message ||
          "Password reset failed"
      )
      setManageStatus("")
    } finally {
      setManaging(false)
    }
  }

  async function deactivateManagedUser() {
    if (
      !selectedUser?.id
    ) {
      return
    }

    const confirmed =
      window.confirm(
        `Remove Navigator access for ${selectedUser.full_name || selectedUser.email}? The historical user record will be preserved.`
      )

    if (!confirmed) {
      return
    }

    setManaging(true)
    setManageError("")
    setManageStatus(
      "Removing access..."
    )

    try {
      const res =
        await fetch(
          `${API_BASE}/auth/${getTenantSlug()}/users/${selectedUser.id}/deactivate`,
          {
            method:
              "POST",
            headers: {
              Authorization:
                `Bearer ${getToken()}`,
            },
          }
        )

      const json =
        await res.json()
          .catch(() => ({}))

      if (
        !res.ok ||
        !json?.ok
      ) {
        throw new Error(
          json?.error ||
            "Remove user failed"
        )
      }

      setSelectedUser(
        json.user
      )

      setManageStatus(
        "User access removed. Historical record preserved."
      )

      await loadAll()
    } catch (err: any) {
      setManageError(
        err?.message ||
          "Remove user failed"
      )
      setManageStatus("")
    } finally {
      setManaging(false)
    }
  }

  useEffect(() => {
    loadAll()
  }, [])

  return (
    <div
      style={{
        minHeight: "100vh",
        background:
          "linear-gradient(135deg, rgba(0,25,70,1) 0%, rgba(2,18,47,1) 45%, rgba(8,42,102,1) 100%)",
        color: "#e8eefc",
        padding: "28px",
      }}
    >
      <div
        style={{
          maxWidth: "1200px",
          margin: "0 auto",
          display: "grid",
          gap: "24px",
        }}
      >
        <section style={{ ...cardStyle, minHeight: 0 }}>
          <h2>Set up PashLoc IV</h2>
          <p>Register a PashLoc IV signing device once, then use it to approve Navigator sign-ins from other computers.</p>
          <p><strong>Important:</strong> Open the registration link on the phone you want to use for approvals, not on this computer. The signing key stays on whichever device opens the link.</p>
          <button type="button" style={secondaryButtonStyle} disabled={mfaEnrollmentLoading}
            onClick={startPashLocEnrollment}>{mfaEnrollmentLoading ? "Preparing..." : "Set up PashLoc IV"}</button>
          <div><button type="button" style={secondaryButtonStyle}
            disabled={mfaStatusChecking} onClick={checkPashLocRegistration}>
            {mfaStatusChecking ? "Checking..." : "Check signing-device registration"}
          </button></div>
          {mfaRegistered && <p role="status">A signing device is registered. Navigator verified its signed registration proof but cannot determine whether it is a phone or computer. Use the registered device to approve logins from other computers.</p>}
          {mfaRegistered && <div>
            <p>To move your signing key from a computer to your phone, use a signed Navigator session on the registered computer. The original key remains active until the phone completes verified registration. Completing replacement will require signing in again.</p>
            <button type="button" style={secondaryButtonStyle} disabled={mfaEnrollmentLoading}
              onClick={replacePashLocSigningDevice}>Move signing device to phone</button>
          </div>}
          {mfaEnrollmentError && <p role="alert">{mfaEnrollmentError}</p>}
          {mfaEnrollment && <div style={{ overflowWrap: "anywhere" }}>
            <p>Open this link on the phone you want to use for approvals, not on this computer. Enter the one-time grant there. Expires {formatDate(mfaEnrollment.expiresAt)}.</p>
            <p>Copy the registration link and open it on your phone:</p>
            <code>{mfaEnrollment.enrollmentLink}</code>
            <div><button type="button" style={secondaryButtonStyle} onClick={() => navigator.clipboard.writeText(mfaEnrollment.enrollmentLink)}>Copy registration link</button></div>
            <p>One-time registration grant:</p>
            <code>{mfaEnrollment.oneTimeGrant}</code>
            <div><button type="button" style={secondaryButtonStyle}
              onClick={() => navigator.clipboard.writeText(mfaEnrollment.oneTimeGrant)}>
              Copy registration grant</button></div>
            <p>Keep the grant private. Enrollment does not activate MFA until device possession is verified.</p>
          </div>}
        </section>

        <div
          style={{
            background: "rgba(8, 22, 59, 0.9)",
            border: "1px solid rgba(81, 133, 255, 0.25)",
            borderRadius: "24px",
            padding: "24px",
            boxShadow: "0 12px 40px rgba(0,0,0,0.25)",
          }}
        >
          <div style={{ fontSize: "15px", opacity: 0.8, marginBottom: "8px" }}>
            Admin / Developer
          </div>
          <h1 style={{ margin: 0, fontSize: "42px", lineHeight: 1.1 }}>
            Users & Invitations
          </h1>
          <p style={{ marginTop: "12px", fontSize: "18px", opacity: 0.88 }}>
            Invite team members, review accepted users, and manage who can access the platform.
          </p>

          <div style={{ display: "flex", gap: "12px", flexWrap: "wrap", marginTop: "18px" }}>
            <a
              href="/"
              style={{
                textDecoration: "none",
                color: "#fff",
                background: "rgba(255,255,255,0.08)",
                border: "1px solid rgba(255,255,255,0.12)",
                padding: "10px 16px",
                borderRadius: "14px",
              }}
            >
              Back to Dashboard
            </a>
            <button
              onClick={loadAll}
              style={{
                color: "#fff",
                background: "linear-gradient(90deg, #2563eb 0%, #4aa8ff 100%)",
                border: "none",
                padding: "10px 16px",
                borderRadius: "14px",
                cursor: "pointer",
              }}
            >
              Refresh
            </button>
          </div>
        </div>

        <div
          style={{
            background: "rgba(8, 22, 59, 0.92)",
            border: "1px solid rgba(81, 133, 255, 0.25)",
            borderRadius: "24px",
            padding: "24px",
          }}
        >
          <h2 style={{ marginTop: 0, marginBottom: "18px" }}>Create Invitation</h2>

          <form
            onSubmit={handleInviteSubmit}
            style={{
              display: "grid",
              gap: "14px",
            }}
          >
            <div>
              <label style={{ display: "block", marginBottom: "8px", fontWeight: 700 }}>
                Full Name
              </label>
              <input
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Michelle Green"
                required
                style={inputStyle}
              />
            </div>

            <div>
              <label style={{ display: "block", marginBottom: "8px", fontWeight: 700 }}>
                Email
              </label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="michelle@g2groofing.com"
                required
                style={inputStyle}
              />
            </div>

            <div>
              <label style={{ display: "block", marginBottom: "8px", fontWeight: 700 }}>
                Mobile Phone
              </label>
              <input
                type="tel"
                value={mobilePhone}
                onChange={(e) => setMobilePhone(e.target.value)}
                placeholder="727-555-0123"
                required
                style={inputStyle}
              />
            </div>

            <div>
              <label style={{ display: "block", marginBottom: "8px", fontWeight: 700 }}>
                Role
              </label>
              <select value={role} onChange={(e) => setRole(e.target.value)} style={inputStyle}>
                <option value="admin">admin</option>
                <option value="sales">sales</option>
                <option value="manager">manager</option>
                <option value="staff">staff</option>
                <option value="subcontractor">subcontractor</option>
                {presentationInvitationAvailable && (
                  <option value="presentation">{t("presentation")}</option>
                )}
              </select>
              {role === "presentation" && (
                <p style={{ marginTop: "8px", opacity: 0.75 }}>
                  {t("presentationInvitationTestOnly")}
                </p>
              )}
            </div>

            {role === "subcontractor" ? (
              <div>
                <label style={{ display: "block", marginBottom: "8px", fontWeight: 700 }}>
                  Company Name
                </label>
                <input
                  value={subcontractorCompanyName}
                  onChange={(e) => setSubcontractorCompanyName(e.target.value)}
                  placeholder="Subcontractor company"
                  required
                  style={inputStyle}
                />
              </div>
            ) : null}

            <div style={{ display: "flex", gap: "12px", alignItems: "center", flexWrap: "wrap" }}>
              <button
                type="submit"
                disabled={submitting}
                style={{
                  color: "#fff",
                  background: "linear-gradient(90deg, #2563eb 0%, #4aa8ff 100%)",
                  border: "none",
                  padding: "12px 18px",
                  borderRadius: "14px",
                  cursor: "pointer",
                  fontWeight: 700,
                }}
              >
                {submitting ? "Creating..." : "Send Invitation"}
              </button>

              <span style={{ opacity: 0.85 }}>{status}</span>
            </div>

            {error ? (
              <div
                style={{
                  background: "rgba(150, 30, 30, 0.22)",
                  border: "1px solid rgba(255, 120, 120, 0.35)",
                  color: "#ffd1d1",
                  borderRadius: "14px",
                  padding: "12px 14px",
                }}
              >
                {error}
              </div>
            ) : null}

            {invitePreviewUrl ? (
              <div
                style={{
                  background: "rgba(255,255,255,0.05)",
                  border: "1px solid rgba(255,255,255,0.08)",
                  borderRadius: "14px",
                  padding: "12px 14px",
                  overflowWrap: "anywhere",
                }}
              >
                <strong>Latest invite URL:</strong>
                <div style={{ marginTop: "8px", opacity: 0.92 }}>{invitePreviewUrl}</div>

                <div style={{ display: "flex", gap: "10px", flexWrap: "wrap", marginTop: "12px" }}>
                  <button
                    type="button"
                    onClick={handleCopyInvite}
                    style={secondaryButtonStyle}
                  >
                    {copied ? "Copied" : "Copy Invite URL"}
                  </button>

                  <a
                    href={invitePreviewUrl}
                    target="_blank"
                    rel="noreferrer"
                    style={secondaryLinkStyle}
                  >
                    Open Invite
                  </a>
                </div>
              </div>
            ) : null}
          </form>
        </div>

        {selectedUser ? (
          <section
            ref={managePanelRef}
            style={cardStyle}
          >
            <div
              style={{
                display:
                  "flex",
                justifyContent:
                  "space-between",
                gap:
                  "16px",
                alignItems:
                  "flex-start",
                flexWrap:
                  "wrap",
              }}
            >
              <div>
                <div
                  style={{
                    fontSize:
                      "14px",
                    opacity:
                      0.72,
                    marginBottom:
                      "6px",
                  }}
                >
                  Manage User
                </div>

                <h2
                  style={{
                    margin:
                      0,
                  }}
                >
                  {selectedUser.full_name ||
                    "Unnamed User"}
                </h2>

                <div
                  style={{
                    marginTop:
                      "6px",
                    opacity:
                      0.9,
                  }}
                >
                  {selectedUser.email}
                </div>
              </div>

              <button
                type="button"
                onClick={
                  closeManageUser
                }
                style={
                  secondaryButtonStyle
                }
              >
                Close
              </button>
            </div>

            <div
              style={{
                marginTop:
                  "18px",
                display:
                  "grid",
                gap:
                  "8px",
              }}
            >
              <div>
                <strong>
                  Status:
                </strong>{" "}
                {selectedUser.is_active ===
                false
                  ? "Former User"
                  : "Active"}
              </div>

              <div>
                <strong>
                  User ID:
                </strong>{" "}
                {selectedUser.email}
              </div>

              <div>
                <strong>
                  Joined:
                </strong>{" "}
                {formatDate(
                  selectedUser.created_at
                )}
              </div>

              <div>
                <label
                  htmlFor="managed-user-language"
                  style={{
                    display: "block",
                    marginBottom: "8px",
                    fontWeight: 700,
                  }}
                >
                  Preferred Language
                </label>

                <div style={{
                  display: "flex",
                  gap: "10px",
                  alignItems: "center",
                  flexWrap: "wrap",
                }}>
                  <select
                    id="managed-user-language"
                    value={managedPreferredLanguage}
                    disabled={managing || selectedUser.is_active === false}
                    onChange={(e) =>
                      setManagedPreferredLanguage(
                        e.target.value as WorkforceLanguage
                      )
                    }
                    style={{
                      padding: "10px",
                      borderRadius: "8px",
                    }}
                  >
                    <option value="en">English</option>
                    <option value="es">Español</option>
                  </select>

                  <button
                    type="button"
                    onClick={() => void saveManagedPreferredLanguage()}
                    disabled={managing || selectedUser.is_active === false}
                    style={secondaryButtonStyle}
                  >
                    Save Language
                  </button>
                </div>
              </div>

              <div>
                <label
                  style={{
                    display: "block",
                    marginBottom: "8px",
                    fontWeight: 700,
                  }}
                >
                  Full Name
                </label>

                <div
                  style={{
                    display: "flex",
                    gap: "10px",
                    alignItems: "center",
                    flexWrap: "wrap",
                  }}
                >
                  <input
                    value={managedFullName}
                    onChange={(e) =>
                      setManagedFullName(
                        e.target.value
                      )
                    }
                    placeholder="Full name"
                    disabled={managing}
                    style={{
                      ...inputStyle,
                      flex: "1 1 260px",
                    }}
                  />

                  <button
                    type="button"
                    onClick={saveManagedFullName}
                    disabled={
                      managing ||
                      !managedFullName.trim() ||
                      managedFullName.trim() ===
                        (selectedUser.full_name || "").trim()
                    }
                    style={secondaryButtonStyle}
                  >
                    Save Name
                  </button>
                </div>
              </div>

              <div
                style={{
                  marginTop: "10px",
                }}
              >
                <label
                  style={{
                    display: "block",
                    fontWeight: 700,
                    marginBottom: 6,
                  }}
                >
                  Mobile Phone
                </label>
                <div
                  style={{
                    display: "flex",
                    gap: 8,
                    alignItems: "center",
                    flexWrap: "wrap",
                  }}
                >
                  <input
                    type="tel"
                    value={managedMobilePhone}
                    onChange={(e) =>
                      setManagedMobilePhone(
                        e.target.value
                      )
                    }
                    disabled={managing}
                    placeholder="Mobile phone"
                    style={{
                      ...inputStyle,
                      maxWidth: "260px",
                    }}
                  />
                  <button
                    type="button"
                    onClick={saveManagedMobilePhone}
                    disabled={managing}
                    style={secondaryButtonStyle}
                  >
                    Save Mobile Phone
                  </button>
                </div>
              </div>

              {selectedUser.is_active ===
              false ? (
                <div>
                  <strong>
                    Access ended:
                  </strong>{" "}
                  {formatDate(
                    selectedUser.deactivated_at
                  )}
                </div>
              ) : null}
            </div>

            {selectedUser.role ===
            "platform_owner" ? (
              <div
                style={{
                  marginTop:
                    "18px",
                  padding:
                    "14px",
                  borderRadius:
                    "14px",
                  background:
                    "rgba(255,255,255,0.05)",
                  border:
                    "1px solid rgba(255,255,255,0.10)",
                }}
              >
                Platform owner is protected.
                <div style={{ marginTop: 12 }}>
                  <button type="button" style={secondaryButtonStyle}
                    disabled={managing || oimAccessLoading}
                    onClick={() => selectedUser && setManagedOimAuthorized(selectedUser, !oimAuthorized)}>
                    Operational Intelligence Authorized: {oimAccessLoading ? "CHECKING" : oimAuthorized ? "ON" : "OFF"}
                  </button>
                </div>

                <div
                  style={{
                    marginTop: "14px",
                  }}
                >
                  <button
                    type="button"
                    disabled={managing}
                    onClick={() =>
                      setManagedFinancialsAuthorized(
                        selectedUser,
                        !Boolean(
                          selectedUser.financials_authorized
                        )
                      )
                    }
                    style={{
                      ...secondaryButtonStyle,
                      fontWeight: 800,
                    }}
                  >
                    Financials Authorized:{" "}
                    {selectedUser.financials_authorized
                      ? "ON"
                      : "OFF"}
                  </button>
                </div>
</div>
            ) : Number(
                selectedUser.id
              ) ===
              currentUserId ? (
              <div
                style={{
                  marginTop:
                    "18px",
                  padding:
                    "14px",
                  borderRadius:
                    "14px",
                  background:
                    "rgba(255,255,255,0.05)",
                  border:
                    "1px solid rgba(255,255,255,0.10)",
                }}
              >
                This is your account.
                Use your own account
                settings for password
                changes. Self role changes
                and self-removal are
                blocked.
              </div>
            ) : selectedUser.is_active ===
              false ? (
              <div
                style={{
                  marginTop:
                    "18px",
                  padding:
                    "14px",
                  borderRadius:
                    "14px",
                  background:
                    "rgba(255,255,255,0.05)",
                  border:
                    "1px solid rgba(255,255,255,0.10)",
                }}
              >
                This former user's
                historical record is
                retained. No active
                account changes are
                available.
              </div>
            ) : (
              <div
                style={{
                  marginTop:
                    "22px",
                  display:
                    "grid",
                  gap:
                    "24px",
                  gridTemplateColumns:
                    "repeat(auto-fit, minmax(280px, 1fr))",
                }}
              >
                <div>
                  <h3
                    style={{
                      marginTop:
                        0,
                    }}
                  >
                    Role / Permissions
                  </h3>

                  <div
                    style={{
                      marginBottom:
                        "18px",
                      padding:
                        "14px",
                      borderRadius:
                        "14px",
                      border:
                        "1px solid rgba(255,255,255,0.10)",
                      background:
                        "rgba(255,255,255,0.05)",
                    }}
                  >
                    <div
                      style={{
                        fontWeight:
                          800,
                      }}
                    >
                      Financial Operations
                    </div>

                    <div
                      style={{
                        marginTop:
                          "6px",
                        opacity:
                          0.75,
                        fontSize:
                          "13px",
                        lineHeight:
                          1.5,
                      }}
                    >
                      Master access to this user's
                      Financial Operations workspace.
                      Detailed financial permissions
                      are managed inside Financial
                      Operations.
                    </div>

                    <button
                      type="button"
                      disabled={managing}
                      onClick={() =>
                        setManagedFinancialsAuthorized(
                          selectedUser,
                          !Boolean(
                            selectedUser
                              .financials_authorized
                          )
                        )
                      }
                      style={{
                        ...secondaryButtonStyle,
                        marginTop:
                          "12px",
                        fontWeight:
                          800,
                      }}
                    >
                      Financials Authorized:{" "}
                      {selectedUser
                        .financials_authorized
                        ? "ON"
                        : "OFF"}
                    </button>
                  </div>


                  {selectedUser.role === "subcontractor" ? (
                    <WorkforceCompanyCrew
                      key={String(selectedUser.id)}
                      companyId={selectedUser.subcontractor_company_id}
                    />
                  ) : null}

                  {["platform_owner", "tenant_admin", "admin"].includes(selectedUser.role) ? (
                    <div style={{ marginBottom: 16, padding: 14, border: "1px solid rgba(255,255,255,0.10)", borderRadius: 14 }}>
                      <strong>Operational Intelligence</strong>
                      <p>Explicit Navigator administrator access; separate from Financial Operations.</p>
                      <button type="button" style={secondaryButtonStyle}
                        disabled={managing || oimAccessLoading}
                        onClick={() => setManagedOimAuthorized(selectedUser, !oimAuthorized)}>
                        Operational Intelligence Authorized: {oimAccessLoading ? "CHECKING" : oimAuthorized ? "ON" : "OFF"}
                      </button>
                    </div>
                  ) : null}

                  {selectedUser.role === "subcontractor" ? (
                    <div
                      style={{
                        marginBottom:
                          "18px",
                      }}
                    >
                      <label
                        style={{
                          display:
                            "block",
                          marginBottom:
                            "8px",
                          fontWeight:
                            700,
                        }}
                      >
                        Subcontractor Company
                      </label>

                      <input
                        value={
                          managedSubcontractorCompanyName
                        }
                        onChange={(e) =>
                          setManagedSubcontractorCompanyName(
                            e.target.value
                          )
                        }
                        placeholder="Company name"
                        style={
                          inputStyle
                        }
                      />

                      <button
                        type="button"
                        disabled={
                          managing
                        }
                        onClick={
                          saveManagedSubcontractorCompany
                        }
                        style={{
                          ...secondaryButtonStyle,
                          marginTop:
                            "12px",
                        }}
                      >
                        Save Company
                      </button>
                    </div>
                  ) : null}

                  <select
                    value={
                      managedRole
                    }
                    onChange={(
                      e
                    ) =>
                      setManagedRole(
                        e.target
                          .value
                      )
                    }
                    style={
                      inputStyle
                    }
                  >
                    <option value="admin">
                      admin
                    </option>
                    <option value="sales">
                      sales
                    </option>
                    <option value="manager">
                      manager
                    </option>
                    <option value="staff">
                      staff
                    </option>
                    <option value="subcontractor">
                      subcontractor
                    </option>
                  </select>

                  <button
                    type="button"
                    disabled={
                      managing
                    }
                    onClick={
                      saveManagedRole
                    }
                    style={{
                      ...secondaryButtonStyle,
                      marginTop:
                        "12px",
                    }}
                  >
                    Save Role
                  </button>
                </div>

                <div>
                  <h3
                    style={{
                      marginTop:
                        0,
                    }}
                  >
                    Reset Password
                  </h3>

                  <input
                    type="password"
                    value={
                      newPassword
                    }
                    onChange={(
                      e
                    ) =>
                      setNewPassword(
                        e.target
                          .value
                      )
                    }
                    placeholder="New password"
                    style={
                      inputStyle
                    }
                  />

                  <input
                    type="password"
                    value={
                      confirmNewPassword
                    }
                    onChange={(
                      e
                    ) =>
                      setConfirmNewPassword(
                        e.target
                          .value
                      )
                    }
                    placeholder="Confirm new password"
                    style={{
                      ...inputStyle,
                      marginTop:
                        "10px",
                    }}
                  />

                  <button
                    type="button"
                    disabled={
                      managing
                    }
                    onClick={
                      resetManagedPassword
                    }
                    style={{
                      ...secondaryButtonStyle,
                      marginTop:
                        "12px",
                    }}
                  >
                    Reset Password
                  </button>
                </div>

                <div>
                  <h3
                    style={{
                      marginTop:
                        0,
                    }}
                  >
                    Remove Access
                  </h3>

                  <p
                    style={{
                      opacity:
                        0.78,
                    }}
                  >
                    The user will become
                    a Former User. Their
                    historical record and
                    access dates are
                    preserved.
                  </p>

                  <button
                    type="button"
                    disabled={
                      managing
                    }
                    onClick={
                      deactivateManagedUser
                    }
                    style={{
                      color:
                        "#fff",
                      background:
                        "#991b1b",
                      border:
                        "1px solid rgba(255,255,255,0.12)",
                      padding:
                        "10px 14px",
                      borderRadius:
                        "12px",
                      cursor:
                        "pointer",
                      fontWeight:
                        700,
                    }}
                  >
                    Remove User
                  </button>
                </div>
              </div>
            )}

            {manageStatus ? (
              <div
                style={{
                  marginTop:
                    "18px",
                  color:
                    "#c7f9d4",
                }}
              >
                {manageStatus}
              </div>
            ) : null}

            {manageError ? (
              <div
                style={{
                  marginTop:
                    "18px",
                  color:
                    "#ffd1d1",
                }}
              >
                {manageError}
              </div>
            ) : null}
          </section>
        ) : null}

        <div
          style={{
            display: "grid",
            gap: "24px",
            gridTemplateColumns: "1fr 1fr",
          }}
        >
          <section style={cardStyle}>
            <h2 style={{ marginTop: 0 }}>
              Accepted Users
            </h2>

            {loading ? (
              <p>Loading...</p>
            ) : activeUsers.length ? (
              <div
                style={{
                  display: "grid",
                  gap: "12px",
                }}
              >
                {activeUsers.map(
                  (
                    user,
                    index
                  ) => (
                    <button
                      type="button"
                      key={getUserKey(
                        user,
                        index
                      )}
                      onClick={() =>
                        openManageUser(
                          user
                        )
                      }
                      style={{
                        ...rowStyle,
                        color:
                          "#e8eefc",
                        textAlign:
                          "left",
                        cursor:
                          "pointer",
                        width:
                          "100%",
                      }}
                    >
                      <div
                        style={{
                          fontWeight:
                            700,
                        }}
                      >
                        {user.full_name ||
                          "Unnamed User"}
                      </div>

                      <div
                        style={{
                          opacity:
                            0.9,
                        }}
                      >
                        {user.email}
                      </div>

                      <div
                        style={{
                          opacity:
                            0.75,
                        }}
                      >
                        Role:{" "}
                        {user.role}
                      </div>

                      <div
                        style={{
                          marginTop:
                            "6px",
                          fontWeight:
                            700,
                        }}
                      >
                        Financials Authorized:{" "}
                        {user.financials_authorized
                          ? "ON"
                          : "OFF"}
                      </div>

                      <div
                        style={{
                          opacity:
                            0.65,
                        }}
                      >
                        Joined:{" "}
                        {formatDate(
                          user.created_at
                        )}
                      </div>

                      <div
                        style={{
                          marginTop:
                            "8px",
                          opacity:
                            0.72,
                          fontSize:
                            "13px",
                        }}
                      >
                        Click to manage
                      </div>
                    </button>
                  )
                )}
              </div>
            ) : (
              <p>
                No active users yet.
              </p>
            )}

            <h3
              style={{
                marginTop:
                  "28px",
                marginBottom:
                  "12px",
              }}
            >
              Former Users
            </h3>

            {formerUsers.length ? (
              <div
                style={{
                  display: "grid",
                  gap: "12px",
                }}
              >
                {formerUsers.map(
                  (
                    user,
                    index
                  ) => (
                    <button
                      type="button"
                      key={getUserKey(
                        user,
                        index
                      )}
                      onClick={() =>
                        openManageUser(
                          user
                        )
                      }
                      style={{
                        ...rowStyle,
                        color:
                          "#e8eefc",
                        textAlign:
                          "left",
                        cursor:
                          "pointer",
                        width:
                          "100%",
                        opacity:
                          0.82,
                      }}
                    >
                      <div
                        style={{
                          fontWeight:
                            700,
                        }}
                      >
                        {user.full_name ||
                          "Unnamed User"}
                      </div>

                      <div>
                        {user.email}
                      </div>

                      <div
                        style={{
                          opacity:
                            0.75,
                        }}
                      >
                        Last role:{" "}
                        {user.role}
                      </div>

                      <div
                        style={{
                          opacity:
                            0.65,
                        }}
                      >
                        Joined:{" "}
                        {formatDate(
                          user.created_at
                        )}
                      </div>

                      <div
                        style={{
                          opacity:
                            0.65,
                        }}
                      >
                        Access ended:{" "}
                        {formatDate(
                          user.deactivated_at
                        )}
                      </div>
                    </button>
                  )
                )}
              </div>
            ) : (
              <p
                style={{
                  opacity:
                    0.72,
                }}
              >
                No former users.
              </p>
            )}
          </section>

          <section style={cardStyle}>
            <h2 style={{ marginTop: 0 }}>Pending Invitations</h2>
            {loading ? (
              <p>Loading...</p>
            ) : invitations.length ? (
              <div style={{ display: "grid", gap: "12px" }}>
                {invitations.map((invite, index) => (
                  <div key={getInvitationKey(invite, index)} style={rowStyle}>
                    <div style={{ fontWeight: 700 }}>{invite.full_name || "Unnamed Invite"}</div>
                    <div style={{ opacity: 0.9 }}>{invite.email}</div>
                    <div style={{ opacity: 0.75 }}>Role: {invite.role}</div>
                    <div style={{ opacity: 0.65 }}>Created: {formatDate(invite.created_at)}</div>
                    <div style={{ opacity: 0.65 }}>Accepted: {formatDate(invite.accepted_at)}</div>
                    <div style={{ opacity: 0.65 }}>Expires: {formatDate(invite.expires_at)}</div>
                  </div>
                ))}
              </div>
            ) : (
              <p>No invitations found.</p>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}

const inputStyle: React.CSSProperties = {
  width: "100%",
  boxSizing: "border-box",
  background: "rgba(255,255,255,0.06)",
  color: "#e8eefc",
  border: "1px solid rgba(255,255,255,0.10)",
  borderRadius: "14px",
  padding: "14px 16px",
  fontSize: "16px",
  outline: "none",
}

const cardStyle: React.CSSProperties = {
  background: "rgba(8, 22, 59, 0.92)",
  border: "1px solid rgba(81, 133, 255, 0.25)",
  borderRadius: "24px",
  padding: "24px",
  minHeight: "200px",
}

const rowStyle: React.CSSProperties = {
  background: "rgba(255,255,255,0.05)",
  border: "1px solid rgba(255,255,255,0.08)",
  borderRadius: "16px",
  padding: "14px 16px",
}

const secondaryButtonStyle: React.CSSProperties = {
  color: "#fff",
  background: "rgba(255,255,255,0.08)",
  border: "1px solid rgba(255,255,255,0.12)",
  padding: "10px 14px",
  borderRadius: "12px",
  cursor: "pointer",
  fontWeight: 700,
}

const secondaryLinkStyle: React.CSSProperties = {
  textDecoration: "none",
  color: "#fff",
  background: "rgba(255,255,255,0.08)",
  border: "1px solid rgba(255,255,255,0.12)",
  padding: "10px 14px",
  borderRadius: "12px",
  fontWeight: 700,
  display: "inline-flex",
  alignItems: "center",
}
