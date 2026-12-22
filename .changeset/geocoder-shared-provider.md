---
'@earthkit/geocoder': patch
---

Errors no longer include the request's query, which may hold an API key, and a search after the `bounds` changed asks the service again instead of answering from the cache.
