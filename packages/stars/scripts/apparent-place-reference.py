"""The reference places of test/stars.test.ts: ERFA's atci13 (ICRS to CIRS: proper motion, light deflection, aberration,
precession-nutation) for stars of a Bright Star Catalogue file (earthkit-stars-catalogue catalog.gz stars.bin.gz) without parallax, then the
Earth rotation angle: python3 -I scripts/apparent-place-reference.py stars.bin.gz (pip install pyerfa numpy)."""
import gzip
import json
import struct
import sys
from datetime import datetime

import erfa
import numpy as np

CASES = [(2491, '2026-12-29T22:00:00Z'), (424, '2026-12-29T22:00:00Z'), (5340, '2041-06-15T03:30:00Z'), (7001, '1995-02-01T00:00:00Z')]
MILLIARCSECONDS_TO_RADIANS = np.pi / (180 * 3600 * 1000)

data = gzip.open(sys.argv[1] if len(sys.argv) > 1 else 'stars.bin.gz').read()
count = struct.unpack_from('<I', data, 8)[0]
directions = np.frombuffer(data, '<f4', 3 * count, 16).reshape(count, 3)
motions = np.frombuffer(data, '<f4', 2 * count, 16 + 12 * count).reshape(count, 2)
numbers = np.frombuffer(data, '<u4', count, 16 + 20 * count)
references = []
for number, date in CASES:
    index = int(np.where(numbers == number)[0][0])
    x, y, z = map(float, directions[index])
    right_ascension, declination = np.arctan2(y, x), np.arctan2(z, np.hypot(x, y))
    motion_ascension = motions[index, 0] * MILLIARCSECONDS_TO_RADIANS / np.cos(declination)
    motion_declination = motions[index, 1] * MILLIARCSECONDS_TO_RADIANS
    julian = datetime.fromisoformat(date.replace('Z', '+00:00')).timestamp() / 86400 + 2440587.5
    terrestrial = julian + 69.184 / 86400
    ascension, declination, _ = erfa.atci13(right_ascension, declination, motion_ascension, motion_declination, 0.0, 0.0, 2451545.0, terrestrial - 2451545.0)
    rotation = erfa.rz(erfa.era00(2451545.0, julian - 2451545.0), np.eye(3))
    references.append({'number': number, 'date': date, 'direction': (rotation @ erfa.s2c(ascension, declination)).tolist()})
print(json.dumps(references, indent=2))
