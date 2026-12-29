"""The reference values of test/astrometry.test.ts, from ERFA (pip install pyerfa numpy). Run: python3 -I scripts/astrometry-reference.py"""
import json
from datetime import datetime

import erfa

DATES = ['2000-01-01T12:00:00Z', '2026-12-29T15:30:00Z', '1985-03-10T03:00:00Z', '2049-07-04T21:15:30Z']
LIGHT_DAYS_PER_ASTRONOMICAL_UNIT = 149597870.7 / 86400 / 299792.458

references = []
for date in DATES:
    julian = datetime.fromisoformat(date.replace('Z', '+00:00')).timestamp() / 86400 + 2440587.5
    terrestrial = julian + 69.184 / 86400
    matrix = erfa.c2t06a(2451545.0, terrestrial - 2451545.0, 2451545.0, julian - 2451545.0, 0.0, 0.0)
    _, barycentric = erfa.epv00(2451545.0, terrestrial - 2451545.0)
    references.append({
        'date': date,
        'matrix': matrix.flatten().tolist(),
        'velocity': (barycentric['v'] * LIGHT_DAYS_PER_ASTRONOMICAL_UNIT).tolist(),
        'earthRotationAngle': float(erfa.era00(2451545.0, julian - 2451545.0)),
    })
print(json.dumps(references, indent=2))
