---
'@earthkit/globe': minor
---

New `AtmosphereParameters.fromAerosol(type, visibilityMeters?, overrides?)`: haze from a measured aerosol type (`continentalClean`, `continentalAverage`, `urban`, `maritimeClean`, `desert`, after the OPAC climatology), each with its own absorption, phase asymmetry, colour (Ångström exponent), scale height and typical visibility. Urban haze greys and darkens the horizon, maritime haze is bright and nearly white, desert dust yellowish. New: `AEROSOL_TYPES`, `AerosolType`, `AerosolProperties`, and `getCornetteShanksAsymmetry` and `getCornetteShanksMeanCosine` to convert a measured asymmetry to `miePhaseAsymmetry`.
