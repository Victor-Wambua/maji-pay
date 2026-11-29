# Maji Pay

A community water scheme turns monthly meter readings into bills, collects them by M-Pesa prompt, and shows how much water was
produced against how much was billed and paid for.

**[Live demo](https://victor-wambua.github.io/maji-pay/) | [Source](https://github.com/Victor-Wambua/maji-pay) | [Case study](docs/CASE-STUDY.md)** · [Design decisions](docs/DECISIONS.md) · [Acceptance](docs/ACCEPTANCE.md)

| Reader on a phone                                                                                                 | Bill, printed                                                         | Dashboard on a laptop                                                         |
| ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| ![The reading screen at 390 px with a very high use flagged](docs/screenshots/reader-entry-flagged-390-light.png) | ![A water bill at 390 px](docs/screenshots/office-bill-390-light.png) | ![The dashboard at 1440 px](docs/screenshots/office-dashboard-1440-light.png) |

All data is synthetic, the tariff is invented, and no real money moves. This is a demonstration, not production software, and
**not a regulator-approved tariff**.

## What it is and who it is for

Small community water schemes bill from a notebook. A reader walks the lines, the treasurer retypes the book into a spreadsheet,
tiered tariffs are worked out by hand, payments arrive on a paybill with the wrong account number, and nobody can say how much
water is lost. Maji Pay is that workflow done properly for four people:

- the **meter reader**, on a cheap phone with patchy signal: key each reading, see the last reading and the use as you type, be
  refused a reading below the last, flagged for a very high one, record an estimate or a replaced meter;
- the **treasurer**, on a shared laptop: decide on what was flagged, make one bill per connection, import the paybill statement,
  fix wrong account numbers (suggestions only, never applied on a guess);
- the **manager**: approve credits and disconnections, set the tariff, close the month;
- the **household** and the **committee chair**: pay a bill by prompt on your own phone; read one page of billed, collected, water
  not billed, trouble spots.

The product definition, with personas, flows, assumptions and non-goals, is in [`docs/PRODUCT.md`](docs/PRODUCT.md).

## How it works

```
 reader / office / customer (React, hash routes, one browser)
        │ fetch('/api/…')
        ▼
 fetch adapter ──► Hono app (the same code a Node or Worker deployment runs)
                      │  role check → service → one BEGIN IMMEDIATE transaction
                      ▼
                  SQLite (sql.js, WebAssembly) ◄── triggers: append-only, no backwards reading,
                      │                              one reading a month, gapless receipts, closed month
                      ▼
                  IndexedDB (the database file, saved after every change; Reset demo clears it)

 gateway client ──► the owner's mock gateway (default) · the Safaricom sandbox (opt-in) · an in-page simulator
```

The main flow: **reading** (refused if below the last, flagged if odd) → **round submitted** (marked "not yet submitted" until
then) → **review** (a one-line decision for every flag, estimate and meter replacement) → **bill run** (tariff as a pure
function; estimates trued up by volume) → **payment** (prompt confirmed by the gateway, or a statement row matched by account
number) → **journal** (balanced, append-only) → **month close** (figures frozen).

- Money is whole shillings, volumes are whole cubic metres, and no rounding happens inside a bill (ADR-02, ADR-03).
- History is append-only: readings, bills, payments, allocations, receipts, the journal and the audit log reject `UPDATE` and
  `DELETE` in the database. A correction is a new row (ADR-04, ADR-06, ADR-07).
- Nothing uncertain is applied: a fuzzy account match, a gateway `needs_review` or a late success goes to a person; nothing
  disconnects by itself (ADR-09, ADR-11).
- In the demo, state is per visitor and lives in the browser. The reader, office and customer views run in one browser because
  this is a static demo; **Reset demo** (in the banner) restores a known state.

## Run it

Node 22.18 or newer.

```bash
npm ci
npm run dev            # http://localhost:5173
npm run build && npm run preview   # the built app on http://127.0.0.1:4817
```

## Tests

```bash
npm run check          # format, lint, types, the unit and integration suite on node:sqlite and on sql.js
npm run coverage       # the same suite with 90 % line and branch thresholds on the domain, server and shared code
npx playwright install chromium firefox webkit   # once
npm run build && npx playwright test             # set MAJI_ALL_ENGINES=1 for Firefox and WebKit too
npm run axe && npm run contrast                  # accessibility scan of every view, and computed contrast
npm run perf && npm run lighthouse               # mobile profile: 4x CPU, Slow 4G
npm run screenshots                              # docs/screenshots
```

If Playwright's bundled browser does not match, set `CHROME_PATH` to a Chrome binary. Tests never call a live gateway:
`tests/guard.ts` makes any real `fetch` fail, and the browser tests fake both gateway hosts and abort every other off-site request.

## What is verified and what is not

Evidence labels: **script** (a command anyone can re-run), **browser** (viewed in a real browser by the builder), **lead**
(verified by the lead), **not verified**. The full criteria table is [`docs/ACCEPTANCE.md`](docs/ACCEPTANCE.md).

| Area                                                                                                      | Evidence                                                                                                                                                                                                                                                                                                                | Label              |
| --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| Tariff, usage, true-up, ageing, non-revenue water                                                         | Property tests (fast-check) in `tests/tariff.test.ts`, `tests/usage.test.ts`, `tests/ageing.test.ts`                                                                                                                                                                                                                    | script             |
| Ledger balances; receipts gapless; allocations equal payments; balance = billed + adjustments − allocated | Property test over random sequences (`tests/invariants.test.ts`), triggers (`tests/appendOnly.test.ts`)                                                                                                                                                                                                                 | script             |
| Idempotent payments, gateway rules, double submit, races, late callbacks                                  | `tests/payments.test.ts`, `tests/gatewayFlow.test.ts`, `tests/concurrency.test.ts`                                                                                                                                                                                                                                      | script             |
| Roles on every endpoint; CSRF; lockout; sessions                                                          | `tests/rbac.test.ts` (every route must be in the table), `tests/http.test.ts`, `tests/auth.test.ts`, `tests/customerAuth.test.ts`                                                                                                                                                                                       | script             |
| Unit and integration                                                                                      | 315 tests (314 on `sql.js`; one file-lock test is `node:sqlite` only) on `node:sqlite` and on `sql.js`; coverage 98.62 % lines, 90.22 % branches on the domain, server and shared code                                                                                                                                  | script             |
| Browser flows, three engines                                                                              | 134 passed, 13 skipped with stated reasons, 0 failed on Chromium, Firefox and WebKit (`e2e/`), including the guided path end to end                                                                                                                                                                                     | script             |
| Accessibility (automated)                                                                                 | axe on every view at 320 and 1440 px, light and dark: 152 scans over 38 views, 0 violations of any impact; contrast computed: 62 pairs, 0 failures                                                                                                                                                                      | script             |
| Performance (lab, mobile profile)                                                                         | landing page 93 KB first load, shell JS 87 KB gzip, LCP 0.9 s, CLS 0; pages that start the in-page database 502 KB first load, Lighthouse Performance 84 to 87 (accessibility, best practices, SEO 100): [PERF-local.md](docs/measurements/PERF-local.md), [LIGHTHOUSE-local.md](docs/measurements/LIGHTHOUSE-local.md) | script             |
| Live demo                                                                                                 | {{LIVE}}                                                                                                                                                                                                                                                                                                                | script and browser |
| Screen readers (VoiceOver, TalkBack, NVDA)                                                                | Not run by the builder                                                                                                                                                                                                                                                                                                  | **not verified**   |
| Physical phones, tablets, Samsung Internet                                                                | Not run; engines are tested instead                                                                                                                                                                                                                                                                                     | **not verified**   |
| Real M-Pesa prompts, real Safaricom paybill statement format                                              | Mock gateway and a synthetic statement shaped like an export                                                                                                                                                                                                                                                            | **not verified**   |
| A reader keying under ten seconds a reading; a treasurer's real bill run                                  | Hypotheses (assumption A1, A4)                                                                                                                                                                                                                                                                                          | **not verified**   |
| The lead's independent Chrome pass                                                                        | Pending                                                                                                                                                                                                                                                                                                                 | **not yet done**   |

### Real and simulated

Real: the server code, the SQLite database, the tariff, the journal and its triggers, idempotency, the gateway client and its
rules. Simulated: the Daraja side in mock mode (the owner's mock gateway), the whole of the in-page "offline simulator", the
paybill statement (a synthetic file in the shape of a statement export, which has **not** been checked against a real one), and
every household, meter and payment. The sample tariff is invented. A real scheme needs its own till or paybill through Daraja
go-live, its approved tariff, and its data-protection obligations under the Data Protection Act 2019. Two KES 1 payments have
been completed with a PIN through the owner's sandbox (a small sample); whether a sandbox success debits a real wallet has not
been checked. Nothing here claims production readiness.

## Failure modes

| What goes wrong                                             | What happens                                                                                                                                                                                                  | Proved by                                                     |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| The network drops, or there is none, in the field           | The app and its database are in the page; readings are kept and marked "not yet submitted". (In the demo, submit marks the round complete locally: it is **not** a network sync.)                             | `e2e/offline.spec.ts`                                         |
| A reading is lower than the last                            | Refused with "choose Meter replaced"; the only way down is a recorded replacement                                                                                                                             | `tests/readings.test.ts`, trigger test, `e2e/reader.spec.ts`  |
| A second reading for a month                                | The same value changes nothing; a different one before submit replaces it (the old one stays in the history); after submit only the treasurer can, with a reason; the database refuses a second effective row | `tests/readings.test.ts`                                      |
| A meter cannot be read                                      | An estimate with a reason (the recent average); trued up by volume at the next real reading; two in a row are flagged                                                                                         | `tests/estimates.test.ts`                                     |
| A meter is replaced mid-month                               | Old meter's final reading plus new meter from its opening reading, added; both in the review list                                                                                                             | `tests/readings.test.ts`                                      |
| A very high or zero use                                     | Flagged, saved, and needs the treasurer's one-line decision before billing                                                                                                                                    | `tests/usage.test.ts`, `e2e/flows.spec.ts`                    |
| A payment arrives with a wrong account number               | Held as unidentified money with suggestions; a person chooses; never applied on a guess                                                                                                                       | `tests/statementImport.test.ts`, `e2e/flows.spec.ts`          |
| A customer overpays                                         | The balance goes negative (a credit) and is used by the next bill; nothing is lost                                                                                                                            | `tests/payments.test.ts`                                      |
| A payment after disconnection                               | The customer sees what clears the account (including the visible reconnection fee); once clear they join the reconnection queue; a manager reconnects, never automatic                                        | `tests/disconnection.test.ts`                                 |
| The gateway is slow or unreachable                          | Nothing is sent and retrying is safe (same idempotency key); a request that never reached the gateway is given up after 15 minutes with nothing charged                                                       | `tests/gatewayFlow.test.ts`                                   |
| The callback never arrives                                  | The gateway's own status is polled (back-off, `Retry-After`, paused when hidden); a timed-out request is watched for a day                                                                                    | `tests/gatewayFlow.test.ts`                                   |
| The callback arrives twice, or the page reloads mid-payment | One payment (idempotent by gateway id and by receipt); a reload resumes the request                                                                                                                           | `tests/gatewayFlow.test.ts`, `tests/payments.test.ts`         |
| The callback arrives late, after month close                | The month cannot close while a prompt is waiting; a success after a timeout is never applied by itself, and recording it books it in the open month with a note                                               | `tests/gatewayFlow.test.ts`, ADR-15                           |
| Two staff act at once                                       | One transaction each; the second is told; no double receipt number                                                                                                                                            | `tests/concurrency.test.ts`                                   |
| Storage is full or blocked                                  | The demo says it works for this visit only and starts again on reload                                                                                                                                         | `tests/persistence.test.ts`                                   |
| The clock is wrong                                          | Times are stored in UTC and displayed in Nairobi; the demo uses the visitor's clock (a real deployment must use server time)                                                                                  | `tests/moneyTime.test.ts`; residual risk in `docs/THREATS.md` |

## Limits and non-goals

No real SMS (reminder texts are drafted for a person to send); no smart meters; no regulator-approved tariff; no legal advice on
disconnection; no real money or personal data; no cents (whole shillings) and no litres (whole cubic metres); no GPS or photos; no
sync between devices (ADR-01, ADR-12); no refunds or voids in 0.1.0; no Kiswahili translation yet.

## Roadmap

A real sync design for the reader's phone; finer meter resolution; customer credits as a liability account and a refund flow; a
reassign-a-payment correction; Kiswahili; a check against a real paybill statement export. Each is explained in
`docs/DECISIONS.md` under "what I would change with more time".

## Licence

MIT. See [LICENSE](LICENSE). Security: [SECURITY.md](SECURITY.md). Contributing: [CONTRIBUTING.md](CONTRIBUTING.md).
