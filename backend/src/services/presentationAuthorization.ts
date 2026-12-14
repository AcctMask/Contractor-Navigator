type RequestLike = {
  headers: { authorization?: unknown }
  method: string
  routeOptions: { url?: string }
}

type ReplyLike = {
  code(status: number): ReplyLike
  send(payload: unknown): unknown
}

/** Fail closed before route handlers when a bearer is invalid or revoked. */
export async function enforcePresentationSession(
  request: RequestLike,
  reply: ReplyLike,
  getCurrentUser: (token: string) => Promise<{ role: string }>,
) {
  const authorization = String(request.headers.authorization || "")
  if (!authorization.startsWith("Bearer ")) return

  let actor: { role: string }
  try {
    actor = await getCurrentUser(authorization.slice(7))
  } catch {
    return reply.code(401).send({ ok: false, error: "Session no longer authorized" })
  }

  const route = request.routeOptions.url || ""
  if (actor.role === "presentation" && !(request.method === "GET" && route === "/auth/me")) {
    return reply.code(403).send({ ok: false, error: "Presentation access is read-only" })
  }
}
