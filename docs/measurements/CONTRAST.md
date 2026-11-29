# Contrast, computed

Ratios are computed by `npm run contrast` from the colour tokens in `src/web/styles/tokens.css` (WCAG 2.2 relative luminance).
Text needs 4.5:1 and UI parts and the focus ring 3:1. A status is never shown by colour alone: each also has a word and a shape.

Pairs checked: 62. Failures: **0**.

| Theme | Pair | Colours | Ratio | Needed | Result |
|---|---|---|---|---|---|
| Light | body text on page | `#14191c` on `#f2f5f6` | 16.17 | 4.5 | Pass |
| Light | body text on surface | `#14191c` on `#fcfdfd` | 17.38 | 4.5 | Pass |
| Light | body text on raised surface | `#14191c` on `#e8eef0` | 15.11 | 4.5 | Pass |
| Light | muted text on page | `#46535a` on `#f2f5f6` | 7.25 | 4.5 | Pass |
| Light | muted text on surface | `#46535a` on `#fcfdfd` | 7.79 | 4.5 | Pass |
| Light | muted text on raised surface | `#46535a` on `#e8eef0` | 6.77 | 4.5 | Pass |
| Light | text on the demo banner | `#14191c` on `#e0e9ec` | 14.37 | 4.5 | Pass |
| Light | link on page | `#0a5c8f` on `#f2f5f6` | 6.52 | 4.5 | Pass |
| Light | link on surface | `#0a5c8f` on `#fcfdfd` | 7.01 | 4.5 | Pass |
| Light | link on the demo banner | `#0a5c8f` on `#e0e9ec` | 5.79 | 4.5 | Pass |
| Light | primary button text on accent | `#ffffff` on `#0a5c8f` | 7.14 | 4.5 | Pass |
| Light | outline button text on page | `#0a5c8f` on `#f2f5f6` | 6.52 | 4.5 | Pass |
| Light | outline button text on hover | `#0a5c8f` on `#dbeaf4` | 5.81 | 4.5 | Pass |
| Light | current menu item text on accent tint | `#14191c` on `#dbeaf4` | 14.41 | 4.5 | Pass |
| Light | error text on page | `#a1261b` on `#f2f5f6` | 6.82 | 4.5 | Pass |
| Light | error text on surface | `#a1261b` on `#fcfdfd` | 7.34 | 4.5 | Pass |
| Light | text on error alert | `#14191c` on `#f6dedb` | 13.82 | 4.5 | Pass |
| Light | text on warning alert | `#14191c` on `#f5e8cc` | 14.59 | 4.5 | Pass |
| Light | text on success alert | `#14191c` on `#dcefdf` | 14.72 | 4.5 | Pass |
| Light | status "ok" on page | `#1d6a39` on `#f2f5f6` | 6.04 | 4.5 | Pass |
| Light | status "warn" on page | `#7a4f00` on `#f2f5f6` | 6.51 | 4.5 | Pass |
| Light | status "bad" on page | `#a1261b` on `#f2f5f6` | 6.82 | 4.5 | Pass |
| Light | status "ok" in a table row | `#1d6a39` on `#fcfdfd` | 6.49 | 4.5 | Pass |
| Light | update bar text | `#ffffff` on `#0a5c8f` | 7.14 | 4.5 | Pass |
| Light | field border on page (UI part) | `#76868e` on `#f2f5f6` | 3.44 | 3 | Pass |
| Light | field border on surface (UI part) | `#76868e` on `#fcfdfd` | 3.70 | 3 | Pass |
| Light | error border on page (UI part) | `#a1261b` on `#f2f5f6` | 6.82 | 3 | Pass |
| Light | focus ring on page | `#1f5fd0` on `#f2f5f6` | 5.32 | 3 | Pass |
| Light | focus ring on surface | `#1f5fd0` on `#fcfdfd` | 5.71 | 3 | Pass |
| Light | focus ring on the demo banner | `#1f5fd0` on `#e0e9ec` | 4.72 | 3 | Pass |
| Light | progress bar fill on its track | `#0a5c8f` on `#e8eef0` | 6.09 | 3 | Pass |
| Dark | body text on page | `#e6ecee` on `#101518` | 15.40 | 4.5 | Pass |
| Dark | body text on surface | `#e6ecee` on `#171e22` | 14.13 | 4.5 | Pass |
| Dark | body text on raised surface | `#e6ecee` on `#202a2f` | 12.27 | 4.5 | Pass |
| Dark | muted text on page | `#a4b1b7` on `#101518` | 8.36 | 4.5 | Pass |
| Dark | muted text on surface | `#a4b1b7` on `#171e22` | 7.67 | 4.5 | Pass |
| Dark | muted text on raised surface | `#a4b1b7` on `#202a2f` | 6.66 | 4.5 | Pass |
| Dark | text on the demo banner | `#e6ecee` on `#1d272c` | 12.76 | 4.5 | Pass |
| Dark | link on page | `#86c8f2` on `#101518` | 10.12 | 4.5 | Pass |
| Dark | link on surface | `#86c8f2` on `#171e22` | 9.28 | 4.5 | Pass |
| Dark | link on the demo banner | `#86c8f2` on `#1d272c` | 8.38 | 4.5 | Pass |
| Dark | primary button text on accent | `#06202f` on `#6bb8ea` | 7.70 | 4.5 | Pass |
| Dark | outline button text on page | `#6bb8ea` on `#101518` | 8.46 | 4.5 | Pass |
| Dark | outline button text on hover | `#6bb8ea` on `#163247` | 6.11 | 4.5 | Pass |
| Dark | current menu item text on accent tint | `#e6ecee` on `#163247` | 11.13 | 4.5 | Pass |
| Dark | error text on page | `#ff9187` on `#101518` | 8.45 | 4.5 | Pass |
| Dark | error text on surface | `#ff9187` on `#171e22` | 7.75 | 4.5 | Pass |
| Dark | text on error alert | `#e6ecee` on `#402220` | 11.99 | 4.5 | Pass |
| Dark | text on warning alert | `#e6ecee` on `#3a2f16` | 11.01 | 4.5 | Pass |
| Dark | text on success alert | `#e6ecee` on `#1c3324` | 11.37 | 4.5 | Pass |
| Dark | status "ok" on page | `#86d6a1` on `#101518` | 10.63 | 4.5 | Pass |
| Dark | status "warn" on page | `#f0c066` on `#101518` | 10.89 | 4.5 | Pass |
| Dark | status "bad" on page | `#ff9187` on `#101518` | 8.45 | 4.5 | Pass |
| Dark | status "ok" in a table row | `#86d6a1` on `#171e22` | 9.75 | 4.5 | Pass |
| Dark | update bar text | `#06202f` on `#6bb8ea` | 7.70 | 4.5 | Pass |
| Dark | field border on page (UI part) | `#6b7b83` on `#101518` | 4.19 | 3 | Pass |
| Dark | field border on surface (UI part) | `#6b7b83` on `#171e22` | 3.84 | 3 | Pass |
| Dark | error border on page (UI part) | `#ff9187` on `#101518` | 8.45 | 3 | Pass |
| Dark | focus ring on page | `#8ab4ff` on `#101518` | 8.80 | 3 | Pass |
| Dark | focus ring on surface | `#8ab4ff` on `#171e22` | 8.07 | 3 | Pass |
| Dark | focus ring on the demo banner | `#8ab4ff` on `#1d272c` | 7.29 | 3 | Pass |
| Dark | progress bar fill on its track | `#6bb8ea` on `#202a2f` | 6.74 | 3 | Pass |
