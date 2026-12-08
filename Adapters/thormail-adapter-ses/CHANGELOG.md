# thormail-adapter-ses

## 1.2.0

### Minor Changes

- [#2](https://github.com/thormail/thormail-ecosystem/pull/2) [`c05c15a`](https://github.com/thormail/thormail-ecosystem/commit/c05c15a2a52a89d0374c4dee17826c9f71daac05) Thanks [@jodacame](https://github.com/jodacame)! - Rewritten in TypeScript, MIT licensed, with tests. SES events that arrive through Amazon SNS are now mapped to delivery statuses (delivered, bounced, rejected, complained, opened, clicked). New optional fields `verifySnsSignature` and `snsTopicArn` verify the SNS signature and the topic. The AWS SDK no longer retries by itself, so the 30 seconds of ThorMail are not used up. Throttling pauses the adapter. With signature checks on, `snsTopicArn` is required. A line break in a header or an address is refused, so a caller of the API cannot add headers such as `Bcc`. Attachments are downloaded without following redirects and up to 10 MB each.
