# Operations: what exists outside the repository

Maji Pay is a static demo (Pattern A: the server code runs in the visitor's browser). Nothing is deployed outside GitHub, no
cloud resource was created, no secret was set, and no other project's repository, database or deployment was touched.

## What was created or changed outside the repository's files

| What                                                           | Where                                 | When                                           | How to undo                                                                                              |
| -------------------------------------------------------------- | ------------------------------------- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| The repository `Victor-Wambua/maji-pay`                        | GitHub                                | before this build (created by the lead, empty) | Not touched by this build beyond pushing to it                                                           |
| Repository description, homepage (the live demo) and 10 topics | GitHub repository settings            | 2026-11-29                                     | `gh repo edit Victor-Wambua/maji-pay --description "" --homepage ""` and `--remove-topic` for each topic |
| GitHub Pages, build type "workflow"                            | GitHub repository settings            | 2026-11-29                                     | `gh api -X DELETE repos/Victor-Wambua/maji-pay/pages` (or Settings, Pages, Unpublish)                    |
| Release `v0.1.0` and the tag                                   | GitHub                                | 2026-11-29                                     | `gh release delete v0.1.0 --cleanup-tag`                                                                 |
| Dependabot configuration                                       | GitHub reads `.github/dependabot.yml` | 2026-11-29                                     | Delete the file                                                                                          |

Steps the builder could not do and the owner or lead must:

- **Upload the social preview image.** `docs/social-preview.png` (1280 x 640) goes in Settings, General, Social preview. GitHub
  has no API for it.
- **Add the demo link to the portfolio Projects page** (the lead does this after acceptance).

## Secrets, keys and credentials

- None are needed and none are in the repository. The only key in the page is the gateway's **publishable demo key**
  (`pk_sandbox_duka_demo_4f9c2a7e`), which the gateway documents as public by design, capped at KES 1,000 a payment on the mock and
  KES 100 on the sandbox, and rate limited by the gateway.
- Staff PINs shown on the sign-in page are for the sample people in a synthetic database that lives in the visitor's browser.
- CI never calls a live gateway (`tests/guard.ts` replaces `fetch`; the browser tests fake both gateway hosts and abort every
  other off-site request). **No payment was sent to the real Safaricom sandbox gateway** during this build.

## The gateways

The page calls two hosts and only when a visitor pays through them: `https://mpesa-gateway.victorwambua004.workers.dev` (mock,
the default) and `https://gateway-sbx.victorwambua004.workers.dev` (real-prompt sandbox, opt-in behind an acknowledgement that is
never remembered, flat KES 1, no phone prefill). The owner's own sandbox tests with a real phone are theirs to run.

## If this were deployed for real

This is not production software. Running it for a scheme would need, at least: a Worker (or Node) with a database that is not a
visitor's browser; a server-side gateway key held as a host secret (the build never needed one and was not given one, so none was
requested); the scheme's Daraja go-live (own till or paybill); the scheme's data-protection registration and privacy notice
(Data Protection Act 2019); a tariff approved by the scheme's regulator; backups; a sync design for the reader's phone
(ADR-12 and ADR "what I would change"). The server code already runs behind a `Db` interface with a `node:sqlite` driver, so a
D1 driver would be one small file.

## Recovery

- A broken demo for a visitor: **Reset demo** in the banner deletes the browser's IndexedDB copy and loads the seed again.
- A bad deploy: revert the commit on `main`; the Pages workflow redeploys on push. The service worker shows "A new version is
  ready. Reload to use it." to returning visitors.
