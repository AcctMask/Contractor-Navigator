import { useEffect, useState } from "react"
import { Navigate } from "react-router-dom"
import { getMe, type AuthUser } from "../lib/auth"

type Props = {
  children: React.ReactNode
  roles?: string[]
  unauthorizedTo?: string
}

export default function ProtectedRoute({
  children,
  roles,
  unauthorizedTo = "/",
}: Props) {
  const [loading, setLoading] = useState(true)
  const [user, setUser] = useState<AuthUser | null>(null)

  useEffect(() => {
    let active = true

    async function run() {
      try {
        const me = await getMe()
        if (active) setUser(me)
      } finally {
        if (active) setLoading(false)
      }
    }

    run()

    return () => {
      active = false
    }
  }, [])

  if (loading) {
    return (
      <div
        style={{
          minHeight: "100vh",
          background:
            "linear-gradient(135deg, rgba(0,25,70,1) 0%, rgba(2,18,47,1) 45%, rgba(8,42,102,1) 100%)",
          color: "#e8eefc",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: "20px",
        }}
      >
        Checking login...
      </div>
    )
  }

  if (!user) {
    return <Navigate to="/login" replace />
  }

  if (roles && roles.length && !roles.includes(user.role)) {
    return <Navigate to={user.role === "presentation" ? "/presentation" : unauthorizedTo} replace />
  }

  return <>{children}</>
}
