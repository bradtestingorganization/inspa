## inspa eval compare: runA → runB

Noise bands: landed and typecheck exact, check pass by rank, on-system ±0.05, critics ±0.05, cost ±15%, time ±15%.

| Task | Verdict | Landed | Typecheck | Check pass | On-system | Critics | Cost | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `t01-same` | same | landed → landed | pass → pass | clean → clean | 0.90 → 0.92 (+0.02) | 0.80 → 0.82 (+0.02) | $0.020 → $0.021 (+5%) | 9.0s → 9.8s (+9%) |
| `t02-better` | **better** | not landed → landed ▲ | - → pass | - → clean | - → 1.00 | - → 0.90 | - → $0.018 | 12.0s → 8.0s (-33%) ▲ |
| `t03-landed-regression` | **worse** | landed → not landed ▼ | pass → - | clean → - | 1.00 → - | 0.85 → - | $0.030 → $0.031 (+3%) | 10.0s → 10.5s (+5%) |
| `t04-on-system-worse` | **worse** | landed → landed | pass → pass | clean → retried ▼ | 0.95 → 0.70 (-0.25) ▼ | 0.90 → 0.88 (-0.02) | $0.020 → $0.020 (0%) | 10.0s → 14.0s (+40%) ▼ |
| `t09-typecheck-regression` | **worse** | landed → landed | pass → fail ▼ | clean → marked ▼ | 1.00 → 1.00 (0.00) | 0.90 → 0.90 (0.00) | $0.020 → $0.020 (0%) | 5.0s → 5.0s (0%) |

Only in A (1): `t05-only-a`.
Only in B (1): `t06-only-b`.
Unreadable: `t07-malformed`: B runB/t07-malformed/result.json (not valid JSON).
Unreadable: `t08-missing`: B runB/t08-missing/result.json (no result.json).

1 better · 1 same · 3 worse (t03-landed-regression landed → not landed; t09-typecheck-regression typecheck pass → fail) · 1 only in A · 1 only in B · 2 unreadable
