# R-OBS-STATUS: pass at `65efc50f`

Exact-SHA #1172 source contract: active continuation renders a line while a clean all-zero session omits it.

The harness reads the product's own status-line function from its source and runs it on two cases. An active continuation shows
the line, a clean session doesn't. **This is a source check. It doesn't show a running Gateway's status.**

| run | exit | recorded verdict |
| --- | --- | --- |
| `20261227T091622Z-r-obs-status-4c38080e` | 0 | PASS-candidate |

- Product: `65efc50fd0218b5b402ce5aa649b986b7f6e1abe`
- Harness: `a2cdc5a2301ca110c50cb293941fe693b10021f4`
- Receipts: [`proof65efc50f/20261227T091622Z-r-obs-status-4c38080e/`](proof65efc50f/20261227T091622Z-r-obs-status-4c38080e/)
- Review: [`REVIEW.md`](../REVIEW.md)
