# Resend Adapter for ThorMail

Adapter for [ThorMail](https://github.com/thormail/thormail), the free and open-source self-hosted messaging API.

> [!IMPORTANT]
> To use this adapter, you must have a running instance of **ThorMail** installed.
> This adapter is designed to be installed and managed directly from the ThorMail **Admin Panel**.

Allows you to send transactional and marketing emails via **Resend** using their official API.

## Installation

1. Go to your **ThorMail Admin Panel**.
2. Navigate to the **Adapters** section.
3. Click **Add New Adapter**.
4. Search for `thormail-adapter-resend` and click **Install**.

## Configuration

In your ThorMail dashboard, navigate to **Connections** and select **Resend**.

### Required Fields

* **API Key**: Your Resend API Key. You can generate one in your [Resend Dashboard](https://resend.com/api-keys).
* **From Email**: The sender address. **Must be verified** in your Resend account.

### Optional Fields

* **From Name**: The friendly name displayed to recipients (e.g., "My App Support").
* **Webhook Signing Secret**: The `whsec_...` secret of your Resend webhook. When it is set, ThorMail verifies the signature of every event. **Set it**: without it, anyone who knows the webhook URL can send fake events.
* **Adapter Name**: Internal name for this adapter instance.

## Features

* **High Deliverability**: Leverages Resend's premium infrastructure.
* **Idempotency**: Automatic handling of idempotency keys for safe retries.
* **Webhooks**: Built-in verification and processing of Resend webhook events.
* **Rich Content**: Full support for HTML, Attachments, Tags, and Custom Headers.
* **SHA1 Idempotency**: Secures idempotency keys using SHA1 hashing.

## Attachments

You can send attachments by including an `attachments` array in the `data` object.

```json
{
  "attachments": [
    {
      "filename": "invoice.pdf",
      "path": "https://example.com/invoice.pdf"
    },
    {
      "filename": "logo.png",
      "path": "https://example.com/logo.png",
      "cid": "unique-logo-id"
    }
  ]
}
```

### Supported Properties

* **filename**: Name of the file.
* **path**: URL of the file.
  * **Security**: Must be a valid `http://` or `https://` URL. Local paths are **blocked**.
* **content**: File content as a string. The adapter automatically converts this to base64 for the Resend API.
* **cid** (or `content_id`): Content ID for inline images.

> [!NOTE]
> For maximum efficiency, use `path` with a public URL. This allows Resend to fetch the file directly.

## Behavior

* **Timeouts:** every request to Resend gives up after 20 seconds, before the 30 seconds that ThorMail allows.
* **Retries:** a network error, a timeout, a `429` (rate limit or quota) or a `5xx` answer is temporary, so ThorMail tries again or uses another adapter. Any other answer of Resend ends the message.
* **Rate limits:** a `429` pauses the adapter for the `Retry-After` seconds of Resend, or 60 seconds when it does not say. A daily quota pauses it for one hour and a monthly quota for one day.
* **Idempotency:** the idempotency key of the job is hashed (SHA-1) and sent as the `Idempotency-Key` header, so a retry never sends the email twice. If Resend answers that the same key is still in progress, the send counts as done.
* **Attachments:** only web addresses (`http` or `https`) are accepted in `path`. A local path is refused, so a message cannot read a file of the server.
* **Webhooks:** Resend signs its webhooks with [Svix](https://resend.com/docs/dashboard/webhooks/verify-webhooks-requests). With a **Webhook Signing Secret**, the adapter checks the signature over the raw body and refuses events with a wrong or missing signature, or with a timestamp more than 5 minutes away. Without the secret, events are accepted as they are.
* **Events:** `email.delivered` is `DELIVERED`, `email.bounced` is `HARD-REJECT`, `email.complained` is `COMPLAINED`, `email.opened` is `OPENED` and `email.clicked` is `CLICKED`. Other events are ignored.

This adapter is maintained by the ThorMail project and is not endorsed by Resend.

## Development

From the root of the [ecosystem repository](https://github.com/thormail/thormail-ecosystem):

```bash
docker compose run --rm workspace pnpm --filter thormail-adapter-resend test
```

The tests replace `fetch`. They never reach Resend.

## License

[MIT](LICENSE)
