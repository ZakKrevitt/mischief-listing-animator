# Neon audit fixes, 2 December 2026

These fixes preserve the committed demo media and existing saved outputs. No paid provider calls were made during verification.

| Finding | Frequency (1–10) | Impact (1–10) | Score | Finding addressed |
| --- | --- | --- | --- | --- |
| 74 | 5 | 8 | 40 | Race condition in POST /api/listings/:id/animate allows concurrent requests to start duplicate paid runs for the same listing. |
| 75 | 5 | 8 | 40 | A failure during the initial fetch when resuming a saved job ID overwrites its ledger status from "submitted" to "failed", orphaning the paid job. |

Verification: 58 offline tests passed; TypeScript typecheck passed. Tests use local fixtures or mocked provider responses. Existing demo artifacts are unchanged.
