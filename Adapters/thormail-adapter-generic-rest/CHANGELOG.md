# thormail-adapter-generic-rest

## 2.0.0

### Major Changes

- [#2](https://github.com/thormail/thormail-ecosystem/pull/2) [`c05c15a`](https://github.com/thormail/thormail-ecosystem/commit/c05c15a2a52a89d0374c4dee17826c9f71daac05) Thanks [@jodacame](https://github.com/jodacame)! - Rewritten in TypeScript, MIT licensed, with tests. Redirects are no longer followed, so custom headers such as API keys never go to another host: a `3xx` answer is a permanent failure. Only `http` and `https` addresses without credentials are accepted, and the method must be POST, PUT, PATCH or GET. Quotes and line breaks in a payload template are escaped, so the JSON stays valid. A `429` pauses the adapter. Every request has a 20 second timeout.
