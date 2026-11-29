# Case study: Maji Pay

What was built, the decisions that shaped it, what went wrong and how it was found, what was measured, and what comes next.
Everything here is from the build itself. Nothing was tested with real meter readers, treasurers or households, and there are no
users, so there are no usage numbers.

## The problem

A small community water scheme bills from a notebook. The reader writes a number per meter; the treasurer retypes the book into a
spreadsheet at night; a three-band tariff is worked out by hand; customers pay on a paybill and type the account number from
memory; and nobody can say how much of the water that was pumped was ever billed. The scheme loses money every month the bills
are late or wrong, a household that is over-billed has no way to dispute it but to argue, and the committee cannot tell its
members whether the scheme is solvent. (Details and personas: `docs/PRODUCT.md`.)

## Constraints

- **Money and fairness first.** A wrong bill harms a household; a disconnection is a serious act. So a bill is never edited, a
  credit needs a second person, and nothing disconnects by itself.
- **The field is rough.** The reader has a cheap phone and often no signal, so the app must work offline and be fast to use with
  one hand.
- **Kenyan payments.** M-Pesa prompt or paybill with an account number; payments arrive late, twice, with the wrong number, or
  not at all. The owner's gateway is reused (mock by default; the real sandbox only opt-in).
- **A static demo.** No server to run and no real data, so the real server code runs in the browser (ADR-01).
- **Honesty.** An invented tariff, synthetic people, and a statement format that has not been checked against a real export.

## Decisions that mattered (see `docs/DECISIONS.md`)

1. **Whole cubic metres and whole shillings, so a bill never rounds** (ADR-02). The brief asked for rounding "defined once"; making
   rounding impossible inside a bill is stronger, and a property test proves it. The only rounding left (an estimate, a
   percentage) is one function.
2. **The tariff is data and a pure function** (ADR-03), with eight properties tested: no gap or double count at a band edge, the
   change per extra cubic metre equals the rate of the band it falls in, monotone, lines add up.
3. **A reading can go down only through a recorded meter replacement, enforced by a trigger** (ADR-04). The reader is told what
   to do instead of being allowed to retype.
4. **Estimates are trued up by volume, not by money** (ADR-05): no repricing of old bills, and one invariant ("billed use minus
   credit equals what the meter moved") that a property test checks over random sequences.
5. **A running account per customer, ageing derived** (ADR-06): no per-bill allocation rows to keep in step; the books agree
   because they are re-derived and compared (`verifyLedger`), not trusted.
6. **The customer needs the account number and the registered phone** (ADR-08), because account numbers are sequential and a
   balance is personal.
7. **The gateway flow is the same discipline as the other projects** (ADR-09): the idempotency key is stored before the call, the
   account number is the reference (so the gateway itself refuses a second prompt for the same account), a success is accepted
   only if amount, reference, currency and receipt all match, and `needs_review` or a late success goes to a person.
8. **A month cannot close while a prompt is waiting** (ADR-15), which turned "a callback late after month close" from an edge
   case into a rule.

## What went wrong, and how it was found

| What                                                                                                                                                            | How it was found                                                               | The fix                                                                                                               |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| My hand-worked tariff examples were wrong (20 m³ costs 1,480, not 1,320)                                                                                        | The first run of the worked-example test; the property tests passed throughout | The examples were corrected; the code was right. A property test is a better oracle than my arithmetic                |
| The sign-in form kept the previous role's username and PIN when the visitor followed a link to a different role, so "Open as treasurer" signed in as the reader | The guided-path browser test                                                   | The form is rebuilt when the role in the address changes                                                              |
| The meter-replacement dialog showed nothing when the old meter's final reading was lower than its last one                                                      | The reader browser test                                                        | The refusal is attached to the old meter's field                                                                      |
| The reading screen put its primary button 570 px down a 360 px phone; the demo banner alone took 135 px                                                         | A test that fixes the viewport at 480 px high (a keypad open)                  | Collapsible banner, one-line title, compact layout (ADR-16); the keypad's Next key saves                              |
| A stacked table overflowed at 200 % text on a 320 px phone                                                                                                      | The reflow test                                                                | The label column shares width as a percentage instead of a `rem` minimum                                              |
| The A5 bill printed on Letter paper                                                                                                                             | The print test checks the PDF page size                                        | A named `@page` for bills                                                                                             |
| A callback "late after close" could not happen the way I had written the test                                                                                   | Writing the test                                                               | Closing is blocked while a prompt is waiting; the real late case is a success after a timeout (ADR-15)                |
| Lighthouse, required as a dev dependency, brings a package under a source-available licence                                                                     | The licence check in CI                                                        | Recorded as a dev-only exception with the reason (ADR-13)                                                             |
| Several browser tests raced the sign-out redirect and ended on the wrong page                                                                                   | Flaky-looking failures that were real races                                    | A page that signs out now waits for the sign-in page before moving on, in the tests; the app's behaviour is unchanged |

## Results (measured)

- **Tests:** 315 unit and integration tests, run on `node:sqlite` and on `sql.js` (the engine the browser uses); 98.62 % line and
  90.22 % branch coverage over the domain, server and shared code; 134 browser tests passing on Chromium, Firefox and WebKit
  (13 skipped, each with a reason in `docs/ACCEPTANCE.md`).
- **Accessibility:** axe found nothing at any impact over 152 scans (38 views at 320 and 1440 px, light and dark); 62 contrast
  pairs computed, none short. Screen readers were not run.
- **Performance (lab, 4x CPU, Slow 4G):** shell JavaScript 87 KB gzip; the landing page is 93 KB, LCP 0.9 s, CLS 0, Lighthouse 100
  in all four categories. A page that starts the in-page database is 502 KB (SQLite WebAssembly is 328 KB of it) and scores 84 to
  87 on Performance because of about half a second of blocking time while the database starts and seeds. Those two numbers miss the
  standard's budgets and are recorded as such.
- **Sample scheme:** 24 households on 3 routes, three closed months and an open one, about 25 % of the water not billed in the open
  month when the guided path is followed (invented).

## What I would do next

1. Put the reader screen in front of ten readers on three real routes and time it (assumption A1). Everything about the field
   experience is a guess until then.
2. Design and test a real sync for the reader's phone: an idempotent submit, a device-clock check, and a conflict rule. The demo's
   "submit" is local only.
3. Check the statement import against a real paybill export from a scheme (assumption: the column names are modelled, not
   verified).
4. Kiswahili, with a reader who can tell me which words are wrong.
5. A refund and a reassign-a-payment correction, both as new rows.
