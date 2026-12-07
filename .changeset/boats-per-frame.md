---
'@earthkit/water': patch
'@earthkit/boats': patch
---

Boats and wave probes no longer allocate or re-upload unchanged data every frame: a still hull skips resampling its corners, probes update in place, the wake's pressure buffer sends only the pressures in use, and an idle boat's spray uploads nothing.
