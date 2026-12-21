---
'@earthkit/weather': minor
---

More realistic rain. `LensDroplets` draws uneven drops and beads that show the whole scene upside down and tiny, as real
drops do, and drops that run down the lens (as gravity pulls on the screen), wiping others off and leaving a trail of
beads. `Precipitation` draws drops of many sizes, a few large ones out of focus near the camera before many fine ones, with
soft streaks, a little turbulence and uneven showers; snow gets the same depth. The settings
are the same; the texture the lens reads now has mip levels, and `PRECIPITATION_APPEARANCES.rain` has a larger radius, a longer
streak and a higher opacity, `snow` a larger radius and a higher opacity (its largest flakes: most are smaller now).

Breaking for a subclass of `Precipitation`: the protected `dropCoverage(shell, distanceMeters, ray)` is `dropCoverage(shell, ray)`,
and includes the fade towards straight up and down.
