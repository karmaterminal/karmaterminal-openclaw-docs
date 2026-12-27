# R-OBS-STATUS: pass at `695f9e87`

Exact-SHA #1172 source contract: active continuation renders a line while a clean all-zero session omits it.

The harness reads the product's `src/status/status-session-lines.ts` at this commit and runs its own status-line
function on two cases. An active continuation shows the line, a clean session doesn't. **This is a source check. It
doesn't show a running Gateway's status.**

| run | exit | recorded verdict | |
| --- | --- | --- | --- |
| `20261227T013415Z-r-obs-status-b0819234` | 0 | PASS-candidate | **accepted** |

Two earlier starts on another host never reached the check: one passed variables the offline mode refuses, the other had
no `k6` on its path.

- Product source: `695f9e87608c6fac7f829f2fa86c1850590940b9`
- Harness: `35decc5deab8dd306c1ad836ee5a42e3ba850ee5`
- Receipts: [`proof695f9e87/20261227T013415Z-r-obs-status-b0819234/`](proof695f9e87/20261227T013415Z-r-obs-status-b0819234/)
- Review: Cael, 27 December 2026
