# Threat model

STRIDE-lite, written before the build and updated with the proof for each mitigation (the **Proof** column names
the test file or source file). The product is a demonstration with synthetic data and no real money, so this is
the model for the **real deployment** the code is shaped for. What the static demo changes is stated at the end.

## Assets

| Asset | Why it matters |
|---|---|
| The money ledger (bills, payments, journal) | Wrong or rewritten history means a household is mis-billed or a treasurer can hide a loss. |
| Meter readings | They are the input to every bill. A changed reading changes a bill. |
| Customer contact data (name, masked phone, phone hash) | Personal data under the Data Protection Act 2019. |
| Staff PINs and sessions | They authorise approvals, waivers and disconnections. |
| The gateway idempotency keys and payment ids | Reuse or replay would double-charge or double-credit. |
| The audit log | The only evidence of who did what. |

## Actors

Anonymous visitor; a customer (their own account only); a meter reader; a treasurer; a manager; a committee viewer
(read only); an insider with a role who wants more than the role allows; someone who can edit the database file
directly (a deployment operator, or a browser user in the demo); the payment gateway and its callbacks.

## Abuse cases and mitigations

| # | Abuse case | Mitigation | Proof |
|---|---|---|---|
| T1 | **Replayed gateway answer** credits the same money twice | Recording is idempotent by gateway payment id and by M-Pesa receipt (unique indexes); the second call returns what exists and writes nothing | `tests/payments.test.ts` |
| T2 | **Double submit** of a pay request (double tap, reload, retry) | The request row and its keys are stored before the gateway call; the same create key returns the same request; the gateway refuses a second prompt for the same reference while one is pending | `tests/gatewayFlow.test.ts` |
| T3 | **Race**: two staff approve or record the same thing at once | Every service call is one `BEGIN IMMEDIATE` transaction; uniqueness is a constraint, not a check; a trigger enforces gapless receipts | `tests/concurrency.test.ts` |
| T4 | **Tampered amount** or reference in a gateway answer | "Succeeded" is accepted only if amount, reference, currency and an M-Pesa receipt match the request; otherwise the money goes to an exception, not the ledger | `tests/gatewayFlow.test.ts` |
| T5 | **Callback alone as proof** | A callback is never trusted; the status is read from the gateway's own payment record. Late or review states never auto-apply | `tests/gatewayFlow.test.ts` |
| T6 | **Account enumeration**: walk through account numbers to read balances | Customer sign-in needs the account number and the registered phone; one error message for every failure; counted per account and per client with a 15-minute lockout | `tests/customerAuth.test.ts` |
| T7 | **Rate-limit evasion** by changing the client string | Limits are per account number as well as per client, so rotating the client does not free an account | `tests/customerAuth.test.ts` |
| T8 | **PIN guessing** on a staff account | Six-digit PINs hashed with scrypt, constant-time compare, dummy hash for unknown users, a doubling lockout (60 s to one hour), audited | `tests/auth.test.ts` |
| T9 | **Role escalation**: a reader approves a waiver, a treasurer disconnects | Every service function starts with a role check on the server; the UI hiding a button is cosmetic. A table of every endpoint against every role is a test | `tests/rbac.test.ts` |
| T10 | **Insider misuse: own approval** (one person requests and approves a credit) | `decided_by <> requested_by` is a database check; decided requests cannot change | `tests/adjustments.test.ts` |
| T11 | **Insider misuse: rewriting history** (edit a reading, a bill, a receipt or the journal) | Triggers refuse UPDATE and DELETE on those tables; a correction is a new row; the audit log is hash-chained and `verifyAuditChain` finds the first altered line | `tests/appendOnly.test.ts` |
| T12 | **Insider misuse: a reader lowers a reading** to reduce a friend's bill | A reading lower than the last is refused; going down needs a recorded replacement (audited, treasurer-visible); a changed reading is a superseding row with a reason, and after submit only a treasurer can supersede | `tests/readings.test.ts` |
| T13 | **Insider misuse: waiving a debt for a friend** | Waivers and credits are requests that a second person (manager) approves; the audit log and the dashboard show approvals; the amount cannot exceed the disputed bill | `tests/adjustments.test.ts` |
| T14 | **Disconnecting someone unfairly** | Never automatic; manager approval; open disputes excluded; deferral recorded; the reconnection fee is visible | `tests/disconnection.test.ts` |
| T15 | **Closed period changed** (back-dating a bill or reading) | Triggers refuse inserts into a closed period for readings, bills, adjustments and charges | `tests/periodClose.test.ts` |
| T16 | **Hostile statement CSV** (formula injection on export, huge file, odd columns, duplicate rows) | 1 MB and 5,000-row limits; unreadable rows are listed with a reason, never dropped; exports prefix formulas; receipts unique so a re-import is a no-op | `tests/statementImport.test.ts`, `tests/statement.test.ts`, `tests/http.test.ts` |
| T17 | **Stored XSS** through a customer name, a fault description or a note | React escapes output; text fields are length-limited and stripped of control characters; the CSP forbids inline script and forbids loading anything off-origin | `tests/privacy.test.ts`, `e2e/privacy.spec.ts` (a hostile description is shown as text and nothing runs) |
| T18 | **CSRF** on a state change | Every non-GET needs a custom header and the session's CSRF token; cookies are HttpOnly, Secure, SameSite=Strict in a real deployment | `tests/http.test.ts` |
| T19 | **Session theft on a shared computer** | Idle lock after 15 minutes, 30-minute idle expiry and 12-hour absolute expiry on the server, sign-out clears the session | `tests/auth.test.ts` |
| T20 | **Sandbox misuse**: sending a real prompt to someone else's phone | Opt-in only, acknowledgement asked every time and never remembered, flat KES 1, no phone prefill, the mock gateway only approves its own numbers | `e2e/customer.spec.ts` |
| T21 | **Personal data leakage** in logs, screenshots or exports | Logs carry a request id, method, path, status and timing only; phones appear masked; the audit detail holds ids and amounts; a data export and an erase path exist | `tests/privacy.test.ts` |
| T22 | **Dependency compromise** | Six runtime packages (React, ReactDOM, Hono, sql.js, @noble/hashes and React's scheduler), a lockfile, `npm audit` in CI, Dependabot grouped weekly, no postinstall scripts relied on | `docs/measurements/AUDIT.txt` |
| T23 | **Meter replaced mid-month to hide use** | Both segments are recorded; the final reading cannot be lower than the previous reading; the replacement is audited and flagged to the treasurer | `tests/readings.test.ts` |
| T24 | **Estimate abuse** (a friendly reader always estimates low) | Estimates need a reason from a list, are labelled on the bill, every estimate needs a treasurer's decision before billing (and the dashboard shows the estimated volume), and two consecutive estimates raise a flag | `tests/estimates.test.ts` |

## Residual risk

- **A treasurer and a manager who collude** can still approve a bad credit. The audit chain and the dashboard
  make it visible; nothing makes it impossible.
- **Demo storage is the browser.** Anyone with access to the browser profile can read or edit the demo's database,
  which is fine for synthetic data and is exactly why a real deployment must not run this way.
- **The static demo cannot send HTTP security headers.** The CSP rides in a `<meta>` tag (which cannot carry
  `frame-ancestors`, `report-uri` or sandbox), and `X-Frame-Options`, HSTS and the cookie flags are only
  demonstrable in the server code path (`tests/http.test.ts`), not on GitHub Pages.
- **The gateway answers are trusted once verified against the request**; a compromised gateway is out of scope.
- **Clock manipulation.** The demo clock is the visitor's. A real deployment takes server time; the reader app
  would need a check against it (not built).
- **Screen readers were not run by the builder** (see `docs/ACCEPTANCE.md`).

## OWASP ASVS level 1: items relevant to this product

Filled in as each is proven; "n/a" says why.

| ASVS area | Requirement (short) | Status | Proof |
|---|---|---|---|
| V2 | Passwords/PINs hashed with a slow salted hash | met | `src/server/crypto.ts`, `tests/auth.test.ts` |
| V2 | Rate limiting and lockout on authentication | met | `tests/auth.test.ts`, `tests/customerAuth.test.ts` |
| V2 | Generic failure messages (no user enumeration) | met | `tests/auth.test.ts` |
| V3 | Session tokens random, stored hashed, expire, revoked on sign-out | met | `tests/auth.test.ts` |
| V3 | Cookie flags HttpOnly, Secure, SameSite | met (server code), n/a on the static demo | `tests/http.test.ts` |
| V4 | Access control enforced on the server for every action | met | `tests/rbac.test.ts` |
| V4 | CSRF protection on state changes | met | `tests/http.test.ts` |
| V5 | Input validated on the server; allow-lists for enumerations; size limits | met | `tests/http.test.ts`, `tests/readings.test.ts` |
| V5 | Parameterised queries only | met | `src/server/**` (no string-built SQL with user data; the lint rule and a review) |
| V5 | Output encoding | met | React escaping; `e2e/privacy.spec.ts` |
| V7 | No sensitive data in logs | met | `tests/privacy.test.ts` |
| V8 | Minimal personal data; export and delete paths | met | `tests/privacy.test.ts` |
| V9/V14 | TLS and security headers | met in server code, partial on static host | `src/server/http/app.ts`, README |
| V10 | No malicious code, dependencies audited | met | `docs/measurements/AUDIT.txt` |
| V11 | Business-logic limits (no double spend, sequence, ordering) | met | `tests/invariants.test.ts`, `tests/concurrency.test.ts` |
| V12 | File upload limits | met (statement size and rows) | `tests/statementImport.test.ts` |
| V13 | API: JSON only, content type, method checks | met | `tests/http.test.ts` |
| V14 | Secrets not in the repo | met | CI secret scan |
