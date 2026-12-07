---
'@earthkit/draw': patch
---

Fixed the double-click zoom staying switched off after the selected features were deleted, removed with `removeFeatures` or `clear`, or undone away. It now comes back as soon as nothing is selected.
