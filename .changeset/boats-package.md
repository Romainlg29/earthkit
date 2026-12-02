---
'@earthkit/boats': minor
---

New package `@earthkit/boats`: boats on an `@earthkit/water` sea. A `Boat` plugin (and `<Boat>` in `@earthkit/boats/react`) floats a hull on the waves, moves it on its own at a speed and rate of turn (or where `setPosition` puts it), and presses the water with the weight it displaces, so its wake comes from the sea's interactive waves: Kelvin arms at low speed, narrower once it planes. It whitens the water astern and, past a Froude number of 0.25, along the bows. The app's model goes in `boat.hull`.
