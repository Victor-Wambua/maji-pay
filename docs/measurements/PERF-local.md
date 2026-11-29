# Performance (lab)

Measured by `npm run perf` against http://127.0.0.1:4817. Profile: mobile 412x823, CPU throttled 4x, Slow 4G (1.6 Mbit/s down, 150 ms round trip), cache off. Median of 3 runs (CLS is the worst run). These are lab numbers, not field data.
Sizes are gzip -9 of each response body (what a gzip-capable host sends). The "shell JS" column is the entry chunk only.

| Scenario | Total transfer | Shell JS | All JS loaded | SQLite WASM | Requests | LCP | CLS | Worst event (INP proxy) | Ready |
|---|---|---|---|---|---|---|---|---|---|
| Landing page, first load | 93.3 KB | 87.1 KB | 87.1 KB | 0 KB | 4 | 0.90 s | 0 | 0 ms | 0.9 s |  |
| Sign in as the treasurer, first load (loads the database engine) | 502.1 KB | 87.1 KB | 167.1 KB | 328.5 KB | 14 | 0.89 s | 0.019 | 48 ms | 0.9 s | 4.9 s |

Hosts contacted: 127.0.0.1:4817.
Database start marks (ms since navigation, office run): {"maji:start":1433,"maji:engine-ready":3217,"maji:seeded":4253}.
