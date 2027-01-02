# Continuation proof corpus: `08c37a15621790d8bd20ebdaa42d16a65b4059c3`

The final pure candidate for [openclaw/openclaw#129388](https://github.com/openclaw/openclaw/pull/129388), on `codeagent/absorb-8083-j11-cand`. It moves the presentation from `f4675cff00` (a verified ancestor) to a head that absorbs upstream main through U11 `4fc73d6995`, so the PR is mergeable against current upstream.

**Status: superseded as the candidate (2026-10-29 22:33Z).** 🌊 ruled that two scope items change the source tree (Gate 2 § E, superseding ruling), so the presentation candidate becomes F′ with a new SHA. This corpus stays a historical diagnostic: 30 pass / 3 partial / 1 honest-limit / 4 missing at F (corrected 2026-12-23). **NOT acceptance-complete.** All 38 required rows are `missing` until reviewed receipts are folded. Do not read structural completeness as proof.

**Correction, 2026-12-23:** R-CD-SILENT is now **missing**, not pass. Its pass rested on a token the parent already had. See [`R-CD-SILENT/EVIDENCE.md`](R-CD-SILENT/EVIDENCE.md) § Correction.

🌊 retargeted the FF here from P' `8ba08c76d8` (Discord `1565364154875912254`). P''s own live matrix found a continuation regression (R-CW-TOKEN), and P' conflicts with upstream main in 66 files. The P' and `293c977f62` corpora are historical diagnostics only; nothing carries.

- **Live rows (27):** fired once each on an isolated proof gateway at exact runtime `08c37a1562` on emeric.
- **Static rows (8):** the static validator at this exact SHA; the 6 that validate `1cc8f4e3` evidence are dispositioned under 🌊's ruling A if he confirms it here.
- **Fixture rows (2):** `R-CW-5`, `R-CW-6`, fired canonically from docs main at this exact SHA.
- **Construct-only (1):** `R-CD-RETURN-COVENANT-AUTHORITY`.
- **R-CD-TOKEN** is expected PARTIAL by method (docs#612, 🌊's row-level ruling; the delivery→run join gap is openclaw#1504).

See `RESOLVED-SHA.md`, `METHOD.md`, and `gates/`.
