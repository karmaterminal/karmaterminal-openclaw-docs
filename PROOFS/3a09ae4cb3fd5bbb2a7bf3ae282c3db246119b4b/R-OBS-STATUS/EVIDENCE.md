# R-OBS-STATUS: pass at `3a09ae4c`

Exact-SHA #1172 source contract: active continuation renders a line while a clean all-zero session omits it.

The harness reads the product's own status-line function from its source and runs it on two cases. An active continuation shows
the line, a clean session doesn't. **This is a source check. It doesn't show a running Gateway's status.**

| run | exit | recorded verdict |
| --- | --- | --- |
| `20261227T182751Z-r-obs-status-b172aba6` | 0 | PASS-candidate |

- Product: `3a09ae4cb3fd5bbb2a7bf3ae282c3db246119b4b`
- Harness: `f108c54c5e896f8f47f6c6d0c64e0573d139455e`
- Receipts: [`proof3a09ae4c/20261227T182751Z-r-obs-status-b172aba6/`](proof3a09ae4c/20261227T182751Z-r-obs-status-b172aba6/)
- Review: [`REVIEW.md`](../REVIEW.md)
