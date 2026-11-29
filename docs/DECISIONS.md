# Design decisions

Short records: context, options, decision, consequences. Written before the code and revised where the build
taught something (marked **Revised**).

## ADR-01: Real server code running in the browser (static demo)

**Context.** The product is a back-office workflow with four roles. A hosted demo with a shared database needs a
reset job, an owner key and a real attack surface, none of which a portfolio demo should carry.
**Options.** (a) Worker plus D1, shared state. (b) The same server code (Hono routes, services, SQL) running in the
page against SQLite compiled to WebAssembly, state in the visitor's browser. (c) A mock that returns canned JSON.
**Decision.** (b). The routes, role checks, triggers and journal are the code a Node or Worker deployment would run;
only the storage driver and the cookie transport differ (a `Db` interface with a `node:sqlite` driver for tests and
a `sql.js` driver for the browser; a `bridge` cookie mode because a script cannot read `Set-Cookie`).
**Consequences.** Per-visitor state, no hosting, works offline. The owner, reader and customer views all run in one
browser, so "the reader's phone" and "the treasurer's laptop" are two roles in one tab, not two devices. There is
no sync between devices; a real deployment needs one (see "what I would change"). A visitor who clears site data
loses their demo, which is why Reset exists and the banner says so.

## ADR-02: Whole cubic metres, whole shillings, no rounding inside a bill

**Context.** Money must be integers. The brief asks that rounding be "whole shillings and defined once".
**Options.** (a) Readings to 0.001 m³ and half-up rounding per band. (b) Readings in whole m³ and whole-shilling
rates, so a band charge is `m3 x rate` exactly.
**Decision.** (b). A reader records the black digits of the meter; tenths and litres are ignored (assumption A2).
Because both factors are integers, **no rounding happens inside a bill**; this is stronger than "rounded once" and
is a property test (`tests/tariff.test.ts`). The only rounding in the product is `roundHalfUp(n, d)` in
`src/shared/money.ts`, used for the estimate of a missing reading (average of recent use) and for percentages
(collection rate, non-revenue water), so it is defined once and tested once.
**Consequences.** Simple and auditable; a customer using 5.9 m³ is billed for what the digits show. A scheme that
wants finer resolution must change units, which touches the schema; noted under "what I would change".

## ADR-03: The tariff is a pure function with explicit bands

**Decision.** `computeCharge(tariff, use)` in `src/domain/tariff.ts` takes a standing charge and bands expressed
as cumulative upper bounds (`upTo`, the last is open) and returns one line per band touched plus the standing
charge, and a total that is the sum of those lines. `validateTariff` refuses unordered, duplicated or negative
bands, so a gap or an overlap cannot be stored. Properties (fast-check): use is never negative, the total is monotone
in use, the total equals standing plus the sum of the lines, the change per extra cubic metre is exactly the rate
of the band that metre falls in (so boundaries are continuous: no gap, no double count), and band cubic metres
add up to the use.
**Consequences.** The tariff is data, so changing a rate never changes code. A tariff is append-only and effective
from a period; a bill keeps the id of the tariff it used.

## ADR-04: Readings are a chain per meter; a reading can only go down through a replacement

**Decision.** `readings` is append-only. A correction is a new row that supersedes the old one, with a reason. A
trigger refuses a reading lower than the meter's previous effective one. A **meter replacement** is an explicit
record: a `final` reading on the old meter and an `opening` reading on the new one in one transaction; the
period's use is the sum of the two segments. One effective reading per meter per period (a unique index on the
non-superseded row).
**Consequences.** The "went backwards" error cannot be fixed by retyping; the reader is told what to do. A meter
that rolls over (99999 to 00000) must also be recorded as a replacement of the same meter; the screen says so.

## ADR-05: Estimates are trued up by volume, not by money

**Context.** A reader cannot always read a meter. The brief wants estimated bills clearly labelled and trued up.
**Options.** (a) Re-price the whole span at the next reading and credit or charge the difference. (b) Bill an
estimated volume now; at the next real reading compute the volume since the last real reading and subtract what was
already billed; if that is negative, carry the excess as a **volume credit** against future use.
**Decision.** (b). It needs no repricing of old bills, and every cubic metre is billed exactly once, which is the
property test: billed use minus remaining credit equals the movement of the meter.
**Consequences.** A customer over-estimated in a high band gets credit in cubic metres priced at the band they
fall into next month, not at the band they were overcharged. Accepted for simplicity; stated on the bill.

## ADR-06: A running account per customer, bills are immutable, adjustments need a second person

**Decision.** Balance = billed + approved charge adjustments - approved credit adjustments - payments allocated.
Bills and bill lines are append-only. A correction is an **adjustment** requested by one person and approved by
another (a trigger enforces `decided_by <> requested_by`, and a decided adjustment cannot change). Ageing is
computed on demand, oldest bill first, by a pure function (`src/domain/ageing.ts`); nothing about ageing is stored.
**Consequences.** No per-bill allocation rows (a payment is allocated to a customer, and ageing is derived). An
overpayment is a negative balance and is applied to the next bill by arithmetic. The accounts show this as a net
receivable; a stricter accountant would split customer credits into a liability account (ADR-07).

## ADR-07: Double-entry journal enforced in the database

**Decision.** Accounts: 1000 M-Pesa clearing, 1100 Water receivable, 2100 Unidentified receipts, 4000 Water sales,
4100 Reconnection fees, 5000 Adjustments. Every money event writes one balanced entry through one function
(`post`); a trigger refuses a line that would take either side past the entry's declared total, and the function
refuses to finish unless both sides equal it. `verifyLedger` re-derives the receivable from the bills, adjustments
and payments and compares; the dashboard shows the result, and the tests call it after random sequences.
**Consequences.** Updates and deletes on journal tables, receipts, readings, bills and allocations are refused by
triggers, so even a bug in the application layer cannot rewrite history.

## ADR-08: A customer proves who they are with the account number and the registered phone

**Context.** The brief says "enter the account number, see the bill and balance". An account number alone is
guessable (they are sequential) and would let anyone read any household's balance.
**Decision.** Account number plus the registered phone, compared against a keyed hash (HMAC-SHA-256 with a
per-database pepper). Failures say the same thing whatever was wrong; they are counted per account number and per
client, and a lockout window follows. Someone paying for a relative still can: the phone that **receives the
prompt** is typed at payment time and can be any phone; only the account view needs the registered one.
**Consequences.** A customer who changed phones cannot open the view and must ask the office (a real flow the
product does not yet have). The demo shows the sample account's number and phone in "Try this".

## ADR-09: The gateway client, the reference and the three modes

**Decision.** The business id sent as `reference` is the **account number** (short, no name, valid characters).
The `Idempotency-Key` is persisted with the request row before the call. Status polling honours `Retry-After` and
the gap rule; `payment.status` is the only truth; "succeeded" is accepted only when amount, reference, currency and
an M-Pesa receipt all match what was asked, otherwise the money goes to the exceptions queue. Three modes: the
owner's mock gateway (default), the real-prompt sandbox (opt-in, acknowledgement asked every time, flat KES 1,
receipt marked "sandbox test" and kept out of balances) and an in-page simulator for amounts above the mock's
KES 1,000 cap and for offline use. CI never calls any of them (a network guard fails the test run on any real fetch).
**Consequences.** Because the account number is the reference, the gateway itself refuses a second prompt while the
first is pending (`reference_pending`): a natural second line of defence against a double tap.

## ADR-10: Which period a payment belongs to, and what a month close freezes

**Decision.** A payment is booked in the period that is **open when it is recorded**. Closing a month freezes
readings, bills, adjustments and the period summary; it does not stop money arriving. A callback that arrives
after the close books into the next open period with a note naming the period the prompt was started in. A
success that arrives after the request had timed out is **never** applied automatically: it becomes an exception.
**Consequences.** Closed-month collection figures are as of the close and are not restated. A scheme that wants a
restated figure must reopen, which the product does not allow (a trigger refuses it).

## ADR-11: Disconnection is a decision, never an automatic state

**Decision.** The list is computed (overdue amount past the grace days at or above the threshold, no open dispute,
not already disconnected, not deferred). A manager approves or defers with a note. Approval posts the reconnection
fee as a visible charge. A later payment that clears the balance puts the customer in a reconnection queue; a
manager reconnects. Status is derived from the append-only decision rows, so there is no flag to flip.
**Consequences.** Deferring is recorded and visible; nothing disconnects because a date passed.

## ADR-12: Offline

**Decision.** A service worker caches every built file; the reader's entries are rows in the local database and are
marked "not yet submitted" until the round is submitted. In this demo "submit" marks the round complete inside the
same local database. It is **not** a network sync, and the README says so.
**Consequences.** Airplane mode after first load works. A real offline reader needs a sync design (conflict rules,
a device clock check, resubmission); I have not built or tested one.

## ADR-13: Dependencies

Runtime: `react`, `react-dom`, `hono`, `sql.js`, `@noble/hashes` (scrypt, HMAC, SHA-256 in pure JS so the same code
runs in Node and the browser). Everything else is development tooling. Lighthouse, axe and Playwright are dev dependencies so the
measurements are reproducible; Lighthouse pulls in a Sentry client under the source-available FSL-1.1-Apache-2.0 licence, which is
recorded as a dev-only exception in `scripts/licenses.ts` (never shipped, converts to Apache-2.0 after two years). No router, no state library, no CSS framework, no
date library (`Intl` and 30 lines of arithmetic). `npm audit` and licences are recorded under `docs/measurements/`.

## ADR-14: PIN hashing parameters

scrypt N=16384, r=8, p=1, 32-byte output, 16-byte salt per user. Measured in a browser and in Node; the numbers
are recorded in `docs/measurements/` once measured. Tests lower N for speed and one test pins the default.

## What I would change with more time

1. **A sync design for the reader** (a real queue with idempotent submit, a clock check, conflict rules). The
   demo's offline mode is a local database, not a sync.
2. **Finer meter resolution** (litres) and a decided rounding rule, once real schemes confirm what their notebooks hold.
3. **Customer credits as a liability account** and a refund flow, instead of a negative receivable.
4. **A void or reassign path for a mistakenly resolved payment** (reverse and re-allocate, both audited).
5. **Kiswahili.** The strings module is ready; the translation is not done.
6. **A real paybill statement sample** to validate the CSV column aliases against.

## ADR-15 (added during the build): a month cannot close while a prompt is waiting

**Context.** The brief lists "a callback late after month close" as a failure mode. Working through it showed that a prompt which
is still pending when the manager closes the month would later book into a month nobody was looking at.
**Decision.** Closing is blocked while any prompt is `sending` or `awaiting` (the page says how many). A prompt that the app gave
up on (after 15 minutes) and that the gateway later reports as a success is never applied by itself: it becomes a `late_success`
exception, and recording it (by importing the statement) books it in the month that is open **then**, with a note naming the
month it was paid in.
**Consequences.** The only way money reaches a closed month's accounts is through a person. A manager who really must close with a
prompt pending has to wait out the 15-minute window.

## ADR-16 (added during the build): the reading entry is compact on purpose

**Context.** The first reading screen put the field and the primary button 570 px down a 360 px phone, below the keypad.
**Decision.** The banner collapses to a line on phones; the screen title is the account number; the last reading and usual use
sit on one line; the live use sits between the field and the button; the keypad's Next key saves. A test fixes the layout at 480 px
of height.
**Consequences.** Less explanation on the screen (the label carries the hint); more reliance on the keypad key. Both are noted in
`docs/UX-REVIEW.md`.
