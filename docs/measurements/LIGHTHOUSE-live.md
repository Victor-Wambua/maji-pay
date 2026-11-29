# Lighthouse (mobile)

Run by `npm run lighthouse` (Lighthouse 13.6.0) against https://victor-wambua.github.io/maji-pay. Mobile form factor, simulated throttling (Slow 4G, 4x CPU). Categories: performance, accessibility, best practices, SEO.

| View | Performance | Accessibility | Best practices | SEO | LCP | CLS | TBT | Total bytes |
|---|---|---|---|---|---|---|---|---|
| Landing page | 100 | 100 | 100 | 100 | 1.4 s | 0 | 0 ms | 99 KiB |
| Guided path | 100 | 100 | 100 | 100 | 1.2 s | 0 | 30 ms | 99 KiB |
| Customer sign-in (loads the database engine) | 85 | 100 | 100 | 100 | 1.6 s | 0 | 590 ms | 514 KiB |
| Staff sign-in (loads the database engine) | 87 | 100 | 100 | 100 | 1.2 s | 0 | 530 ms | 506 KiB |

- Landing page: audits scoring below 0.9: unused-javascript (0), cache-insight (0), network-dependency-tree-insight (0), render-blocking-insight (0.5)
- Guided path: audits scoring below 0.9: unused-javascript (0), cache-insight (0), network-dependency-tree-insight (0), render-blocking-insight (0.5)
- Customer sign-in (loads the database engine): audits scoring below 0.9: total-blocking-time (0.51), max-potential-fid (0.01), interactive (0.66), mainthread-work-breakdown (0), bootup-time (0), valid-source-maps (0), unused-javascript (0), cache-insight (0), network-dependency-tree-insight (0), render-blocking-insight (0.5)
- Staff sign-in (loads the database engine): audits scoring below 0.9: total-blocking-time (0.56), max-potential-fid (0.01), interactive (0.69), mainthread-work-breakdown (0), bootup-time (0), valid-source-maps (0), unused-javascript (0), cache-insight (0), network-dependency-tree-insight (0), render-blocking-insight (0.5)
