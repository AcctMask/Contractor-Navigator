# Presentation role security contract

Presentation access is additive and must never inherit staff permissions. Do not enable invitations until all acceptance checks pass.

- Authenticate with existing signed sessions; enforce tenant scope and revocation on every request.
- Deny all operational endpoints by default, including GET endpoints with side effects, integrations, downloads, and alternate routes. Explicitly allow only audited presentation projections and necessary authentication lifecycle routes.
- Return server-side allowlisted projections, not raw records. Use consistent tenant-scoped pseudonyms; never return raw customer identifiers, addresses, phones, emails, coordinates, storage URLs, or signatures.
- Free text, SMS, calendar descriptions, notes, and documents require approved sanitized representations; withhold when uncertain. Do not rely on regex masking alone.
- No operational writes, communications, scheduler controls, financial actions, or privilege changes. Authentication lifecycle is the only necessary exception.
- Test direct API requests, cross-tenant access, revoked sessions, role escalation, raw response leakage, file access, and existing staff workflows before deployment.
- Existing production roles, data, integrations, and automation remain unchanged.
