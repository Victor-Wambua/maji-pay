# Product definition: Maji Pay

A community water scheme turns monthly meter readings into bills, collects them by M-Pesa prompt, and shows how
much water was produced against how much was billed and paid for.

Everything here is a **hypothesis written before the build**. No scheme, reader, treasurer or customer has used
this product. Where the text says "assumption", it has not been checked with real people.

## 1. Problem

Small community water schemes (a borehole or a gravity line, a few hundred connections, a committee that
volunteers) bill from a notebook.

- A **meter reader** walks the lines and writes each reading in a book. A digit can be misread and nobody sees it
  until the customer complains.
- The **treasurer** types the book into a spreadsheet at night. Bills go out days late, and the tiered tariff
  (cheap first cubic metres, dearer after) is worked out by hand, with mistakes in both directions.
- Customers pay on a paybill and type the account number from memory. Wrong numbers land in a pile that someone
  matches against the statement on a Sunday.
- Nobody can say how much of the water the pump delivered was billed. A leak, a burst, an illegal tap or a stuck
  meter looks the same as a customer who simply uses less.

Who loses what, and when: the scheme loses revenue every month that bills are late or wrong, and cannot see
losses at all; the household that is over-billed has no way to dispute it except by arguing; the committee chair
cannot tell the members whether the scheme is solvent.

## 2. Users and context

| Persona                         | Device and connection                                                       | Language              | Situation                                                                                                              |
| ------------------------------- | --------------------------------------------------------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| **Meter reader**                | Cheap Android phone, one hand, often with no signal on the route, sun glare | English and Kiswahili | Walks a fixed route, a few dozen meters, reading by torchlight or in the heat. Wants speed and no data entry mistakes. |
| **Treasurer or scheme manager** | A shared laptop in a small office, patchy power                             | English and Kiswahili | Reviews readings, runs the bill, matches payments, approves disconnections.                                            |
| **Household customer**          | Phone, low data, shared handset                                             | Kiswahili first       | Wants to know what is owed, pay by prompt on their own phone, get a receipt.                                           |
| **Committee chair**             | Phone                                                                       | English and Kiswahili | Wants one page each month: billed, collected, water lost, trouble spots.                                               |

Kenyan context the product is built around: M-Pesa is the way people pay (paybill with an account number, or a
prompt on the payer's own phone); phones are shared and numbers change; power and signal fail; households pay in
parts, late, or for a relative. The Kiswahili column above is a design constraint (all copy sits in one strings
module so a translation can be added); **no Kiswahili translation ships in 0.1.0**.

## 3. Jobs to be done

1. When I walk my route, I want to enter each reading fast and be warned about a wrong one before I move on.
2. When the month's readings are in, I want correct bills out the same day, without redoing sums.
3. When a customer pays, I want it matched to the right account and receipted without me typing anything.
4. When a payment arrives with a wrong account number, I want help choosing, without the system guessing for me.
5. When a customer will not pay, I want a fair, written, approved list, not a decision made at the tap.
6. When the month ends, I want to see how much water we lost and freeze the numbers.

## 4. Core flows

Each has a happy path and the failure paths that matter. The full table of failure modes is in the README.

1. **Set up** a scheme: zones, routes (a route is an ordered list of meters, never a GPS track), a tariff (standing
   charge, tiered rates), grace days, reconnection fee, customers with a connection, a meter and an account number.
   _Fails:_ a tariff with a gap or an overlap between bands is refused with the band that is wrong.
2. **Meter round (reader).** Pick a route, key each reading on a numeric keypad, see the previous reading and the
   use live, submit the round. Works with no network after the first load. _Fails:_ a reading lower than the last
   is refused (the only way down is a recorded meter replacement); a second reading for the same month asks for a
   correction with a reason; a very high use is flagged; a meter that cannot be read is recorded with a reason
   and estimated.
3. **Bill run (treasurer).** Review flagged readings, approve, generate one bill per connection: standing charge,
   tiered use, balance brought forward. Printable. _Fails:_ the run is refused while a flag is unreviewed or a
   route is unsubmitted; a bill is never edited afterwards.
4. **Customer pays by prompt.** Account number and registered phone, see the bill and balance, pick an amount, get
   a prompt on their own phone, see "confirming" then a receipt. _Fails:_ gateway unreachable (nothing sent, safe
   to retry), prompt declined or timed out, amount above the gateway cap, a success the gateway cannot confirm
   (goes to a person).
5. **Paybill statement import (treasurer).** Paste or load a statement CSV; payments are matched by account
   number; a wrong number gets suggestions a person must choose from; unmatched money waits in a queue.
   _Fails:_ same receipt imported twice (ignored), unreadable rows (listed with a reason, never dropped).
6. **Disconnection and reconnection (manager).** A list of customers past grace with an arrears threshold, for the
   manager to approve or defer. A later payment puts the customer in a reconnection queue; a person reconnects.
7. **Dashboard.** Billed, collected, collection rate, arrears ageing, top consumers, **non-revenue water**,
   faults, exceptions waiting for a person.
8. **Receipts, statements, month close.** Gapless receipts, a statement per customer, a close that freezes the
   month.

## 5. Scope and non-goals

In scope: the eight flows above, four roles enforced by the server code, an append-only journal, an audit log,
installable offline use for the reader, a printable bill, receipt and statement.

Explicit non-goals, and why:

- **No real SMS.** Nothing is sent to anyone; reminder text is drafted for a person to send.
- **No IoT or smart meters.** Readings are keyed by a person. A smart meter is a different product and a different risk.
- **No regulator-approved tariff.** The sample tariff is **invented**. Kenyan water tariffs are set within a
  regulatory framework (the Water Act 2016 and the Water Services Regulatory Board's guidance); a real scheme must use
  its approved tariff. Not legal advice; confirm with a professional.
- **No legal advice on disconnection.** The product records who approved a disconnection and why. Whether a
  disconnection is lawful or fair in a given case is not decided here.
- **No real money and no real personal data.** Every customer, meter, route and phone number is synthetic.
- **No cents.** Amounts are whole shillings; the tariff is built so that no rounding happens inside a bill.
- **No GPS and no photos** of households or meters.
- **Not multi-scheme and not multi-user live.** The demo is one browser, one scheme (see ADR-01).

## 6. Assumptions and risks (all unvalidated)

| #   | Assumption                                                                                                 | How I would check it with real people                                                             |
| --- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| A1  | A reader can key a reading in under 10 seconds on a 360 px phone with one hand.                            | Time ten readers on a real route, three routes, record median and worst case.                     |
| A2  | Whole cubic metres are enough resolution for billing.                                                      | Ask three schemes what their notebooks record; compare a month of bills at m³ and at 0.1 m³.      |
| A3  | Customers will accept a prompt on their own phone with an account number plus registered phone as the key. | Test the sign-in step with ten households; watch for who does not know which phone is registered. |
| A4  | A treasurer prefers to review only flagged readings, not every one.                                        | Shadow a bill run; count how many flags are real errors. The flag thresholds are guesses.         |
| A5  | Committees will use a non-revenue-water figure once they can see it.                                       | Show it to one committee for three months; ask whether any decision changed.                      |
| A6  | The sample tariff shape (standing charge plus three bands) matches what small schemes use.                 | Collect the tariff sheets of five schemes.                                                        |

Risks: a wrong bill harms a household (so bills are immutable and correctable only by an adjustment a second
person approves); a disconnection is a serious act (so it needs a manager, excludes open disputes and lets the
manager defer); a reader typing a wrong digit is the commonest error (so the app shows the previous reading and
refuses a backwards reading).

## 7. Success measures (hypotheses, nothing measured)

- Median time to key one reading, 360 px phone: under 10 s (A1).
- Time from the last reading submitted to bills generated: under 15 minutes for 200 connections.
- Share of payments matched without a person: above 90 % (depends entirely on how customers type account numbers).
- Number of wrong-account payments waiting more than 7 days: zero.
- Non-revenue water as a percentage, tracked monthly. The sample's figure (about 30 %) is invented.

## 8. Regulatory and ethical notes

- **Data Protection Act 2019 (Kenya).** A real scheme holds personal data (a name, a phone number, a connection
  location) and is a data controller or processor; it needs to register with the Office of the Data Protection
  Commissioner where required, have a lawful basis and a privacy notice, and respect data-subject rights. The
  product's side: data minimisation (a name, a masked phone plus a keyed hash, a plot description; no ID numbers,
  no GPS, no photos), purpose limitation, a retention rule (contact details erased 12 months after a customer
  leaves; money records kept for the statutory period, assumption 7 years, confirm with a professional), a data
  export for one customer and an erase path for contact details. Not legal advice; confirm with a professional.
- **Fair treatment of people in difficulty.** Water is a basic need. The product never disconnects on its own,
  excludes customers with an open dispute, lets the manager defer with a note, and never hides a charge: the
  reconnection fee is a visible line on the account.
- **Estimates are labelled** as estimates on the bill and are trued up at the next real reading.
- **Sample data is labelled as sample**, the demo says what is simulated, and the sample tariff says it is invented.
