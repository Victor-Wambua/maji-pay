# Lighthouse (mobile)

Run by `npm run lighthouse` (Lighthouse 13.6.0) against http://127.0.0.1:4817. Mobile form factor, simulated throttling (Slow 4G, 4x CPU). Categories: performance, accessibility, best practices, SEO.

| View | Performance | Accessibility | Best practices | SEO | LCP | CLS | TBT | Total bytes |
|---|---|---|---|---|---|---|---|---|
| Landing page | 100 | 100 | 100 | 100 | 0.8 s | 0 | 0 ms | 98 KiB |
| Guided path | 100 | 100 | 100 | 100 | 0.8 s | 0 | 0 ms | 98 KiB |
| Customer sign-in (loads the database engine) | 84 | 100 | 100 | 100 | 2.3 s | 0 | 560 ms | 512 KiB |
| Staff sign-in (loads the database engine) | 87 | 100 | 100 | 100 | 0.8 s | 0 | 520 ms | 503 KiB |

- Landing page: audits scoring below 0.9: unused-javascript (0.5), network-dependency-tree-insight (0), render-blocking-insight (0)
- Guided path: audits scoring below 0.9: unused-javascript (0.5), network-dependency-tree-insight (0), render-blocking-insight (0)
- Customer sign-in (loads the database engine): audits scoring below 0.9: total-blocking-time (0.53), max-potential-fid (0.01), interactive (0.66), mainthread-work-breakdown (0), bootup-time (0), valid-source-maps (0), unused-javascript (0), network-dependency-tree-insight (0), render-blocking-insight (0)
- Staff sign-in (loads the database engine): audits scoring below 0.9: total-blocking-time (0.56), max-potential-fid (0.01), interactive (0.65), mainthread-work-breakdown (0), bootup-time (0), valid-source-maps (0), unused-javascript (0.5), network-dependency-tree-insight (0), render-blocking-insight (0)
