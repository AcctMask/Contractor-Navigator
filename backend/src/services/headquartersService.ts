const HEADQUARTERS_COMPOSER_URL =
  process.env.HEADQUARTERS_COMPOSER_URL ||
  "https://actual-assistant-owner-controls.vercel.app/api/headquarters/compose"

const HEADQUARTERS_COMPOSER_SECRET =
  process.env.HEADQUARTERS_COMPOSER_SECRET || ""

export type HeadquartersCompositionCandidate = {
  schema_version?: number
  owner?: string
  capability?: string
  tenant_slug?: string
  consumer?: string
  task?: string
  channel?: string
  generated_at?: string
  model?: string
  subject?: string | null
  text: string
  html?: string | null
  learning_record_ids?: string[]
  [key: string]: unknown
}

export async function composeNavigatorCandidate(input: {
  tenantSlug: string
  task: string
  channel: string
  currentContext?: Record<string, unknown>
}): Promise<HeadquartersCompositionCandidate> {
  const tenantSlug = input.tenantSlug?.trim()
  const task = input.task?.trim()
  const channel = input.channel?.trim()

  if (!tenantSlug) {
    throw new Error("Navigator Headquarters composition requires tenantSlug")
  }

  if (!task) {
    throw new Error("Navigator Headquarters composition requires task")
  }

  if (!channel) {
    throw new Error("Navigator Headquarters composition requires channel")
  }

  if (!HEADQUARTERS_COMPOSER_SECRET) {
    throw new Error("HEADQUARTERS_COMPOSER_SECRET is required")
  }

  const response = await fetch(
    HEADQUARTERS_COMPOSER_URL,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-aa-headquarters-composer-secret":
          HEADQUARTERS_COMPOSER_SECRET,
      },
      body: JSON.stringify({
        tenant_slug: tenantSlug,
        consumer: "navigator",
        task,
        channel,
        current_context:
          input.currentContext &&
          typeof input.currentContext === "object"
            ? input.currentContext
            : {},
      }),
    }
  )

  const payload: any =
    await response.json().catch(() => null)

  if (!response.ok) {
    const detail =
      payload &&
      typeof payload.error === "string"
        ? `: ${payload.error}`
        : ""

    throw new Error(
      `Headquarters composer failed: ${response.status}${detail}`
    )
  }

  const candidate =
    payload?.candidate

  if (
    !candidate ||
    typeof candidate !== "object" ||
    typeof candidate.text !== "string" ||
    candidate.text.trim() === ""
  ) {
    throw new Error(
      "Headquarters composer returned no usable Navigator candidate"
    )
  }

  return candidate as HeadquartersCompositionCandidate
}


const HEADQUARTERS_OPERATIONAL_OBSERVATION_URL =
  process.env.HEADQUARTERS_OPERATIONAL_OBSERVATION_URL ||
  "https://actual-assistant-owner-controls.vercel.app/api/headquarters/operational-observation";


// Bind Navigator's numeric CRM ID AND slug to the canonical Owner Controls
// UUID via a server-only, release-qualified mapping. Legacy Good2Go has no
// provisioned DNA UUID in Navigator. Do not guess, fall back to numeric IDs,
// or let a caller supply the Headquarters identity independently.
type ObservationTenantBinding = {
  navigator_tenant_id: string
  tenant_slug: string
  owner_controls_tenant_id: string
}

function resolveObservationTenantId(tenantId: string, tenantSlug: string): string {
  const validLocalId = (id: unknown): id is string =>
    typeof id === "string" && /^[1-9][0-9]*$/.test(id)
  const validSlug = (slug: unknown): slug is string =>
    typeof slug === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)
  const validUuid = (id: unknown): id is string =>
    typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)

  if (!validLocalId(tenantId) || !validSlug(tenantSlug)) {
    throw new Error("Headquarters observation requires a canonical Navigator tenant identity")
  }
  let bindings: unknown
  try {
    bindings = JSON.parse(process.env.HEADQUARTERS_OBSERVATION_TENANT_BINDINGS || "null")
  } catch {
    throw new Error("Headquarters observation tenant mappings unavailable")
  }
  if (!Array.isArray(bindings) || !bindings.length) {
    throw new Error("Headquarters observation tenant mappings unavailable")
  }
  const configured = bindings
  if (configured.some(b => !b || typeof b !== "object" || Array.isArray(b) ||
        !validLocalId(b.navigator_tenant_id) || !validSlug(b.tenant_slug) ||
        !validUuid(b.owner_controls_tenant_id)) ||
      ["navigator_tenant_id", "tenant_slug", "owner_controls_tenant_id"].some(
        key => new Set(configured.map(b => b[key])).size !== configured.length
      )) {
    throw new Error("Headquarters observation tenant mappings unavailable")
  }
  const binding = (configured as ObservationTenantBinding[]).find(
    b => b.navigator_tenant_id === tenantId && b.tenant_slug === tenantSlug
  )
  if (!binding) {
    throw new Error("Headquarters observation tenant mapping unavailable")
  }
  return binding.owner_controls_tenant_id
}

export async function submitNavigatorObservation(
  observation: {
    id: string;
    tenant_id: string;
    tenant_slug: string;
    assistant_type: string;
    type: string;
    summary: string;
    observed_at: string;
    approved_at: string;
    evidence: Record<string, unknown>;
  }
): Promise<void> {

  const token = process.env.HEADQUARTERS_BOUNDARY_TOKEN || ""
  if (!/^[A-Za-z0-9._~-]{32,512}$/.test(token)) {
    throw new Error("HEADQUARTERS_BOUNDARY_TOKEN is missing or invalid")
  }
  if (new URL(HEADQUARTERS_OPERATIONAL_OBSERVATION_URL).protocol !== "https:") {
    throw new Error("Headquarters observation requires an HTTPS endpoint")
  }
  const canonicalTenantId = resolveObservationTenantId(
    observation.tenant_id, observation.tenant_slug
  )

  const response =
    await fetch(
      HEADQUARTERS_OPERATIONAL_OBSERVATION_URL,
      {
        method: "POST",
        redirect: "error",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type":
            "application/json",
          Accept:
            "application/json",
          "User-Agent":
            "aa-navigator-observation-producer",
        },
        body: JSON.stringify({
          status: "approved",
          id:
            observation.id,
          tenant_id:
            canonicalTenantId,
          tenant_slug:
            observation.tenant_slug,
          application:
            "navigator",
          assistant_type:
            observation.assistant_type,
          type:
            observation.type,
          summary:
            observation.summary,
          source_system:
            "aa-contractor-navigator",
          observed_at:
            observation.observed_at,
          approved_at:
            observation.approved_at,
          evidence:
            observation.evidence,
        }),
      }
    );

  if (!response.ok) {
    throw new Error(
      `Headquarters observation submission failed: ${response.status}`
    );
  }

  const payload: any =
    await response.json();

  if (payload?.ok !== true) {
    throw new Error(
      "Headquarters observation submission did not return ok=true"
    );
  }
}
