# ThorMail Generic REST API Adapter

Adapter for [ThorMail](https://github.com/thormail/thormail), the free and open-source self-hosted messaging API.

A highly configurable adapter that allows sending messages to any generic REST API.

> [!IMPORTANT]
> To use this adapter, you must have a running instance of **ThorMail** installed.
> This adapter is designed to be installed and managed directly from the ThorMail **Admin Panel**.

## Installation

1. Go to your **ThorMail Admin Panel**.
2. Navigate to the **Adapters** section.
3. Click **Add New Adapter**.
4. Search for `thormail-adapter-generic-rest` and click **Install**.

## 📖 Overview

This adapter provides a flexible bridge between ThorMail and any external service that accepts HTTP requests (POST, PUT, PATCH, GET). It is ideal for:

- Integrating with bespoke internal APIs.
- Connecting to small providers without dedicated adapters.
- Prototyping new integrations quickly.
- Webhook-based messaging.

## 🛠️ Configuration

When creating a new Connection in ThorMail, select **Generic REST API** and configure the following fields:

| Field | Type | Description |
|-------|------|-------------|
| **Base URL** | `text` | The full HTTP(S) endpoint of the external API. |
| **HTTP Method**| `select` | The method to use (POST, PUT, PATCH, GET). |
| **Custom Headers** | `customHeaders` | Headers required for authentication or metadata (e.g., `Authorization`). |
| **Payload Template** | `json-template` | A JSON template with `{{to}}`, `{{subject}}`, and `{{body}}` placeholders. |
| **Success Status Code(s)** | `text` | Comma-separated list of successful HTTP codes (default: `200,201,202`). |

### Payload Replacements

You can use the following variables in your **Payload Template**:

- `{{to}}`: The recipient's identifier (address, phone, ID).
- `{{subject}}`: The message subject or title.
- `{{body}}`: The main content of the message.
- `{{any_data_key}}`: Any key passed in the `data` object during the send request.

### Example Configuration: Simple Webhook

- **Base URL**: `https://hooks.example.com/services/T0000/B0000/XXXX`
- **Method**: `POST`
- **Payload Template**:

```json
{
  "text": "New Mail to {{to}}: {{subject}}",
  "details": "{{body}}"
}
```

### Example Configuration: authenticated API

- **Base URL**: `https://api.provider.com/v1/messages`
- **Method**: `POST`
- **Custom Headers**:
  - `X-API-Key`: `your-secret-key`
  - `Content-Type`: `application/json`
- **Payload Template**:

```json
{
  "recipient": "{{to}}",
  "title": "{{subject}}",
  "html_body": "{{body}}",
  "metadata": {
    "source": "thormail"
  }
}
```

## 🚀 Features

- **Standard Idempotency**: Automatically sends `Idempotency-Key` or `X-Idempotency-Key` headers if available.
- **Smart Retries**: Correctly identifies 429 and 5xx errors as temporary for ThorMail's retry logic.
- **Custom Success Logic**: Configurable success status codes to match legacy or non-standard APIs.
- **Dynamic Headers**: Merges headers provided in the specific send request with the global configuration.

## Behavior

* **Timeouts:** every request gives up after 20 seconds, before the 30 seconds that ThorMail allows.
* **Retries:** a network error, a timeout, `429` and `5xx` answers are temporary, so ThorMail tries again or uses another adapter. Any other answer that is not in the success codes ends the message. A `429` pauses the adapter for the seconds of the `Retry-After` header (60 seconds when it is missing).
* **Idempotency:** the idempotency key of the job is sent in the `Idempotency-Key`, `X-Idempotency-Key` and `X-Request-Id` headers, unless you set one of them in the custom headers.
* **Safe addresses:** only `http` and `https` addresses are used, and a user or password inside the address is refused (use custom headers). Redirects are not followed, so your headers never go to another address. The Base URL is chosen by the administrator of ThorMail, so keep that access limited: the adapter can reach any host that ThorMail can reach, including local ones.
* **Secrets:** the address and the values of the headers never appear in errors or results.
* **Payload template:** values are escaped, so quotes and line breaks in the body do not break a JSON template. A template that is not JSON is sent as text. Without a template the adapter sends `{ "to", "subject", "content", "data" }`.
* **Validation:** `validateConfig` and the health check send a request with the configured method and no body. Some APIs may refuse an empty request.
* **Webhooks:** a generic endpoint has no known webhook format and no signature, so delivery notices are ignored. Use a dedicated adapter when the service has webhooks.

This adapter is maintained by the ThorMail project and is not endorsed by any API provider.

## Development

From the root of the [ecosystem repository](https://github.com/thormail/thormail-ecosystem):

```bash
docker compose run --rm workspace pnpm --filter thormail-adapter-generic-rest test
```

The tests run against an invented local server. They never reach a real service.

## License

[MIT](LICENSE)
