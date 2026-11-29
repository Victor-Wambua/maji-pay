# Changelog

All notable changes are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the
project uses [Semantic Versioning](https://semver.org/).

## [0.1.0] - 2026-11-29

First release: a working demonstration.

### Added

- Meter round for the reader: routes, keyed readings with the last reading and the use shown live, a refusal for a reading
  below the last one, flags for very high or zero use, estimates with a stated reason, meter replacement as an explicit
  record, a source-meter reading, and a round that is marked "not yet submitted" until handed in. Works offline in the browser.
- Tariff as a pure function (standing charge plus tiered rates) with property tests: use is never negative, the bill is
  monotone, lines add up to the total, boundaries have no gap or double count, and no rounding happens inside a bill.
- Bill run for the treasurer: a review list for flagged readings, estimates and replacements, one bill per connection with a
  balance brought forward, estimates trued up by volume at the next real reading, printable bills.
- Customer page: account number plus registered phone, bill and balance, pay by M-Pesa prompt through the owner's mock gateway,
  an offline simulator, and an opt-in Safaricom sandbox test behind an acknowledgement that is never remembered; receipts,
  statements, fault reports and questions about a bill.
- Gateway rules: idempotency key written before the call, the account number as the reference, polling with back-off and
  `Retry-After`, a success recorded only after amount, reference, currency and receipt match, `needs_review` and late success
  go to a person.
- Paybill statement import with exact matching and suggestions that are never applied on a guess; unmatched money held as
  unidentified receipts; an exceptions queue.
- Credits and corrections that need a second person; bill questions; disconnection list with deferral, a visible
  reconnection fee and a reconnection queue; nothing is automatic.
- Dashboard with billed, collected, collection rate, arrears ageing, top consumers, non-revenue water, faults and what needs
  a person; month close that freezes the period.
- Append-only journal enforced by database triggers, hash-chained audit log, four roles checked in the services.
- Static demo (GitHub Pages) running the real server code and SQLite in the browser, with a service worker, Reset and a guided
  path.

### Known missing

See the roadmap in the README.
