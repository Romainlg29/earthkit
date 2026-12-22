---
'@earthkit/controls': minor
---

Gamepads: `FirstPersonController`, `FlyController` and `OrbitTargetController` follow the first connected gamepad with the standard layout. The left stick moves, the right one looks or turns, the right bumper goes faster, and the triggers climb and descend, or move closer and farther in an orbit. `controller.gamepad.enabled = false` turns it off. `GamepadInput` and `GAMEPAD_BUTTONS` are exported for your own controllers.
