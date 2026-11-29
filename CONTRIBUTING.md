# Contributing

Thanks for looking. This is a portfolio project, but careful changes are welcome.

## Set up

```bash
npm ci
npm run check        # format, lint, types, unit and integration tests on both SQLite engines
npm run build
npx playwright install chromium   # once; add firefox and webkit for all engines
npx playwright test               # browser tests (set MAJI_ALL_ENGINES=1 for all three engines)
```

Node 22.18 or newer. Tests run TypeScript directly (type stripping), so source files use erasable syntax only: no enums,
namespaces or parameter properties, and `.ts` extensions on imports. If Playwright's bundled browser does not match,
set `CHROME_PATH` to a Chrome binary.

## Rules that do not bend

1. **Money is whole shillings and volumes are whole cubic metres, as integers.** No floats, no cents. Amounts come in through
   `src/shared/money.ts`; the tariff is `src/domain/tariff.ts` and a bill never rounds (docs/DECISIONS.md ADR-02).
2. **History is append-only.** Readings, bills, payments, allocations, receipts, the journal and the audit log reject `UPDATE`
   and `DELETE` in the database. A correction is a new row. Do not add a way around the triggers.
3. **Nothing uncertain is applied.** A fuzzy account match is a suggestion; a person chooses. A gateway `needs_review` or late
   success is never recorded as money on its own. Nothing disconnects by itself.
4. **Roles are checked in the services**, not only in the routes or the UI. A new route must appear in the role table in
   `tests/rbac.test.ts` or that test fails.
5. **No real data and no secrets.** Names, phone numbers, meters and receipts in the repo are synthetic. The only key in the page
   is the gateway's publishable demo key. Tests never call a live gateway (`tests/guard.ts` makes that fail loudly), and CI
   must not send a payment to the Safaricom sandbox.
6. **No new runtime requests** to third parties: no CDN, fonts, analytics or embeds.
7. **Every bug fix has a test that fails without it.** Every invariant is a property test or an exhaustive table.

## Commits and pull requests

Short imperative commit messages ("Refuse a reading below the last one"). One idea per commit. Fill in the pull request
template, and say how a money or reading change stays safe.

## Style

Prettier and ESLint run in CI (`npm run lint`, `npm run format`). Copy lives in `src/web/strings.ts`. Plain, short sentences; no
exclamation marks; amounts as `KES 1,250`.
