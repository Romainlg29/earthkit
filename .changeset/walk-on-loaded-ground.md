---
"@earthkit/controls": patch
---

`FirstPersonController` waits for the ground to load before a drop of more than 20 m: it followed the coarse tiles that come first, and could stay under the ground.
