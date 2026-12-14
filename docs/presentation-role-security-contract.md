# Presentation role security contract

Presentation access is additive and must never inherit staff permissions. Do not enable invitations until all acceptance checks pass.

- Authenticate with existing signed sessions; enforce tenant scope and revocation on every request.
- Deny all operational endpoints by default, including GET endpoints with side effects, integrations, downloads, and alternate routes. Explicitly allow only audited presentation projections and necessary authentication lifecycle routes.
- Return server-side allowlisted projections, not raw records. Use consistent tenant-scoped pseudonyms; never return raw customer identifiers, addresses, phones, emails, coordinates, storage URLs, or signatures.
- Free text, SMS, calendar descriptions, notes, and documents require approved sanitized representations; withhold when uncertain. Do not rely on regex masking alone.
- No operational writes, communications, scheduler controls, financial actions, or privilege changes. Authentication lifecycle is the only necessary exception.
- Test direct API requests, cross-tenant access, revoked sessions, role escalation, raw response leakage, file access, and existing staff workflows before deployment.
- Existing production roles, data, integrations, and automation remain unchanged.

Implementation boundary:

- The only Presentation business-data endpoint is `GET /presentation/:tenantSlug/overview`.
- Session validation (`GET /auth/me`) and the user's own saved interface language (`PATCH /auth/me/language`) remain available.
- The overview response is built from explicit job, customer, calendar, event, and document fields. It returns HMAC pseudonyms, allowlisted workflow categories, dates, and document status only.
- SMS bodies, notes, event messages, calendar titles and locations, customer identity/contact fields, raw database IDs, document metadata, signatures, and storage URLs are withheld.
- Presentation invitations are disabled unless `PRESENTATION_INVITATIONS_ENABLED=true` and the singular `PRESENTATION_INVITATION_TEST_EMAIL` is set to the controlled Chairman test account. The server accepts Presentation invitations only for that exact address (case-insensitive). Never configure a list of external recipients.
