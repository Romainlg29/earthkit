---
'@earthkit/scatter': minor
---

Wind sway: `windSwayDegrees` (0, off), `windDirectionDegrees` (90) and `windSwayFrequencyHertz` (0.4) lean the objects downwind and sway them in gusts rolling across them, in the vertex shader behind a uniform branch (no cost at 0, nothing placed again). Objects come to rest before impostors take over. While on and swaying objects are drawn, the scatter asks for every frame.
