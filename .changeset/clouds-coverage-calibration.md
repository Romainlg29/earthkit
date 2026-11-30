---
'@earthkit/clouds': patch
---

`coverage` covers that share of the sky with the procedural weather: the weather spreads the local coverage either way
and clamps it, which drew clear skies cloudier (0.1 covered about a fifth, 0.35 about two fifths) and overcast ones
clearer. Its mean is now solved for (`weatherCoverageMean`) so that the drawn cover averages `coverage`.
