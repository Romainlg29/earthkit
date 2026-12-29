"""The reference values of test/moon.test.ts: ERFA's moon98 (GCRS, kilometres), its position in the earth's frame
(c2t06a without polar motion) and the ecliptic-of-date to GCRS rotation, for a few dates (UTC, TT = UTC + 69.184 s).
python3 -I scripts/moon-reference.py (pip install pyerfa numpy)."""
import json
from datetime import datetime

import erfa
import numpy as np

DATES = ['1992-04-11T23:58:50.816Z', '2026-12-29T22:00:00Z', '2041-06-15T03:30:00Z', '1975-03-01T12:00:00Z']
ASTRONOMICAL_UNIT_KILOMETERS = 149597870.7

references = []
for date in DATES:
    julian = datetime.fromisoformat(date.replace('Z', '+00:00')).timestamp() / 86400 + 2440587.5
    terrestrial = julian + 69.184 / 86400
    pv = erfa.moon98(2451545.0, terrestrial - 2451545.0)
    celestial = pv[0] * ASTRONOMICAL_UNIT_KILOMETERS
    to_earth = erfa.c2t06a(2451545.0, terrestrial - 2451545.0, 2451545.0, julian - 2451545.0, 0.0, 0.0)
    gamb, phib, psib, _ = erfa.pfw06(2451545.0, terrestrial - 2451545.0)
    ecliptic = erfa.rz(-gamb, erfa.rx(-phib, erfa.rz(psib, np.eye(3))))
    references.append({'date': date, 'celestial': celestial.tolist(), 'terrestrial': (to_earth @ celestial).tolist(), 'ecliptic': ecliptic.flatten().tolist()})
print(json.dumps(references, indent=2))
