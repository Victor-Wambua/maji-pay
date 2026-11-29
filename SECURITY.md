# Security policy

Maji Pay is a demonstration. It holds only synthetic data and is not production software (see `docs/PRODUCT.md`). Reports are
still welcome, especially about money, access control or privacy.

## How to report

Use a private report: <https://github.com/Victor-Wambua/maji-pay/security/advisories/new>. Please do not open a public issue for
a security problem. Say what you found, how to reproduce it, and which file or endpoint is involved.

You will get an acknowledgement within a week. This is a one-person project: there is no bounty and no guaranteed fix time, but a
confirmed problem will be fixed in the open once a fix exists, with credit if you want it.

## In scope

- The server code in `src/server` (authentication, roles, the tariff and bill run, the journal, the gateway flow).
- The in-page runtime in `src/web/runtime`.
- The static demo at <https://victor-wambua.github.io/maji-pay/>.

## Out of scope

- The owner's M-Pesa gateways (report those in their own repository) and Safaricom's sandbox.
- Findings that need a real scheme's data: there is none here.
- Clickjacking of the static demo (GitHub Pages cannot send `frame-ancestors`; noted in `docs/THREATS.md`).
- Denial of service by filling your own browser's storage.

## What is protected, and how

See `docs/THREATS.md` for the threat model, abuse cases, residual risk and the OWASP ASVS Level 1 checklist with the test that
proves each item.
