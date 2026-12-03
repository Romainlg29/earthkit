---
'@earthkit/water': patch
---

Smoother wakes: the interactive waves damp the waves too short for their grid (`shortWaveKept`), which piled up by the
hulls as squares of foam and facets, and are read through a cubic B-spline instead of bilinearly, so the wakes and their
foam stay round up close.
