---
'@earthkit/globe': patch
---

The atmosphere keeps its scattering texture in half floats on every device (8 MB instead of 16 MB on a desktop, 24 MB less at the peak of its generation), as phones and the baked file already did.
