> ## Documentation Index
> Fetch the complete documentation index at: https://docs.gravia.trade/llms.txt
> Use this file to discover all available pages before exploring further.

# WebSocket stream of live trades, activities and conversions

> A WebSocket channel, not a request/response endpoint. Connect, and the
server pushes rows as they are decoded — confirmed on-chain trades,
activities and conversions, plus unconfirmed mempool trades if you ask
for them.

```
wss://data.gravia.trade/api/v1/streams/transactions?streams=trades,activities,conversions&mempool=false
```

The `101` below is the handshake and carries no HTTP body. Everything
the server says afterwards is a WebSocket text frame holding one JSON
object. Your WebSocket client performs the upgrade, so `Upgrade`,
`Connection` and the `Sec-WebSocket-*` headers are never yours to set,
and the query parameters are read once, at connect time.

Browsers cannot set request headers on a handshake, so authenticate
there with `?api_key=<your-api-key>` and with the `Authorization`
header everywhere else.

```js
const socket = new WebSocket(
  "wss://data.gravia.trade/api/v1/streams/transactions" +
    "?streams=trades&api_key=" + apiKey,
);

socket.addEventListener("message", (frame) => {
  const message = JSON.parse(frame.data);
  switch (message.type) {
    case "trade":
      // status is "confirmed", or "pending" for a mempool trade
      break;
    case "retraction":
      // drop whatever you hold for message.tx_hash on message.stream
      break;
  }
});

// Filters are managed in band, once the socket is open.
socket.send(JSON.stringify({action: "filter.add", wallets: [wallet]}));
```

**Concurrent connections are limited per API key.** The service default is
one, but a key may be assigned a different allowance. Exceeding it
returns `429` with the `stream_limit_reached` code, which is distinct
from ordinary rate limiting: close an existing stream rather than
backing off.

**Fixed at connect.** `streams` and `mempool` cannot be changed in
band. `wallet` and `market` only seed the filters, which are then
managed with the client messages below, so a caller holding
thousands of selectors is not limited by URL length.

**Filters.** Both sets are optional; omitting them streams
everything. They are ANDed, and selectors within each are ORed.
`wallet` matches the row subject (`user_address`) only — the
counterparty of a fill appears as the subject of its own row, so
matching `taker_address` as well would deliver the same fill
several times. A filter change is not retroactive.

**Liveness.** The server sends a protocol ping every 20 seconds,
and a `heartbeat` frame on any tick where it wrote nothing else, so
a quiet stream stays visibly alive to application code that cannot
observe protocol pings. A connection that sends nothing at all for
60 seconds is closed; the automatic pong your client already sends
is enough to hold it open.

**Delivery is at-most-once with no replay.** `sequence` is a
server-global ordinal, so a filtered client sees gaps by design; it
is not a gap detector, and it is absent from a control frame sent
before the server has decoded anything. `source.dropped_total` in
each heartbeat counts rows the server discarded because it was
behind, which is the only loss a client cannot otherwise detect.
Read the REST endpoints when completeness matters.

Retractions ignore the wallet and market filters, because a reorg
retraction carries no rows and therefore no wallet or market;
stream selection still applies. Ignore one for a `tx_hash` you hold
no state for. Pending trades are never retracted, and a pending
trade may never land — time out your own pending state. With
`mempool=true` a landed trade is delivered twice, once pending and
once confirmed; deduplicate on `(tx_hash, order_hash)`.

**Close codes.** `1008` with `client is too slow` means the server
gave up writing to you and dropped the connection rather than
waiting; reconnect with tighter filters or a faster reader. `1001`
with `server is shutting down` is a deploy — reconnect. Anything
that fails before the upgrade is ordinary HTTP, listed under
Responses below.

### Client messages

One JSON object per text frame, discriminated by `action`. Unknown
keys are rejected, and every frame — `ping` included — is counted
against a budget of 20 commands per second with a burst of 40.

```json
{"action": "filter.add", "wallets": ["0x674887d1ac838099a48b629dff53f25b7b87ee08"]}
{"action": "filter.remove", "markets": ["67568438763601610729831023256910933987242052537121118642143709840881218761985"]}
{"action": "filter.set", "markets": ["0xb4386b7dacda0f3148be799de8d992e1f3cb3646ecb42b6c09485ed7d6feffc7"]}
{"action": "filter.clear", "target": "wallets"}
{"action": "filter.list", "include_values": true}
{"action": "ping"}
```

`wallets` entries are `0x`-prefixed 20-byte addresses; usernames are
rejected. `markets` entries are classified by shape: `0x` followed
by 64 hex is a condition id, a decimal string is a CLOB token id.
Market slugs and `category:` selectors are not accepted here.
`target` is `wallets`, `markets` or `all`, and defaults to `all`. A
batch applies atomically: one malformed entry rejects the whole
message and leaves the filter set untouched. At most 5,000 entries
per message; `welcome` reports the standing caps in `limits`.

### Server messages

Every frame carries a `type`, and `type` is the only field to
dispatch on.

| `type` | Sent when | Structure |
| --- | --- | --- |
| `welcome` | Once, immediately after the handshake. | `TransactionStreamWelcome` |
| `trade` | A trade was decoded. `status` is `confirmed`, or `pending` for a mempool trade. | `TransactionStreamTrade` |
| `activity` | A split, merge or redemption was decoded. | `TransactionStreamActivity` |
| `conversion` | A NegRisk conversion was decoded. | `TransactionStreamConversion` |
| `retraction` | A transaction was reorged out. | `TransactionStreamRetraction` |
| `heartbeat` | A ping tick passed with nothing else to write. | `TransactionStreamHeartbeat` |
| `filter.updated` | A filter command was applied. | `TransactionStreamFilterUpdated` |
| `filter.rejected` | A filter command was refused and nothing changed. | `TransactionStreamFilterRejected` |
| `filter.snapshot` | Reply to `filter.list`. | `TransactionStreamFilterSnapshot` |
| `error` | A frame could not be handled. The socket stays open. | `TransactionStreamError` |
| `pong` | Reply to `{"action": "ping"}`. | `TransactionStreamPong` |

A `trade`, `activity` or `conversion` frame is the decoded upstream
row forwarded whole, with `type` and `sequence` added in front, so
treat unrecognized fields as forward-compatible additions rather
than errors. `v` is the upstream row schema version, currently `2`.
Money, size and price fields cross as decimal **strings**, and so do
token ids: they are 256-bit, and a JSON number would silently lose
precision. `partial` marks a row where the fields named in
`missing` read as unknown rather than zero.

`welcome` — once, immediately after the handshake:

```json
{
  "type": "welcome",
  "server_time": "2026-08-17T12:00:00.123456789Z",
  "sequence": 918473,
  "streams": ["trades", "activities", "conversions"],
  "mempool": false,
  "filters": {"wallets": 1, "condition_ids": 0, "token_ids": 0},
  "limits": {"max_wallets": 25000, "max_markets": 25000, "max_filter_batch": 5000},
  "source": {
    "connected": true,
    "last_message_at": "2026-08-17T12:00:00.031000000Z",
    "dropped_total": 0
  }
}
```

`trade` — a confirmed fill:

```json
{
  "type": "trade",
  "sequence": 918501,
  "v": 2,
  "stream": "trades",
  "status": "confirmed",
  "block_number": 91937590,
  "block_hash": "0x7c1b9f3a2d8e4c5b6a0f9e8d7c6b5a4938271605f4e3d2c1b0a9f8e7d6c5b4a3",
  "block_timestamp": 1786924800,
  "tx_hash": "0x3f8c1d9b7a5e4c2b0d9f8e7a6c5b4d3e2f1a09b8c7d6e5f4a3b2c1d0e9f8a7b6",
  "tx_row_index": 1,
  "tx_row_count": 3,
  "partial": false,
  "missing": [],
  "published_at": 1786924801.312,
  "log_index": 42,
  "order_hash": "0x5e4d3c2b1a09f8e7d6c5b4a3928170615f4e3d2c1b0a9f8e7d6c5b4a39281706",
  "order_hash_alt": null,
  "user_address": "0x674887d1ac838099a48b629dff53f25b7b87ee08",
  "taker_address": "0x9c1a5f3b2d8e4c6b7a0f9e8d7c6b5a4938271605",
  "side": "BUY",
  "token_id": "67568438763601610729831023256910933987242052537121118642143709840881218761985",
  "canonical_token_id": "67568438763601610729831023256910933987242052537121118642143709840881218761985",
  "condition_id": "0xb4386b7dacda0f3148be799de8d992e1f3cb3646ecb42b6c09485ed7d6feffc7",
  "shares": "20000",
  "usdc_amount": "9800.5",
  "share_price": "0.49",
  "fee_amount": "0",
  "fee_refund_amount": "0",
  "trade_timestamp": 1786924800,
  "contract_version": 2,
  "is_taker_order": true,
  "builder": "0x0000000000000000000000000000000000000000000000000000000000000000",
  "metadata": "0x0000000000000000000000000000000000000000000000000000000000000000"
}
```

A pending mempool trade is the same frame with `status: "pending"`.
It has no block yet, so `block_number` and `log_index` are `0`,
`block_hash` and `block_timestamp` are `null`, and
`canonical_token_id` is `null`; `order_hash_alt` may carry the
NegRisk candidate order hash, so match a pending trade against its
confirmation on either hash.

`activity` — a split, merge or redemption:

```json
{
  "type": "activity",
  "sequence": 918502,
  "v": 2,
  "stream": "activities",
  "status": "confirmed",
  "block_number": 91937590,
  "block_hash": "0x7c1b9f3a2d8e4c5b6a0f9e8d7c6b5a4938271605f4e3d2c1b0a9f8e7d6c5b4a3",
  "block_timestamp": 1786924800,
  "tx_hash": "0x3f8c1d9b7a5e4c2b0d9f8e7a6c5b4d3e2f1a09b8c7d6e5f4a3b2c1d0e9f8a7b6",
  "tx_row_index": 2,
  "tx_row_count": 3,
  "partial": false,
  "missing": [],
  "published_at": 1786924801.312,
  "event_type": "RedeemPosition",
  "log_index": 7,
  "user_address": "0x674887d1ac838099a48b629dff53f25b7b87ee08",
  "token_id": "67568438763601610729831023256910933987242052537121118642143709840881218761985",
  "canonical_token_id": "34460519301295595556376203968565021162434252843477398085423120621766516073216",
  "condition_id": "0xb4386b7dacda0f3148be799de8d992e1f3cb3646ecb42b6c09485ed7d6feffc7",
  "price": "1",
  "amount": "20000",
  "collateral_token": "0x2791bca1f2de4661ed88a30c99a7a9449aa84174",
  "parent_collection_id": "0x0000000000000000000000000000000000000000000000000000000000000000",
  "activity_timestamp": 1786924800,
  "is_neg_ctf": false,
  "contract_version": 2,
  "auto_redeem": false
}
```

`conversion` — a NegRisk conversion leg:

```json
{
  "type": "conversion",
  "sequence": 918503,
  "v": 2,
  "stream": "conversions",
  "status": "confirmed",
  "block_number": 91937590,
  "block_hash": "0x7c1b9f3a2d8e4c5b6a0f9e8d7c6b5a4938271605f4e3d2c1b0a9f8e7d6c5b4a3",
  "block_timestamp": 1786924800,
  "tx_hash": "0x3f8c1d9b7a5e4c2b0d9f8e7a6c5b4d3e2f1a09b8c7d6e5f4a3b2c1d0e9f8a7b6",
  "tx_row_index": 3,
  "tx_row_count": 3,
  "partial": false,
  "missing": [],
  "published_at": 1786924801.312,
  "log_index": 3,
  "user_address": "0x674887d1ac838099a48b629dff53f25b7b87ee08",
  "token_id": "67568438763601610729831023256910933987242052537121118642143709840881218761985",
  "canonical_token_id": "34460519301295595556376203968565021162434252843477398085423120621766516073216",
  "condition_id": "0xb4386b7dacda0f3148be799de8d992e1f3cb3646ecb42b6c09485ed7d6feffc7",
  "negrisk_market_id": "0x0b8f7e6d5c4b3a29180706f5e4d3c2b1a0f9e8d7c6b5a4938271605f4e3d2c1b",
  "amount": "250",
  "conversion_timestamp": 1786924800,
  "contract_version": 2
}
```

`retraction` — the transaction was reorged out. It carries no row
fields at all, so undo state by `tx_hash` and `stream`:

```json
{
  "type": "retraction",
  "sequence": 918504,
  "v": 2,
  "stream": "trades",
  "status": "retracted",
  "tx_hash": "0x3f8c1d9b7a5e4c2b0d9f8e7a6c5b4d3e2f1a09b8c7d6e5f4a3b2c1d0e9f8a7b6",
  "block_number": 91937590,
  "block_hash": "0x7c1b9f3a2d8e4c5b6a0f9e8d7c6b5a4938271605f4e3d2c1b0a9f8e7d6c5b4a3",
  "published_at": 1786924802.881
}
```

`heartbeat` — nothing else was written on this tick:

```json
{
  "type": "heartbeat",
  "server_time": "2026-08-17T12:00:20.001002003Z",
  "sequence": 918504,
  "source": {
    "connected": true,
    "last_message_at": "2026-08-17T12:00:19.900000000Z",
    "dropped_total": 12
  }
}
```

`filter.updated` — the command was applied. `added` and `removed`
are net count deltas, not the values applied, so a `filter.set` that
swaps one wallet for another reports zero of each:

```json
{
  "type": "filter.updated",
  "filters": {"wallets": 2, "condition_ids": 0, "token_ids": 1},
  "added": {"wallets": 1, "condition_ids": 0, "token_ids": 1},
  "removed": {"wallets": 0, "condition_ids": 0, "token_ids": 0}
}
```

`filter.rejected` — nothing was applied. A validation failure names
every entry it refused; a cap failure carries only `code` and
`message`:

```json
{
  "type": "filter.rejected",
  "code": "invalid_filter",
  "message": "no changes were applied",
  "rejected": [
    {"value": "polymarket-btc-up-or-down", "reason": "market slugs are not supported; use a condition id or CLOB token id"},
    {"value": "@trader", "reason": "usernames are not supported; use a 0x-prefixed 20-byte address"}
  ]
}
```

```json
{
  "type": "filter.rejected",
  "code": "filter_limit_reached",
  "message": "txstream: filter limit reached: at most 25000 wallets"
}
```

`filter.snapshot` — the reply to `filter.list`. `values` is present
only when the request set `include_values: true`, each list is
capped at 1,000 entries, and `truncated` says whether any list was
cut short:

```json
{
  "type": "filter.snapshot",
  "sequence": 918505,
  "filters": {"wallets": 1, "condition_ids": 1, "token_ids": 0},
  "values": {
    "wallets": ["0x674887d1ac838099a48b629dff53f25b7b87ee08"],
    "condition_ids": ["0xb4386b7dacda0f3148be799de8d992e1f3cb3646ecb42b6c09485ed7d6feffc7"],
    "token_ids": [],
    "truncated": false
  }
}
```

`error` — the frame could not be handled. Non-fatal: the socket
stays open and the filters are untouched:

```json
{
  "type": "error",
  "code": "unsupported_message",
  "message": "action must be filter.add, filter.remove, filter.set, filter.clear, filter.list or ping"
}
```

`pong` — the reply to `{"action": "ping"}`, and nothing more:

```json
{"type": "pong"}
```




## OpenAPI

````yaml https://data.gravia.trade/ get /api/v1/streams/transactions
openapi: 3.0.3
info:
  title: Gravia Data API
  version: 0.3.0
  contact:
    name: Gravia Data API docs
    url: https://docs.gravia.trade
  description: >
    HTTP and WebSocket API for Polymarket analytics: crypto up/down

    markets and their reference prices, the market category catalog, curated

    per-user activity feeds, trade markouts and counterparty breakdowns,

    positions and portfolio performance, profiles, taker tiers, and a live

    transaction stream.


    ## Base URL


    Send every request to `https://data.gravia.trade`. Application endpoints are

    versioned in the URL under `/api/v1`, and versioned responses carry an

    `X-API-Version: v1` header. `/health` sits outside the versioned surface and

    needs no credentials.


    Webhook management uses `/v1/webhooks` with the same `Authorization`

    header as other endpoints. Supported events are `trader_new_trade` and

    `close_to_bond`. See Webhooks for subscription management and callbacks.


    ## Authentication


    Pass your API key verbatim in the `Authorization` header. There is no

    `Bearer` prefix and no other scheme:


    ```http

    GET /api/v1/users/profile?user=0xabc… HTTP/1.1

    Host: data.gravia.trade

    Authorization: <your-api-key>

    ```


    WebSocket endpoints also accept `?api_key=<your-api-key>`, because browsers

    cannot set request headers on a WebSocket handshake. The value is redacted

    from access logs and usage records, but prefer the header wherever you can

    set one. A missing or unrecognized key returns `401` with the

    `unauthorized` code.


    ## Rate limits


    Limits are enforced per API key over sliding windows, with a global default

    and optional per-endpoint policies. Every successful response reports the

    currently most restrictive policy:


    | Header | Meaning |

    | --- | --- |

    | `RateLimit-Limit` | Requests allowed in that policy's window |

    | `RateLimit-Remaining` | Requests still available |

    | `RateLimit-Reset` | Whole seconds until capacity returns |


    Exceeding a policy returns `429` with the `rate_limit_exceeded` code and a

    `Retry-After` header in whole seconds. Back off for that long rather than

    retrying immediately.


    WebSocket streams also enforce a concurrent connection allowance
    independently

    per API key and stream. Exceeding the allowance returns `429` with the

    distinct `stream_limit_reached` code. That is a concurrency limit, not a

    rate limit — close an existing stream instead of backing off.


    ## Errors


    Every non-2xx response uses the same envelope:


    ```json

    {
      "error": {
        "code": "invalid_request",
        "message": "user is required",
        "request_id": "01f6c90f31d24db3a25c7dba6ca071ee"
      }
    }

    ```


    Branch on `code`, never on `message`. Codes are stable; messages are not.

    The `request_id` also appears in the `X-Request-ID` response header of every

    request, successful or not — quote it when reporting a problem. You may send

    your own `X-Request-ID` to correlate with your logs.


    ## Identifying users


    User endpoints take a `user` value that may be a wallet address or a

    Polymarket username. Addresses resolve through Safe proxy and owner

    relationships to the canonical address the warehouse keys on, so a proxy and

    its owner return the same data. An unknown user returns `404` with the

    `profile_not_found` code.


    The live transaction stream is the exception: it accepts raw addresses only

    and rejects usernames. Resolve a username once through a REST endpoint, then

    stream on the address it returns.


    ## Identifying markets


    Market filters accept a mix of condition IDs, token IDs, market slugs, and

    `category:<dotted-slug>` selectors in a single request. Selectors are ORed

    together, matched exactly, and do not expand to category parents or

    children. See each endpoint's `market_id` parameter for its exact limits.


    ## Pagination


    Paginated endpoints use opaque keyset cursors. Read `page.next_cursor` from

    a response and send it back as `cursor` to fetch the following page;

    `page.has_more` tells you whether another page exists. Cursors encode sort

    position, so keep every other query parameter identical while paging.


    ## Stability


    Operations declare their lifecycle stage in the `x-feature-stage` extension.

    Everything published here is `stable`: fields may be added, but existing

    fields and semantics will not change or disappear without a new API version.

    Treat unrecognized response fields as forward-compatible additions rather

    than errors.
servers:
  - url: https://data.gravia.trade
    description: Production server
security:
  - APIKey: []
tags:
  - name: Webhooks
    description: >
      # Webhooks


      Webhooks send trade notifications to an HTTPS endpoint you control. Create
      a

      subscription, select an event and its filters, then process callbacks as
      trades

      arrive. Webhook management uses `https://data.gravia.trade/v1/webhooks`.

      The current live trade feed covers finalized Polygon Trades V2
      `OrderFilled`

      trades.


      ## Authentication and ownership


      Use the same API key and header as the other API endpoints. Send the key

      verbatim in `Authorization`, without a `Bearer` prefix:


      ```http

      GET /v1/webhooks/events HTTP/1.1

      Host: data.gravia.trade

      Authorization: <your-api-key>

      ```


      Every management operation requires this header. Query-string credentials
      and

      admin credentials are not accepted. The API key that creates a
      subscription

      owns it; other keys cannot manage it and receive `404` for its ID. A
      webhook ID

      is an identifier, not a credential.


      ## Management endpoints


      | Method | Path | Purpose |

      | --- | --- | --- |

      | `POST` | `/v1/webhooks` | Create a subscription. Returns `201`. |

      | `GET` | `/v1/webhooks` | List subscriptions owned by your API key. |

      | `GET` | `/v1/webhooks/events` | List supported events and their
      available filters. |

      | `GET` | `/v1/webhooks/{id}` | Read a subscription's configuration. |

      | `PUT` | `/v1/webhooks/{id}` | Update configuration, pause, or resume a
      subscription. |

      | `DELETE` | `/v1/webhooks/{id}` | Delete a subscription. Returns `data:
      {"deleted": true}`. |

      | `POST` | `/v1/webhooks/{id}/rotate-secret` | Send `{}` to generate a new
      callback signing secret. |

      | `POST` | `/v1/webhooks/{id}/test` | Send `{}` to request one test
      callback. |

      | `GET` | `/v1/webhooks/{id}/logs` | Read terminal delivery results. |


      ### Create a subscription


      Provide a public HTTPS `url` and an `event`. Optional fields are
      `filters`,

      `secret` (a callback signing secret), and `description`. New subscriptions
      are

      active. Signing secrets are separate from the API key used for management.

      Supply a nonempty `secret` to enable callback signatures.


      ```json

      {
        "url": "https://receiver.example/webhooks/trades",
        "event": "trader_new_trade",
        "secret": "replace-with-your-signing-secret",
        "filters": {
          "min_usd_value": 100
        },
        "description": "Trade alerts"
      }

      ```


      ### List, update, pause, and delete


      Listing uses `limit` (default 20, maximum 100) and `offset` (default 0).

      Optional `status` (`active` or `paused`) and `event` parameters filter the
      list.


      Updates are partial: omitted or null fields leave existing values
      unchanged.

      A supplied `filters` object replaces the entire filter set, so include
      every

      filter you want to retain. `filters: {}` removes filters for
      `trader_new_trade`;

      `close_to_bond` still requires at least one threshold. An empty `secret`

      disables callback signing.


      Use `PUT /v1/webhooks/{id}` with `{"status":"paused"}` to pause or

      `{"status":"active"}` to resume or re-enable a subscription. Deletion and

      pausing prevent new callback attempts once the updated state is observed;

      already-started requests can finish. Deleted subscriptions are no longer

      available through management endpoints.


      ### Rotate signing secrets


      Send `{}` to `POST /v1/webhooks/{id}/rotate-secret`. Save the returned
      `secret`;

      ordinary subscription reads expose only `has_secret`, not the secret
      itself.

      Rotation preserves the webhook ID and management API key. Subsequent
      attempts

      use the new secret once the configuration update is observed;
      already-started

      requests may still use the previous secret.


      ### Test callbacks and delivery logs


      Send `{}` to `POST /v1/webhooks/{id}/test`. A test makes one callback
      attempt,

      including while the subscription is paused, and returns `success`,

      `status_code`, `error`, and `duration_ms`. Its event name has a `_test`
      suffix.

      Tests do not consume `one_shot`, change subscription health, or change
      crossing

      state. A `503` response while waiting for the result does not cancel an
      already

      accepted test.


      Logs use `limit` (default 10, maximum 250), optional `from` and `to`
      timestamps

      in Unix milliseconds, and `pagination_key` for the next page. Pass the
      returned

      `pagination.key` when `pagination.has_more` is true. Results are newest
      first;

      `total` counts entries on that page. Only terminal delivery results are
      shown,

      not each retry attempt or test callback. Recent results may take time to
      appear.


      ### Management responses and errors


      Success responses contain `success`, `message`, `data`, and `info`:


      ```json

      {
        "success": true,
        "message": null,
        "data": {},
        "info": {"version": "1.0.0", "credits_consumed": 0}
      }

      ```


      `data` holds the operation's result. Errors contain `success: false`, a

      `message`, and `data: null`. Common statuses are `400` for invalid input,

      `401` for invalid credentials, `404` for an unavailable or unowned
      subscription,

      `429` for rate limiting, and `503` for temporary service unavailability.

      Use the documented rate-limit headers and `Retry-After` when applicable.


      ## Supported events


      ### New trades: `trader_new_trade`


      Receive a callback for each trade that satisfies the subscription's
      filters.

      Supported filters are `wallet_addresses`, `condition_ids`, `event_slugs`,

      `min_usd_value`, `min_price`, `max_price`, `trade_types`,

      `exclude_shortterm_markets`, and `one_shot`.


      For this event, `min_price` and `max_price` define an inclusive price
      range;

      when both are set, `min_price` must not exceed `max_price`. Price refers
      to the

      traded outcome token's own price. Values within an array use OR; different

      filters use AND. Empty arrays are unrestricted. Wallet and condition IDs
      are

      case-insensitive; event slugs and trade types use exact matching. Missing

      metadata required by a filter prevents a match for that subscription.


      ### Close to bond: `close_to_bond`


      The `close_to_bond` event reports trades whose outcome-token price reaches
      a

      configured high or low threshold. Choose whether to receive every
      qualifying

      trade or only the first trade of each threshold crossing.


      #### Settings


      Set `event` to `close_to_bond` and put these settings inside `filters`:


      | Setting | Meaning | Default |

      | --- | --- | --- |

      | `min_price` | Inclusive high threshold: fire when `price >= min_price`.
      | Omitted. |

      | `max_price` | Inclusive low threshold: fire when `price <= max_price`. |
      Omitted. |

      | `trigger_mode` | `every_trade` or `crossing`. | `every_trade`. |

      | `reset_distance` | Absolute price distance from a threshold required to
      rearm that side. Accepted only with `trigger_mode: "crossing"`. | `0.10`
      in crossing mode. |


      Prices use the range 0 to 1: `0.90` means 90 cents, and a reset distance
      of

      `0.10` means 10 cents, not a 10% change relative to the threshold or
      price.


      At least one threshold is required. Thresholds must be between 0 and 1,

      inclusive. If both are set, `min_price` must be greater than `max_price`;

      they define two alternative trigger zones, not a price range. Actual
      trades

      priced exactly 0 or 1 neither fire nor reset a latch.


      In crossing mode, `reset_distance` must be finite, greater than 0 and less

      than 1. Each configured reset boundary must be strictly between 0 and 1:

      `min_price - reset_distance > 0` for the high side, and

      `max_price + reset_distance < 1` for the low side. Unknown modes, invalid

      boundaries, and a reset distance supplied with every-trade mode are
      rejected.

      `trigger_mode` and `reset_distance` are not supported for
      `trader_new_trade`.


      #### Every-trade mode


      `trigger_mode: "every_trade"` fires for every qualifying trade at or
      beyond

      either configured threshold, including successive trades already in the
      same

      zone. Omitting `trigger_mode` preserves this existing behavior.


      #### Crossing mode


      `trigger_mode: "crossing"` maintains an independent latch for each

      subscription and `position_id`. A subscription covering multiple
      positions,

      a whole market, or an event therefore has separate latches for its
      positions.

      The price is the traded outcome token's own price: a Down token trading at

      95 cents is a high-side match.


      The latch starts armed. The first observed trade already at or beyond a

      threshold fires immediately; an earlier trade outside the zone is not
      required.


      - **High side:** a trade at or above `min_price` fires once. Further
      trades on
        that side are suppressed until a trade at or below
        `min_price - reset_distance` rearms it.
      - **Low side:** a trade at or below `max_price` fires once. Further trades
      on
        that side are suppressed until a trade at or above
        `max_price + reset_distance` rearms it.
      - **Opposite side:** reaching the other configured threshold fires
      immediately
        for that trade and switches the latch to that side, even without an observed
        intermediate reset trade. This takes precedence over silently rearming.

      Rearming alone does not send a callback. Each trade can create at most one

      logical event per subscription. Reset distance is measured from the
      configured

      threshold, not from a moving price peak or trough.


      For high = 90 cents, low = 10 cents, and reset distance = 10 cents:


      | Trade price, in processing order | Crossing mode | Every-trade mode |

      | --- | --- | --- |

      | 91 cents | Fire high; latch high. | Fire high. |

      | 95 cents | No event. | Fire high. |

      | 85 cents | No event; high remains latched. | No event. |

      | 80 cents | Rearm high; no event. | No event. |

      | 90 cents | Fire high again; latch high. | Fire high. |

      | 9 cents | Fire low immediately; latch low. | Fire low. |

      | 5 cents | No event. | Fire low. |

      | 20 cents | Rearm low; no event. | No event. |

      | 10 cents | Fire low again; latch low. | Fire low. |


      #### Create or update a subscription


      Example request body for `POST /v1/webhooks`:


      ```json

      {
        "url": "https://receiver.example/webhooks/bond",
        "event": "close_to_bond",
        "filters": {
          "min_price": 0.90,
          "max_price": 0.10,
          "trigger_mode": "crossing",
          "reset_distance": 0.10
        }
      }

      ```


      Add `position_ids` to `filters` to restrict the subscription to particular

      outcome tokens. Other supported scope filters are `condition_ids`,
      `outcomes`

      (case-sensitive), `position_outcome_indices`, `event_slugs`, and

      `exclude_shortterm_markets`. Values within an array use OR; different
      filters

      use AND. Trades must satisfy these filters both to fire and to rearm.
      Missing

      required metadata prevents either transition for the affected subscription
      until the required metadata is available.


      For an update, supplying `filters` replaces the entire filter object;
      retain

      any thresholds and scope filters you still want. Omitting `trigger_mode`
      in

      that replacement selects every-trade mode. Omitting or passing null for
      the

      whole `filters` field leaves the current filters unchanged.


      Changing the event or filters, or resuming a paused subscription, starts a
      new

      armed state. URL, description, and secret changes preserve latch state.

      Inputs already admitted use their captured configuration;

      delivery still respects the subscription's current status and destination.


      #### Callbacks and ordering


      Both modes use the existing signed callback envelope with

      `event: "close_to_bond"`. The triggering trade's `price`, `position_id`,

      `trade_id`, `bond_side` (`high` or `low`), and configured `threshold`
      identify

      the event. `bond_side` describes the price threshold, not the trade's
      Buy/Sell

      `side`. Switching modes does not change the callback shape.


      The matched side and threshold are preserved through queued work and
      retries.

      One crossing creates one logical event; normal HTTP retries can still
      produce

      multiple delivery attempts. Test callbacks use `close_to_bond_test` and do
      not

      read or change the latch.


      Crossings follow trade processing order, not reconstructed blockchain
      order.

      Only observed trades satisfying the filters affect crossing state. Delayed

      trades can therefore affect a later crossing. Normal retry and
      deduplication

      behavior still applies; receiving the same delivery ID again is not a new
      event.


      Crossing state normally survives a matcher restart. State expires by
      default

      30 days after the last firing or side-switch event; ordinary trades do not

      extend this lifetime. Once it expires, the next qualifying trade can fire
      again

      without an intervening price reset. Loss of stored crossing state can also

      rearm a position.


      ## Receiving and verifying callbacks


      Callbacks are HTTPS POST requests containing `id`, `event`, `data`,
      `timestamp`,

      `webhook_id`, and `attempt`. `data` is the event-specific trade payload
      documented

      in the callback schemas. `timestamp` is in Unix milliseconds. `id`
      identifies a

      logical delivery and remains stable across retries; `attempt` starts at 1.


      Headers include `X-Webhook-ID`, `X-Delivery-ID`, `X-Event-Type`, and
      `X-Attempt`.

      If a signing secret is configured, `X-Webhook-Signature` contains

      `sha256=<hex-digest>`. Verify it by computing HMAC-SHA256 over the exact
      raw

      request body using that secret, then comparing the signatures in constant

      time. Do not parse and reserialize the body before verification.


      Return a `2xx` response after accepting a callback. Other statuses and
      transport

      failures retry up to 10 total attempts, with a one-second retry delay and
      a

      30-second request timeout. Exhausting retries disables the subscription's

      current configuration; fix the receiver and set `status` to `active` to
      resume.


      Delivery is at least once. Deduplicate using the delivery `id`, and do not

      assume callbacks will arrive in trade order. `one_shot: true` applies to
      the

      whole subscription: the first claimed delivery is retried as needed, and a

      successful delivery deletes the subscription. It does not mean one
      callback

      per position or per threshold crossing.
  - name: Markets
    description: |
      Crypto up/down markets, their opening reference prices, and the market
      category catalog.
  - name: Users
    description: |
      Per-user analytics: activity feeds, trade markouts, counterparty
      breakdowns, positions, profiles, category metrics, and taker tiers.
  - name: Streams
    description: |
      Long-lived WebSocket feeds carrying on-chain events as they are decoded.
  - name: Operational
    description: Unauthenticated service checks.
paths:
  /api/v1/streams/transactions:
    get:
      tags:
        - Streams
      summary: WebSocket stream of live trades, activities and conversions
      description: >
        A WebSocket channel, not a request/response endpoint. Connect, and the

        server pushes rows as they are decoded — confirmed on-chain trades,

        activities and conversions, plus unconfirmed mempool trades if you ask

        for them.


        ```

        wss://data.gravia.trade/api/v1/streams/transactions?streams=trades,activities,conversions&mempool=false

        ```


        The `101` below is the handshake and carries no HTTP body. Everything

        the server says afterwards is a WebSocket text frame holding one JSON

        object. Your WebSocket client performs the upgrade, so `Upgrade`,

        `Connection` and the `Sec-WebSocket-*` headers are never yours to set,

        and the query parameters are read once, at connect time.


        Browsers cannot set request headers on a handshake, so authenticate

        there with `?api_key=<your-api-key>` and with the `Authorization`

        header everywhere else.


        ```js

        const socket = new WebSocket(
          "wss://data.gravia.trade/api/v1/streams/transactions" +
            "?streams=trades&api_key=" + apiKey,
        );


        socket.addEventListener("message", (frame) => {
          const message = JSON.parse(frame.data);
          switch (message.type) {
            case "trade":
              // status is "confirmed", or "pending" for a mempool trade
              break;
            case "retraction":
              // drop whatever you hold for message.tx_hash on message.stream
              break;
          }
        });


        // Filters are managed in band, once the socket is open.

        socket.send(JSON.stringify({action: "filter.add", wallets: [wallet]}));

        ```


        **Concurrent connections are limited per API key.** The service default
        is

        one, but a key may be assigned a different allowance. Exceeding it

        returns `429` with the `stream_limit_reached` code, which is distinct

        from ordinary rate limiting: close an existing stream rather than

        backing off.


        **Fixed at connect.** `streams` and `mempool` cannot be changed in

        band. `wallet` and `market` only seed the filters, which are then

        managed with the client messages below, so a caller holding

        thousands of selectors is not limited by URL length.


        **Filters.** Both sets are optional; omitting them streams

        everything. They are ANDed, and selectors within each are ORed.

        `wallet` matches the row subject (`user_address`) only — the

        counterparty of a fill appears as the subject of its own row, so

        matching `taker_address` as well would deliver the same fill

        several times. A filter change is not retroactive.


        **Liveness.** The server sends a protocol ping every 20 seconds,

        and a `heartbeat` frame on any tick where it wrote nothing else, so

        a quiet stream stays visibly alive to application code that cannot

        observe protocol pings. A connection that sends nothing at all for

        60 seconds is closed; the automatic pong your client already sends

        is enough to hold it open.


        **Delivery is at-most-once with no replay.** `sequence` is a

        server-global ordinal, so a filtered client sees gaps by design; it

        is not a gap detector, and it is absent from a control frame sent

        before the server has decoded anything. `source.dropped_total` in

        each heartbeat counts rows the server discarded because it was

        behind, which is the only loss a client cannot otherwise detect.

        Read the REST endpoints when completeness matters.


        Retractions ignore the wallet and market filters, because a reorg

        retraction carries no rows and therefore no wallet or market;

        stream selection still applies. Ignore one for a `tx_hash` you hold

        no state for. Pending trades are never retracted, and a pending

        trade may never land — time out your own pending state. With

        `mempool=true` a landed trade is delivered twice, once pending and

        once confirmed; deduplicate on `(tx_hash, order_hash)`.


        **Close codes.** `1008` with `client is too slow` means the server

        gave up writing to you and dropped the connection rather than

        waiting; reconnect with tighter filters or a faster reader. `1001`

        with `server is shutting down` is a deploy — reconnect. Anything

        that fails before the upgrade is ordinary HTTP, listed under

        Responses below.


        ### Client messages


        One JSON object per text frame, discriminated by `action`. Unknown

        keys are rejected, and every frame — `ping` included — is counted

        against a budget of 20 commands per second with a burst of 40.


        ```json

        {"action": "filter.add", "wallets":
        ["0x674887d1ac838099a48b629dff53f25b7b87ee08"]}

        {"action": "filter.remove", "markets":
        ["67568438763601610729831023256910933987242052537121118642143709840881218761985"]}

        {"action": "filter.set", "markets":
        ["0xb4386b7dacda0f3148be799de8d992e1f3cb3646ecb42b6c09485ed7d6feffc7"]}

        {"action": "filter.clear", "target": "wallets"}

        {"action": "filter.list", "include_values": true}

        {"action": "ping"}

        ```


        `wallets` entries are `0x`-prefixed 20-byte addresses; usernames are

        rejected. `markets` entries are classified by shape: `0x` followed

        by 64 hex is a condition id, a decimal string is a CLOB token id.

        Market slugs and `category:` selectors are not accepted here.

        `target` is `wallets`, `markets` or `all`, and defaults to `all`. A

        batch applies atomically: one malformed entry rejects the whole

        message and leaves the filter set untouched. At most 5,000 entries

        per message; `welcome` reports the standing caps in `limits`.


        ### Server messages


        Every frame carries a `type`, and `type` is the only field to

        dispatch on.


        | `type` | Sent when | Structure |

        | --- | --- | --- |

        | `welcome` | Once, immediately after the handshake. |
        `TransactionStreamWelcome` |

        | `trade` | A trade was decoded. `status` is `confirmed`, or `pending`
        for a mempool trade. | `TransactionStreamTrade` |

        | `activity` | A split, merge or redemption was decoded. |
        `TransactionStreamActivity` |

        | `conversion` | A NegRisk conversion was decoded. |
        `TransactionStreamConversion` |

        | `retraction` | A transaction was reorged out. |
        `TransactionStreamRetraction` |

        | `heartbeat` | A ping tick passed with nothing else to write. |
        `TransactionStreamHeartbeat` |

        | `filter.updated` | A filter command was applied. |
        `TransactionStreamFilterUpdated` |

        | `filter.rejected` | A filter command was refused and nothing changed.
        | `TransactionStreamFilterRejected` |

        | `filter.snapshot` | Reply to `filter.list`. |
        `TransactionStreamFilterSnapshot` |

        | `error` | A frame could not be handled. The socket stays open. |
        `TransactionStreamError` |

        | `pong` | Reply to `{"action": "ping"}`. | `TransactionStreamPong` |


        A `trade`, `activity` or `conversion` frame is the decoded upstream

        row forwarded whole, with `type` and `sequence` added in front, so

        treat unrecognized fields as forward-compatible additions rather

        than errors. `v` is the upstream row schema version, currently `2`.

        Money, size and price fields cross as decimal **strings**, and so do

        token ids: they are 256-bit, and a JSON number would silently lose

        precision. `partial` marks a row where the fields named in

        `missing` read as unknown rather than zero.


        `welcome` — once, immediately after the handshake:


        ```json

        {
          "type": "welcome",
          "server_time": "2026-08-17T12:00:00.123456789Z",
          "sequence": 918473,
          "streams": ["trades", "activities", "conversions"],
          "mempool": false,
          "filters": {"wallets": 1, "condition_ids": 0, "token_ids": 0},
          "limits": {"max_wallets": 25000, "max_markets": 25000, "max_filter_batch": 5000},
          "source": {
            "connected": true,
            "last_message_at": "2026-08-17T12:00:00.031000000Z",
            "dropped_total": 0
          }
        }

        ```


        `trade` — a confirmed fill:


        ```json

        {
          "type": "trade",
          "sequence": 918501,
          "v": 2,
          "stream": "trades",
          "status": "confirmed",
          "block_number": 91937590,
          "block_hash": "0x7c1b9f3a2d8e4c5b6a0f9e8d7c6b5a4938271605f4e3d2c1b0a9f8e7d6c5b4a3",
          "block_timestamp": 1786924800,
          "tx_hash": "0x3f8c1d9b7a5e4c2b0d9f8e7a6c5b4d3e2f1a09b8c7d6e5f4a3b2c1d0e9f8a7b6",
          "tx_row_index": 1,
          "tx_row_count": 3,
          "partial": false,
          "missing": [],
          "published_at": 1786924801.312,
          "log_index": 42,
          "order_hash": "0x5e4d3c2b1a09f8e7d6c5b4a3928170615f4e3d2c1b0a9f8e7d6c5b4a39281706",
          "order_hash_alt": null,
          "user_address": "0x674887d1ac838099a48b629dff53f25b7b87ee08",
          "taker_address": "0x9c1a5f3b2d8e4c6b7a0f9e8d7c6b5a4938271605",
          "side": "BUY",
          "token_id": "67568438763601610729831023256910933987242052537121118642143709840881218761985",
          "canonical_token_id": "67568438763601610729831023256910933987242052537121118642143709840881218761985",
          "condition_id": "0xb4386b7dacda0f3148be799de8d992e1f3cb3646ecb42b6c09485ed7d6feffc7",
          "shares": "20000",
          "usdc_amount": "9800.5",
          "share_price": "0.49",
          "fee_amount": "0",
          "fee_refund_amount": "0",
          "trade_timestamp": 1786924800,
          "contract_version": 2,
          "is_taker_order": true,
          "builder": "0x0000000000000000000000000000000000000000000000000000000000000000",
          "metadata": "0x0000000000000000000000000000000000000000000000000000000000000000"
        }

        ```


        A pending mempool trade is the same frame with `status: "pending"`.

        It has no block yet, so `block_number` and `log_index` are `0`,

        `block_hash` and `block_timestamp` are `null`, and

        `canonical_token_id` is `null`; `order_hash_alt` may carry the

        NegRisk candidate order hash, so match a pending trade against its

        confirmation on either hash.


        `activity` — a split, merge or redemption:


        ```json

        {
          "type": "activity",
          "sequence": 918502,
          "v": 2,
          "stream": "activities",
          "status": "confirmed",
          "block_number": 91937590,
          "block_hash": "0x7c1b9f3a2d8e4c5b6a0f9e8d7c6b5a4938271605f4e3d2c1b0a9f8e7d6c5b4a3",
          "block_timestamp": 1786924800,
          "tx_hash": "0x3f8c1d9b7a5e4c2b0d9f8e7a6c5b4d3e2f1a09b8c7d6e5f4a3b2c1d0e9f8a7b6",
          "tx_row_index": 2,
          "tx_row_count": 3,
          "partial": false,
          "missing": [],
          "published_at": 1786924801.312,
          "event_type": "RedeemPosition",
          "log_index": 7,
          "user_address": "0x674887d1ac838099a48b629dff53f25b7b87ee08",
          "token_id": "67568438763601610729831023256910933987242052537121118642143709840881218761985",
          "canonical_token_id": "34460519301295595556376203968565021162434252843477398085423120621766516073216",
          "condition_id": "0xb4386b7dacda0f3148be799de8d992e1f3cb3646ecb42b6c09485ed7d6feffc7",
          "price": "1",
          "amount": "20000",
          "collateral_token": "0x2791bca1f2de4661ed88a30c99a7a9449aa84174",
          "parent_collection_id": "0x0000000000000000000000000000000000000000000000000000000000000000",
          "activity_timestamp": 1786924800,
          "is_neg_ctf": false,
          "contract_version": 2,
          "auto_redeem": false
        }

        ```


        `conversion` — a NegRisk conversion leg:


        ```json

        {
          "type": "conversion",
          "sequence": 918503,
          "v": 2,
          "stream": "conversions",
          "status": "confirmed",
          "block_number": 91937590,
          "block_hash": "0x7c1b9f3a2d8e4c5b6a0f9e8d7c6b5a4938271605f4e3d2c1b0a9f8e7d6c5b4a3",
          "block_timestamp": 1786924800,
          "tx_hash": "0x3f8c1d9b7a5e4c2b0d9f8e7a6c5b4d3e2f1a09b8c7d6e5f4a3b2c1d0e9f8a7b6",
          "tx_row_index": 3,
          "tx_row_count": 3,
          "partial": false,
          "missing": [],
          "published_at": 1786924801.312,
          "log_index": 3,
          "user_address": "0x674887d1ac838099a48b629dff53f25b7b87ee08",
          "token_id": "67568438763601610729831023256910933987242052537121118642143709840881218761985",
          "canonical_token_id": "34460519301295595556376203968565021162434252843477398085423120621766516073216",
          "condition_id": "0xb4386b7dacda0f3148be799de8d992e1f3cb3646ecb42b6c09485ed7d6feffc7",
          "negrisk_market_id": "0x0b8f7e6d5c4b3a29180706f5e4d3c2b1a0f9e8d7c6b5a4938271605f4e3d2c1b",
          "amount": "250",
          "conversion_timestamp": 1786924800,
          "contract_version": 2
        }

        ```


        `retraction` — the transaction was reorged out. It carries no row

        fields at all, so undo state by `tx_hash` and `stream`:


        ```json

        {
          "type": "retraction",
          "sequence": 918504,
          "v": 2,
          "stream": "trades",
          "status": "retracted",
          "tx_hash": "0x3f8c1d9b7a5e4c2b0d9f8e7a6c5b4d3e2f1a09b8c7d6e5f4a3b2c1d0e9f8a7b6",
          "block_number": 91937590,
          "block_hash": "0x7c1b9f3a2d8e4c5b6a0f9e8d7c6b5a4938271605f4e3d2c1b0a9f8e7d6c5b4a3",
          "published_at": 1786924802.881
        }

        ```


        `heartbeat` — nothing else was written on this tick:


        ```json

        {
          "type": "heartbeat",
          "server_time": "2026-08-17T12:00:20.001002003Z",
          "sequence": 918504,
          "source": {
            "connected": true,
            "last_message_at": "2026-08-17T12:00:19.900000000Z",
            "dropped_total": 12
          }
        }

        ```


        `filter.updated` — the command was applied. `added` and `removed`

        are net count deltas, not the values applied, so a `filter.set` that

        swaps one wallet for another reports zero of each:


        ```json

        {
          "type": "filter.updated",
          "filters": {"wallets": 2, "condition_ids": 0, "token_ids": 1},
          "added": {"wallets": 1, "condition_ids": 0, "token_ids": 1},
          "removed": {"wallets": 0, "condition_ids": 0, "token_ids": 0}
        }

        ```


        `filter.rejected` — nothing was applied. A validation failure names

        every entry it refused; a cap failure carries only `code` and

        `message`:


        ```json

        {
          "type": "filter.rejected",
          "code": "invalid_filter",
          "message": "no changes were applied",
          "rejected": [
            {"value": "polymarket-btc-up-or-down", "reason": "market slugs are not supported; use a condition id or CLOB token id"},
            {"value": "@trader", "reason": "usernames are not supported; use a 0x-prefixed 20-byte address"}
          ]
        }

        ```


        ```json

        {
          "type": "filter.rejected",
          "code": "filter_limit_reached",
          "message": "txstream: filter limit reached: at most 25000 wallets"
        }

        ```


        `filter.snapshot` — the reply to `filter.list`. `values` is present

        only when the request set `include_values: true`, each list is

        capped at 1,000 entries, and `truncated` says whether any list was

        cut short:


        ```json

        {
          "type": "filter.snapshot",
          "sequence": 918505,
          "filters": {"wallets": 1, "condition_ids": 1, "token_ids": 0},
          "values": {
            "wallets": ["0x674887d1ac838099a48b629dff53f25b7b87ee08"],
            "condition_ids": ["0xb4386b7dacda0f3148be799de8d992e1f3cb3646ecb42b6c09485ed7d6feffc7"],
            "token_ids": [],
            "truncated": false
          }
        }

        ```


        `error` — the frame could not be handled. Non-fatal: the socket

        stays open and the filters are untouched:


        ```json

        {
          "type": "error",
          "code": "unsupported_message",
          "message": "action must be filter.add, filter.remove, filter.set, filter.clear, filter.list or ping"
        }

        ```


        `pong` — the reply to `{"action": "ping"}`, and nothing more:


        ```json

        {"type": "pong"}

        ```
      operationId: subscribeTransactionStream
      parameters:
        - name: wallet
          in: query
          required: false
          description: |
            Up to 100 comma-separated 0x-prefixed 20-byte addresses to seed
            the wallet filter. Usernames are not accepted. Use `filter.add`
            for larger sets.
          schema:
            type: string
          example: '0x674887d1ac838099a48b629dff53f25b7b87ee08'
        - name: market
          in: query
          required: false
          description: |
            Up to 100 comma-separated condition ids (`0x` + 64 hex) or
            decimal CLOB token ids. Market slugs and `category:` selectors
            are not supported. A condition id selects both outcomes; a
            token id selects one.
          schema:
            type: string
          example: '0xb4386b7dacda0f3148be799de8d992e1f3cb3646ecb42b6c09485ed7d6feffc7'
        - name: streams
          in: query
          required: false
          description: |
            Comma-separated subset of `trades`, `activities`, `conversions`.
            Defaults to all three. Fixed for the life of the connection.
          schema:
            type: string
          example: trades,conversions
        - name: mempool
          in: query
          required: false
          description: |
            Opt in to unconfirmed mempool trades in addition to confirmed
            ones. Requires the `trades` stream.
          schema:
            type: boolean
          example: true
        - name: api_key
          in: query
          required: false
          description: |
            API key, for clients that cannot set request headers on a
            WebSocket handshake. The `Authorization` header takes
            precedence and should be preferred; this value is redacted from
            access logs and usage records.
          schema:
            type: string
      responses:
        '101':
          description: |
            The handshake succeeded and the socket is open; the server sends
            `welcome` first. There is no HTTP response body — the schema
            below is the union of the JSON frames the server then pushes,
            discriminated by `type`.
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/TransactionStreamMessage'
          headers:
            X-Request-ID:
              $ref: '#/components/headers/RequestID'
            X-API-Version:
              $ref: '#/components/headers/APIVersion'
            RateLimit-Limit:
              $ref: '#/components/headers/RateLimitLimit'
            RateLimit-Remaining:
              $ref: '#/components/headers/RateLimitRemaining'
            RateLimit-Reset:
              $ref: '#/components/headers/RateLimitReset'
        '400':
          $ref: '#/components/responses/Error'
        '401':
          $ref: '#/components/responses/Error'
        '404':
          $ref: '#/components/responses/Error'
        '429':
          description: |
            Either `stream_limit_reached`, meaning this API key has reached
            its assigned concurrent allowance for this stream, or
            `rate_limit_exceeded` for handshake rate limiting.
          headers:
            X-Request-ID:
              $ref: '#/components/headers/RequestID'
            RateLimit-Limit:
              $ref: '#/components/headers/RateLimitLimit'
            RateLimit-Remaining:
              $ref: '#/components/headers/RateLimitRemaining'
            RateLimit-Reset:
              $ref: '#/components/headers/RateLimitReset'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/ErrorResponse'
        '503':
          $ref: '#/components/responses/Error'
      security:
        - APIKey: []
        - APIKeyQuery: []
components:
  schemas:
    TransactionStreamMessage:
      description: |
        One frame the transaction stream sends. These are WebSocket text
        frames on an open socket, not HTTP response bodies. `type` is the
        discriminator and the only field a client dispatches on.
      oneOf:
        - $ref: '#/components/schemas/TransactionStreamWelcome'
        - $ref: '#/components/schemas/TransactionStreamTrade'
        - $ref: '#/components/schemas/TransactionStreamActivity'
        - $ref: '#/components/schemas/TransactionStreamConversion'
        - $ref: '#/components/schemas/TransactionStreamRetraction'
        - $ref: '#/components/schemas/TransactionStreamHeartbeat'
        - $ref: '#/components/schemas/TransactionStreamFilterUpdated'
        - $ref: '#/components/schemas/TransactionStreamFilterRejected'
        - $ref: '#/components/schemas/TransactionStreamFilterSnapshot'
        - $ref: '#/components/schemas/TransactionStreamError'
        - $ref: '#/components/schemas/TransactionStreamPong'
      discriminator:
        propertyName: type
        mapping:
          welcome: '#/components/schemas/TransactionStreamWelcome'
          trade: '#/components/schemas/TransactionStreamTrade'
          activity: '#/components/schemas/TransactionStreamActivity'
          conversion: '#/components/schemas/TransactionStreamConversion'
          retraction: '#/components/schemas/TransactionStreamRetraction'
          heartbeat: '#/components/schemas/TransactionStreamHeartbeat'
          filter.updated: '#/components/schemas/TransactionStreamFilterUpdated'
          filter.rejected: '#/components/schemas/TransactionStreamFilterRejected'
          filter.snapshot: '#/components/schemas/TransactionStreamFilterSnapshot'
          error: '#/components/schemas/TransactionStreamError'
          pong: '#/components/schemas/TransactionStreamPong'
    ErrorResponse:
      type: object
      additionalProperties: false
      required:
        - error
      properties:
        error:
          $ref: '#/components/schemas/APIError'
    TransactionStreamWelcome:
      type: object
      description: >
        Sent once, immediately after the handshake and before any row. Confirms
        how the query string was read, so a client can assert on it rather than
        assume.
      required:
        - type
        - server_time
        - streams
        - mempool
        - filters
        - limits
        - source
      properties:
        type:
          type: string
          enum:
            - welcome
        server_time:
          type: string
          format: date-time
        sequence:
          type: integer
          format: int64
          description: >
            The server-global ordinal at connect time. Absent when the server
            has not decoded any upstream message yet.
        streams:
          type: array
          description: >
            The streams this connection will receive, in a fixed order. Reflects
            `?streams=`, which defaults to all three.
          items:
            type: string
            enum:
              - trades
              - activities
              - conversions
        mempool:
          type: boolean
          description: Whether unconfirmed mempool trades are included.
        filters:
          $ref: '#/components/schemas/TransactionStreamFilterCounts'
        limits:
          $ref: '#/components/schemas/TransactionStreamLimits'
        source:
          $ref: '#/components/schemas/TransactionStreamSourceHealth'
      example:
        type: welcome
        server_time: '2026-08-17T12:00:00.123456789Z'
        sequence: 918473
        streams:
          - trades
          - activities
          - conversions
        mempool: false
        filters:
          wallets: 1
          condition_ids: 0
          token_ids: 0
        limits:
          max_wallets: 25000
          max_markets: 25000
          max_filter_batch: 5000
        source:
          connected: true
          last_message_at: '2026-08-17T12:00:00.031000000Z'
          dropped_total: 0
    TransactionStreamTrade:
      allOf:
        - $ref: '#/components/schemas/TransactionStreamRowCommon'
        - type: object
          required:
            - type
            - order_hash
            - side
            - shares
            - usdc_amount
            - share_price
            - fee_amount
            - fee_refund_amount
            - trade_timestamp
            - is_taker_order
          properties:
            type:
              type: string
              enum:
                - trade
            order_hash:
              type: string
              description: EIP-712 hash of the filled order.
            order_hash_alt:
              type: string
              nullable: true
              description: >
                NegRisk-exchange candidate hash, set only on pending trades
                where calldata does not say which exchange the fee module routed
                to. Match a pending trade to its confirmation on either hash.
            taker_address:
              type: string
              description: >
                Counterparty of the fill. It is not matched by the `wallet`
                filter: the counterparty receives its own row.
            side:
              type: string
              enum:
                - BUY
                - SELL
            shares:
              type: string
              description: Outcome shares filled, as a decimal string.
            usdc_amount:
              type: string
              description: USDC value of the fill, as a decimal string.
            share_price:
              type: string
              description: Price per share, as a decimal string.
            fee_amount:
              type: string
            fee_refund_amount:
              type: string
            trade_timestamp:
              type: integer
              format: int64
              description: Whole Unix seconds.
            is_taker_order:
              type: boolean
            builder:
              type: string
              nullable: true
              description: >
                Order builder tag as decoded from the fill. The zero hash means
                the fill carried none, which is the common case.
            metadata:
              type: string
              nullable: true
              description: >
                Opaque order metadata as decoded from the fill. The zero hash
                means the fill carried none.
      description: |
        One fill. `status` is `confirmed` for an on-chain trade, or `pending`
        for an unconfirmed mempool trade when the connection asked for
        `mempool=true`. A landed trade then arrives twice, once pending and
        once confirmed — deduplicate on `(tx_hash, order_hash)`.
      example:
        type: trade
        sequence: 918501
        v: 2
        stream: trades
        status: confirmed
        block_number: 91937590
        block_hash: '0x7c1b9f3a2d8e4c5b6a0f9e8d7c6b5a4938271605f4e3d2c1b0a9f8e7d6c5b4a3'
        block_timestamp: 1786924800
        tx_hash: '0x3f8c1d9b7a5e4c2b0d9f8e7a6c5b4d3e2f1a09b8c7d6e5f4a3b2c1d0e9f8a7b6'
        tx_row_index: 1
        tx_row_count: 3
        partial: false
        missing: []
        published_at: 1786924801.312
        log_index: 42
        order_hash: '0x5e4d3c2b1a09f8e7d6c5b4a3928170615f4e3d2c1b0a9f8e7d6c5b4a39281706'
        order_hash_alt: null
        user_address: '0x674887d1ac838099a48b629dff53f25b7b87ee08'
        taker_address: '0x9c1a5f3b2d8e4c6b7a0f9e8d7c6b5a4938271605'
        side: BUY
        token_id: >-
          67568438763601610729831023256910933987242052537121118642143709840881218761985
        canonical_token_id: >-
          67568438763601610729831023256910933987242052537121118642143709840881218761985
        condition_id: '0xb4386b7dacda0f3148be799de8d992e1f3cb3646ecb42b6c09485ed7d6feffc7'
        shares: '20000'
        usdc_amount: '9800.5'
        share_price: '0.49'
        fee_amount: '0'
        fee_refund_amount: '0'
        trade_timestamp: 1786924800
        contract_version: 2
        is_taker_order: true
        builder: '0x0000000000000000000000000000000000000000000000000000000000000000'
        metadata: '0x0000000000000000000000000000000000000000000000000000000000000000'
    TransactionStreamActivity:
      allOf:
        - $ref: '#/components/schemas/TransactionStreamRowCommon'
        - type: object
          required:
            - type
            - event_type
            - price
            - amount
            - collateral_token
            - activity_timestamp
            - is_neg_ctf
            - auto_redeem
          properties:
            type:
              type: string
              enum:
                - activity
            event_type:
              type: string
              description: >
                On-chain event name as the decoder emits it, such as
                `SplitPosition`, `MergePosition` or `RedeemPosition`. Owned by
                the upstream decoder, so treat the set as open.
              example: RedeemPosition
            price:
              type: string
              description: Price per share for the position, as a decimal string.
            amount:
              type: string
              description: Shares affected, as a decimal string.
            collateral_token:
              type: string
              description: Collateral token contract the position settles in.
            parent_collection_id:
              type: string
              nullable: true
              description: >
                Parent collection for a nested split or merge; the zero hash at
                the top level.
            activity_timestamp:
              type: integer
              format: int64
              description: Whole Unix seconds.
            is_neg_ctf:
              type: boolean
              description: Whether the event came from the neg-risk adapter.
            auto_redeem:
              type: boolean
              description: >
                True when the redemption was performed automatically on the
                user's behalf rather than by their own transaction.
      description: |
        A split, merge or redemption. Always `status: "confirmed"`.
      example:
        type: activity
        sequence: 918502
        v: 2
        stream: activities
        status: confirmed
        block_number: 91937590
        block_hash: '0x7c1b9f3a2d8e4c5b6a0f9e8d7c6b5a4938271605f4e3d2c1b0a9f8e7d6c5b4a3'
        block_timestamp: 1786924800
        tx_hash: '0x3f8c1d9b7a5e4c2b0d9f8e7a6c5b4d3e2f1a09b8c7d6e5f4a3b2c1d0e9f8a7b6'
        tx_row_index: 2
        tx_row_count: 3
        partial: false
        missing: []
        published_at: 1786924801.312
        event_type: RedeemPosition
        log_index: 7
        user_address: '0x674887d1ac838099a48b629dff53f25b7b87ee08'
        token_id: >-
          67568438763601610729831023256910933987242052537121118642143709840881218761985
        canonical_token_id: >-
          34460519301295595556376203968565021162434252843477398085423120621766516073216
        condition_id: '0xb4386b7dacda0f3148be799de8d992e1f3cb3646ecb42b6c09485ed7d6feffc7'
        price: '1'
        amount: '20000'
        collateral_token: '0x2791bca1f2de4661ed88a30c99a7a9449aa84174'
        parent_collection_id: '0x0000000000000000000000000000000000000000000000000000000000000000'
        activity_timestamp: 1786924800
        is_neg_ctf: false
        contract_version: 2
        auto_redeem: false
    TransactionStreamConversion:
      allOf:
        - $ref: '#/components/schemas/TransactionStreamRowCommon'
        - type: object
          required:
            - type
            - negrisk_market_id
            - amount
            - conversion_timestamp
          properties:
            type:
              type: string
              enum:
                - conversion
            negrisk_market_id:
              type: string
              description: NegRisk market group the conversion belongs to.
            amount:
              type: string
              description: Position size converted, as a decimal string.
            conversion_timestamp:
              type: integer
              format: int64
              description: Whole Unix seconds.
      description: |
        One leg of a NegRisk conversion. Always `status: "confirmed"`. The
        USDC leg carries `canonical_token_id: "0"` and a null `condition_id`,
        because it is released collateral rather than an outcome position.
      example:
        type: conversion
        sequence: 918503
        v: 2
        stream: conversions
        status: confirmed
        block_number: 91937590
        block_hash: '0x7c1b9f3a2d8e4c5b6a0f9e8d7c6b5a4938271605f4e3d2c1b0a9f8e7d6c5b4a3'
        block_timestamp: 1786924800
        tx_hash: '0x3f8c1d9b7a5e4c2b0d9f8e7a6c5b4d3e2f1a09b8c7d6e5f4a3b2c1d0e9f8a7b6'
        tx_row_index: 3
        tx_row_count: 3
        partial: false
        missing: []
        published_at: 1786924801.312
        log_index: 3
        user_address: '0x674887d1ac838099a48b629dff53f25b7b87ee08'
        token_id: >-
          67568438763601610729831023256910933987242052537121118642143709840881218761985
        canonical_token_id: >-
          34460519301295595556376203968565021162434252843477398085423120621766516073216
        condition_id: '0xb4386b7dacda0f3148be799de8d992e1f3cb3646ecb42b6c09485ed7d6feffc7'
        negrisk_market_id: '0x0b8f7e6d5c4b3a29180706f5e4d3c2b1a0f9e8d7c6b5a4938271605f4e3d2c1b'
        amount: '250'
        conversion_timestamp: 1786924800
        contract_version: 2
    TransactionStreamRetraction:
      type: object
      description: |
        A transaction was reorged out. Carries no row fields, so it has no
        wallet or market and reaches every subscriber of that stream
        regardless of their filters — including subscribers who never
        received the rows being retracted. Undo state by `tx_hash` and
        `stream`, and ignore a `tx_hash` you hold nothing for. Confirmed rows
        only: a pending trade is never retracted.
      required:
        - type
        - sequence
        - v
        - stream
        - status
        - tx_hash
        - block_number
        - published_at
      properties:
        type:
          type: string
          enum:
            - retraction
        sequence:
          type: integer
          format: int64
        v:
          type: integer
          example: 2
        stream:
          type: string
          enum:
            - trades
            - activities
            - conversions
        status:
          type: string
          enum:
            - retracted
        tx_hash:
          type: string
        block_number:
          type: integer
          format: int64
        block_hash:
          type: string
          nullable: true
        published_at:
          type: number
          format: double
      example:
        type: retraction
        sequence: 918504
        v: 2
        stream: trades
        status: retracted
        tx_hash: '0x3f8c1d9b7a5e4c2b0d9f8e7a6c5b4d3e2f1a09b8c7d6e5f4a3b2c1d0e9f8a7b6'
        block_number: 91937590
        block_hash: '0x7c1b9f3a2d8e4c5b6a0f9e8d7c6b5a4938271605f4e3d2c1b0a9f8e7d6c5b4a3'
        published_at: 1786924802.881
    TransactionStreamHeartbeat:
      type: object
      description: >
        Sent on a ping tick where nothing else was written, so a quiet stream is
        visibly alive to application code that cannot observe protocol pings. A
        busy stream never sees one.
      required:
        - type
        - server_time
        - source
      properties:
        type:
          type: string
          enum:
            - heartbeat
        server_time:
          type: string
          format: date-time
        sequence:
          type: integer
          format: int64
          description: |
            Absent when the server has not decoded any upstream message yet.
        source:
          $ref: '#/components/schemas/TransactionStreamSourceHealth'
      example:
        type: heartbeat
        server_time: '2026-08-17T12:00:20.001002003Z'
        sequence: 918504
        source:
          connected: true
          last_message_at: '2026-08-17T12:00:19.900000000Z'
          dropped_total: 12
    TransactionStreamFilterUpdated:
      type: object
      description: >
        Acknowledges a `filter.add`, `filter.remove`, `filter.set` or
        `filter.clear` that was applied, and reports the resulting totals.
      required:
        - type
        - filters
        - added
        - removed
      properties:
        type:
          type: string
          enum:
            - filter.updated
        filters:
          $ref: '#/components/schemas/TransactionStreamFilterCounts'
        added:
          allOf:
            - $ref: '#/components/schemas/TransactionStreamFilterCounts'
          description: >
            Net growth of each set, never negative. A `filter.set` that swaps
            one wallet for another reports zero added and zero removed, so this
            is not a list of the values applied.
        removed:
          allOf:
            - $ref: '#/components/schemas/TransactionStreamFilterCounts'
          description: Net shrinkage of each set, never negative.
      example:
        type: filter.updated
        filters:
          wallets: 2
          condition_ids: 0
          token_ids: 1
        added:
          wallets: 1
          condition_ids: 0
          token_ids: 1
        removed:
          wallets: 0
          condition_ids: 0
          token_ids: 0
    TransactionStreamFilterRejected:
      type: object
      description: |
        A filter command was refused and nothing was applied: a batch is
        all-or-nothing, so the client and server never disagree about what is
        subscribed. Retry the corrected batch.
      required:
        - type
        - code
        - message
      properties:
        type:
          type: string
          enum:
            - filter.rejected
        code:
          type: string
          enum:
            - invalid_filter
            - filter_limit_reached
          description: |
            `invalid_filter` means one or more entries were malformed, or a
            `filter.clear` named an unknown `target`. `filter_limit_reached`
            means the command would have exceeded this connection's standing
            cap, reported as `limits` on `welcome`.
        message:
          type: string
          description: Human-readable explanation. Not a stable contract.
        rejected:
          type: array
          description: >
            The offending entries, present on a validation failure and absent
            when the whole command was refused for exceeding a cap.
          items:
            $ref: '#/components/schemas/TransactionStreamFilterRejection'
      example:
        type: filter.rejected
        code: invalid_filter
        message: no changes were applied
        rejected:
          - value: polymarket-btc-up-or-down
            reason: >-
              market slugs are not supported; use a condition id or CLOB token
              id
    TransactionStreamFilterSnapshot:
      type: object
      description: >
        The reply to `filter.list`. Counts always; the full contents only when
        the request set `include_values: true`.
      required:
        - type
        - filters
      properties:
        type:
          type: string
          enum:
            - filter.snapshot
        sequence:
          type: integer
          format: int64
          description: |
            Absent when the server has not decoded any upstream message yet.
        filters:
          $ref: '#/components/schemas/TransactionStreamFilterCounts'
        values:
          $ref: '#/components/schemas/TransactionStreamFilterValues'
      example:
        type: filter.snapshot
        sequence: 918505
        filters:
          wallets: 1
          condition_ids: 1
          token_ids: 0
        values:
          wallets:
            - '0x674887d1ac838099a48b629dff53f25b7b87ee08'
          condition_ids:
            - '0xb4386b7dacda0f3148be799de8d992e1f3cb3646ecb42b6c09485ed7d6feffc7'
          token_ids: []
          truncated: false
    TransactionStreamError:
      type: object
      description: >
        A frame could not be handled. Non-fatal: the socket stays open and the
        filter set is untouched. Fatal conditions close the socket with a
        WebSocket close code instead, and a refused filter command reports
        itself as `filter.rejected` rather than here.
      required:
        - type
        - code
        - message
      properties:
        type:
          type: string
          enum:
            - error
        code:
          type: string
          enum:
            - invalid_message
            - unsupported_message
            - too_many_filter_commands
          description: |
            `invalid_message` means the frame was not a single text-frame
            JSON object, or carried a key this endpoint does not accept.
            `unsupported_message` means `action` was not one of the six
            documented commands. `too_many_filter_commands` means the
            20-per-second command budget was exceeded; the frame was
            discarded, so send it again after slowing down.
        message:
          type: string
          description: Human-readable explanation. Not a stable contract.
      example:
        type: error
        code: unsupported_message
        message: >-
          action must be filter.add, filter.remove, filter.set, filter.clear,
          filter.list or ping
    TransactionStreamPong:
      type: object
      description: >
        The reply to `{"action": "ping"}`. It carries nothing else — use
        `heartbeat` if you want server time or feed health.
      required:
        - type
      properties:
        type:
          type: string
          enum:
            - pong
      example:
        type: pong
    APIError:
      type: object
      additionalProperties: false
      required:
        - code
        - message
      properties:
        code:
          type: string
          description: >
            Stable machine-readable error code. Branch on this rather than on

            `message`, which may be reworded at any time.


            | Code | Status | Meaning |

            | --- | --- | --- |

            | `invalid_request` | 400 | A parameter is missing, malformed, or
            out of range. |

            | `unauthorized` | 401 | The API key is missing, unknown, or
            revoked. |

            | `cors_origin_denied` | 403 | The browser origin is not on the
            deployment's allowlist. |

            | `not_found` | 404 | The requested resource does not exist. |

            | `profile_not_found` | 404 | The `user` value did not resolve to a
            known profile. |

            | `method_not_allowed` | 405 | The path exists but not for this HTTP
            method. |

            | `rate_limit_exceeded` | 429 | A sliding-window rate limit was
            exceeded; honor `Retry-After`. |

            | `stream_limit_reached` | 429 | This API key reached its concurrent
            allowance for the stream; close an existing connection instead of
            retrying. |

            | `internal_error` | 500 | Unexpected server-side failure. |

            | `service_unavailable` | 503 | A required backend is not configured
            or reachable. |

            | `temporarily_unavailable` | 503 | A backend is briefly degraded;
            retry after a short pause. |
          example: invalid_request
        message:
          type: string
          description: Human-readable error description. Not a stable contract.
          example: user is required
        request_id:
          type: string
          description: |
            Correlation ID for support and log lookup, mirroring the
            `X-Request-ID` response header.
          example: 01f6c90f31d24db3a25c7dba6ca071ee
    TransactionStreamFilterCounts:
      type: object
      description: >
        Sizes of a connection's filter sets. Counts rather than values: a client
        may hold tens of thousands of entries, and an acknowledgement should not
        echo them all back.
      required:
        - wallets
        - condition_ids
        - token_ids
      properties:
        wallets:
          type: integer
        condition_ids:
          type: integer
        token_ids:
          type: integer
      example:
        wallets: 2
        condition_ids: 0
        token_ids: 1
    TransactionStreamLimits:
      type: object
      description: >
        The caps this connection works within, reported on `welcome` so a client
        can batch correctly instead of discovering them by rejection.
      required:
        - max_wallets
        - max_markets
        - max_filter_batch
      properties:
        max_wallets:
          type: integer
          description: Wallet selectors this connection may hold in total.
        max_markets:
          type: integer
          description: >
            Market selectors this connection may hold in total, counting
            condition ids and token ids together.
        max_filter_batch:
          type: integer
          description: Entries accepted in one filter command.
      example:
        max_wallets: 25000
        max_markets: 25000
        max_filter_batch: 5000
    TransactionStreamSourceHealth:
      type: object
      description: Upstream feed health, on welcome and heartbeat frames.
      required:
        - connected
        - dropped_total
      properties:
        connected:
          type: boolean
          description: >
            False when the upstream publisher has gone quiet for longer than the
            staleness window, even if Redis itself is reachable.
        last_message_at:
          type: string
          format: date-time
          description: >
            When the last upstream message arrived. Absent if none has arrived
            since the server started.
        dropped_total:
          type: integer
          format: int64
          description: >
            Rows the server received and discarded because it was behind. This
            is loss no filter caused and no client can otherwise detect.
      example:
        connected: true
        last_message_at: '2026-08-17T12:00:00.031000000Z'
        dropped_total: 0
    TransactionStreamRowCommon:
      type: object
      description: |
        Fields carried by every `trade`, `activity` and `conversion` frame.
        The decoded upstream row is forwarded whole with `type` and
        `sequence` added in front, so fields beyond those documented here
        may appear; treat them as forward-compatible additions.
      required:
        - sequence
        - v
        - stream
        - status
        - tx_hash
        - tx_row_index
        - tx_row_count
        - partial
        - missing
        - published_at
        - log_index
        - user_address
        - contract_version
      properties:
        sequence:
          type: integer
          format: int64
          description: >
            Server-global ordinal over every decoded row, assigned before
            filtering. Useful for ordering, not for gap detection.
        v:
          type: integer
          description: >
            Upstream row schema version, currently `2`. A frame with an
            unrecognized version is never forwarded.
          example: 2
        stream:
          type: string
          enum:
            - trades
            - activities
            - conversions
        status:
          type: string
          enum:
            - confirmed
            - pending
          description: >
            The only field a client must branch on. A pending trade has no block
            yet: `block_number` and `log_index` are `0`, `block_hash` and
            `block_timestamp` are `null`, and it may never land.
        tx_hash:
          type: string
        block_number:
          type: integer
          format: int64
          description: Zero on a pending trade, which has no block.
        block_hash:
          type: string
          nullable: true
        block_timestamp:
          type: integer
          format: int64
          nullable: true
          description: Block time in whole Unix seconds. Null on a pending trade.
        tx_row_index:
          type: integer
          description: 1-based position of this row within its transaction.
        tx_row_count:
          type: integer
          description: >
            Rows in the transaction before filtering, so a filtered client
            legitimately sees row 2 of 13.
        partial:
          type: boolean
          description: True when `missing` is non-empty.
        missing:
          type: array
          items:
            type: string
          description: >
            Names of fields that read as unknown rather than zero. `token_id`
            appears here when the market has not been ingested yet.
        published_at:
          type: number
          format: double
          description: >
            Publisher wall clock at send, in Unix seconds with a fractional
            part. Useful for measuring feed latency, not for ordering.
        log_index:
          type: integer
          description: Zero on a pending trade, which has no log position.
        user_address:
          type: string
          description: >
            The row subject, lowercased. This is the address the `wallet` filter
            matches.
        token_id:
          type: string
          nullable: true
          description: >
            CLOB token id, as a decimal string — the id the Polymarket API
            returns. Null, with `token_id` listed in `missing`, when the market
            has not been ingested yet.
        canonical_token_id:
          type: string
          nullable: true
          description: >
            Internal USDC.e position id the warehouse aggregates on. Equal to
            `token_id` on a binary market, different on a neg-risk one. Null on
            a pending trade, and `"0"` on a conversion's USDC leg.
        condition_id:
          type: string
          nullable: true
          description: Null when the market has not been ingested yet.
        contract_version:
          type: integer
          description: On-chain contract generation the row was decoded from.
    TransactionStreamFilterRejection:
      type: object
      description: One entry a filter command refused, and why.
      required:
        - value
        - reason
      properties:
        value:
          type: string
          description: >
            The offending entry, verbatim. Empty when the whole batch was
            rejected for its size rather than for one entry.
        reason:
          type: string
          description: >
            Human-readable explanation. Not a stable contract; branch on the
            frame's `code` instead.
      example:
        value: polymarket-btc-up-or-down
        reason: market slugs are not supported; use a condition id or CLOB token id
    TransactionStreamFilterValues:
      type: object
      description: >
        The filter set's contents, returned only when `filter.list` asked for
        them with `include_values: true`. Each list is sorted and capped at
        1,000 entries.
      required:
        - wallets
        - condition_ids
        - token_ids
        - truncated
      properties:
        wallets:
          type: array
          items:
            type: string
        condition_ids:
          type: array
          items:
            type: string
        token_ids:
          type: array
          items:
            type: string
        truncated:
          type: boolean
          description: True when any of the three lists was cut short by the cap.
  headers:
    RequestID:
      description: Correlation ID supplied by the client or generated by the server.
      schema:
        type: string
    APIVersion:
      description: API version that handled this request.
      schema:
        type: string
        enum:
          - v1
    RateLimitLimit:
      description: Request limit for the currently most restrictive policy tier.
      schema:
        type: integer
        minimum: 1
    RateLimitRemaining:
      description: Requests remaining in the currently most restrictive policy tier.
      schema:
        type: integer
        minimum: 0
    RateLimitReset:
      description: Whole seconds until capacity returns in the reported policy tier.
      schema:
        type: integer
        minimum: 0
  responses:
    Error:
      description: The request could not be completed.
      headers:
        X-Request-ID:
          $ref: '#/components/headers/RequestID'
      content:
        application/json:
          schema:
            $ref: '#/components/schemas/ErrorResponse'
  securitySchemes:
    APIKey:
      type: apiKey
      in: header
      name: Authorization
      description: Raw database-backed API key.
    APIKeyQuery:
      type: apiKey
      in: query
      name: api_key
      description: >
        Raw API key supplied as a query parameter. Accepted only on stream
        endpoints, because browsers cannot set request headers on a WebSocket
        handshake. The value is redacted from access logs and usage records.
        Prefer the Authorization header wherever headers can be set.

````

This documentation is built and hosted on [Mintlify](https://mintlify.com), a developer documentation platform.