# Security checklist (reviewer reference)
Read when the diff touches user input, auth, data access, secrets, files, or calls to other systems.
Check only what the diff touches. Each hit is `[critical]` if exploitable, else `[required]`.

## Input and injection
- Every value from outside (request params, body, headers, cookies, query strings, files, env, CLI args,
  messages, webhooks) is validated for type, length, range and format at the boundary, before use.
- Queries are parameterised. No string-built SQL, NoSQL filters, shell commands, LDAP, XPath or regexes
  from user data. Shell calls pass an argument array, never a concatenated string.
- Output is encoded for its sink: HTML escaping (no raw `innerHTML` / `dangerouslySetInnerHTML` /
  `v-html` with user data), URL encoding, header values without CR/LF.
- File paths from input are normalised and confined to an allowed root (no `../`, no absolute paths,
  no symlink escape). Uploads check size, type and name; stored outside the web root.
- Templates, `eval`, `Function`, dynamic `import`/`require` never take user data.

## Authentication and authorisation
- Every new endpoint, route, handler, job or RPC checks authn AND authz, on the server side.
- Object-level access: the record loaded by id belongs to (or is allowed for) the caller (no IDOR).
- Role/permission checks are not only in the UI. Admin-only paths stay admin-only.
- Sessions/tokens: expiry checked, signature verified, no `alg: none`, logout invalidates, cookies are
  `HttpOnly`, `Secure`, `SameSite`. State-changing requests are CSRF-protected where cookies authenticate.
- Security rules / policies (database rules, IAM, RLS) changed in the diff are no looser than needed.

## Secrets and sensitive data
- No secrets, keys, tokens or passwords in code, tests, fixtures, config committed to git, or client bundles.
- Secrets come from env / secret manager; new ones are documented, not defaulted to a real value.
- Logs, errors, analytics and traces don't contain passwords, tokens, full card numbers, personal data
  or whole request bodies. Error responses don't leak stack traces or internals to the client.
- Crypto: standard libraries only, no home-made schemes, no MD5/SHA1 for passwords (use bcrypt/scrypt/
  argon2), secure random for tokens, constant-time comparison for secrets.

## Outbound calls and parsing
- SSRF: URLs built from input are checked against an allowlist; no requests to internal/metadata
  addresses on behalf of users. Redirects are not followed blindly.
- TLS verification is not disabled. Timeouts are set on outbound calls.
- Unsafe deserialisation: no `pickle`, `yaml.load` (unsafe loader), Java/PHP native deserialisation,
  or `JSON.parse` into prototypes (`__proto__`) on untrusted data. XML parsers have external entities off.
- Open redirects: redirect targets from input are relative or allowlisted.

## Abuse and failure
- Expensive or sensitive operations (login, signup, reset, send email/SMS, uploads) have rate limits
  or were rate-limited before the change.
- Errors fail closed: an exception in an auth/permission path denies, never allows.
- New dependencies: well known, pinned by the lockfile, no install scripts doing surprising things.

## Report
Name the input, the sink and the missing guard, e.g. `api/user.ts:42: req.query.id reaches the SQL
string unescaped. Fix: use a parameterised query.` If unsure it is reachable, say what to verify.
