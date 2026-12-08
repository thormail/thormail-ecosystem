---
'thormail-adapter-generic-rest': major
---

Rewritten in TypeScript, MIT licensed, with tests. Redirects are no longer followed, so custom headers such as API keys never go to another host: a `3xx` answer is a permanent failure. Only `http` and `https` addresses without credentials are accepted, and the method must be POST, PUT, PATCH or GET. Quotes and line breaks in a payload template are escaped, so the JSON stays valid. A `429` pauses the adapter. Every request has a 20 second timeout.
