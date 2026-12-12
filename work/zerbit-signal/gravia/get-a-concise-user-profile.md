> ## Documentation Index
> Fetch the complete documentation index at: https://docs.gravia.trade/llms.txt
> Use this file to discover all available pages before exploring further.

# Get a concise user profile

> Resolves a wallet address or Polymarket username and returns a
lightweight current profile. Expensive history, analytics, category,
and rewards sections are loaded only when named in `include`.




## OpenAPI

````yaml https://data.gravia.trade/ get /api/v1/users/profile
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
  /api/v1/users/profile:
    get:
      tags:
        - Users
      summary: Get a concise user profile
      description: |
        Resolves a wallet address or Polymarket username and returns a
        lightweight current profile. Expensive history, analytics, category,
        and rewards sections are loaded only when named in `include`.
      operationId: getUserProfile
      parameters:
        - name: user
          in: query
          required: true
          description: A 20-byte 0x wallet address, @username, or bare Polymarket username.
          schema:
            type: string
            minLength: 1
            maxLength: 255
          example: '@bonereaper'
        - name: include
          in: query
          required: false
          description: Comma-separated optional response sections.
          schema:
            type: string
            pattern: >-
              ^(history|analytics|categories|rewards)(,(history|analytics|categories|rewards))*$
          example: history,analytics
        - name: window_days
          in: query
          required: false
          description: >-
            Lookback for history, analytics risk metrics, and rewards. Requires
            a corresponding include.
          schema:
            type: integer
            minimum: 1
            maximum: 365
            default: 90
        - name: bucket_cents
          in: query
          required: false
          description: >-
            Price-bucket width; must divide 100 evenly and requires
            include=analytics.
          schema:
            type: integer
            enum:
              - 1
              - 2
              - 4
              - 5
              - 10
              - 20
              - 25
              - 50
              - 100
            default: 10
      responses:
        '200':
          description: Lightweight profile with any requested optional sections.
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
            Cache-Control:
              description: Short public caching policy controlled by the server.
              schema:
                type: string
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/ProfileResponse'
              examples:
                base:
                  summary: Default lightweight response
                  value:
                    address: '0x00000000000000000000000000000000000000ab'
                    username: alice
                    profile_image_url: https://example.com/alice.png
                    is_human: true
                    first_activity_at: '2025-01-01T12:00:00Z'
                    last_activity_at: '2026-07-13T12:30:00Z'
                    as_of: '2026-07-13T12:34:56Z'
                    summary:
                      realized_pnl_usdc: 1250.25
                      unrealized_pnl_usdc: 30.5
                      total_pnl_usdc: 1280.75
                      market_value_usdc: 875.2
                      volume_usdc: 50000
                      buy_volume_usdc: 26000
                      sell_volume_usdc: 24000
                      positions_count: 42
                      trades_count: 180
                      win_rate: 63.5
                      roi: 0.049
                      fees_usdc: 25.1
        '400':
          $ref: '#/components/responses/Error'
        '401':
          $ref: '#/components/responses/Error'
        '404':
          $ref: '#/components/responses/Error'
        '429':
          $ref: '#/components/responses/RateLimitExceeded'
        '500':
          $ref: '#/components/responses/Error'
components:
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
    RetryAfter:
      description: Whole seconds before the rate-limited request should be retried.
      schema:
        type: integer
        minimum: 1
  schemas:
    ProfileResponse:
      type: object
      additionalProperties: false
      required:
        - address
        - username
        - profile_image_url
        - is_human
        - first_activity_at
        - last_activity_at
        - as_of
        - summary
      properties:
        address:
          type: string
          pattern: ^0x[0-9a-f]{40}$
        username:
          type: string
          nullable: true
        profile_image_url:
          type: string
          format: uri
          nullable: true
        is_human:
          type: boolean
          nullable: true
        first_activity_at:
          type: string
          format: date-time
          nullable: true
        last_activity_at:
          type: string
          format: date-time
          nullable: true
        as_of:
          type: string
          format: date-time
        summary:
          $ref: '#/components/schemas/ProfileSummary'
        history:
          $ref: '#/components/schemas/ProfileHistory'
        analytics:
          $ref: '#/components/schemas/ProfileAnalytics'
        categories:
          $ref: '#/components/schemas/ProfileCategories'
        rewards:
          $ref: '#/components/schemas/ProfileRewards'
    ProfileSummary:
      type: object
      additionalProperties: false
      required:
        - realized_pnl_usdc
        - unrealized_pnl_usdc
        - total_pnl_usdc
        - market_value_usdc
        - volume_usdc
        - buy_volume_usdc
        - sell_volume_usdc
        - positions_count
        - trades_count
        - win_rate
        - roi
        - fees_usdc
      properties:
        realized_pnl_usdc:
          type: number
          format: double
        unrealized_pnl_usdc:
          type: number
          format: double
        total_pnl_usdc:
          type: number
          format: double
        market_value_usdc:
          type: number
          format: double
        volume_usdc:
          type: number
          format: double
        buy_volume_usdc:
          type: number
          format: double
        sell_volume_usdc:
          type: number
          format: double
        positions_count:
          type: integer
          format: int64
          minimum: 0
        trades_count:
          type: integer
          format: int64
          minimum: 0
        win_rate:
          type: number
          format: double
          nullable: true
        roi:
          type: number
          format: double
          nullable: true
        fees_usdc:
          type: number
          format: double
    ProfileHistory:
      type: object
      additionalProperties: false
      required:
        - window_days
        - points
      properties:
        window_days:
          type: integer
          minimum: 1
          maximum: 365
        points:
          type: array
          items:
            $ref: '#/components/schemas/ProfileHistoryPoint'
    ProfileAnalytics:
      type: object
      additionalProperties: false
      required:
        - window_days
        - risk
        - activity
        - price_buckets
        - position_highlights
      properties:
        window_days:
          type: integer
          minimum: 1
          maximum: 365
        risk:
          $ref: '#/components/schemas/ProfileRiskMetrics'
        activity:
          $ref: '#/components/schemas/ProfileActivity'
        price_buckets:
          type: array
          items:
            $ref: '#/components/schemas/ProfilePriceBucket'
        position_highlights:
          $ref: '#/components/schemas/ProfilePositionHighlights'
    ProfileCategories:
      type: object
      additionalProperties: false
      required:
        - items
      properties:
        items:
          type: array
          items:
            $ref: '#/components/schemas/ProfileCategory'
    ProfileRewards:
      type: object
      additionalProperties: false
      required:
        - totals
        - daily
        - maker_rebates
      properties:
        totals:
          $ref: '#/components/schemas/ProfileRewardAmounts'
        daily:
          type: array
          items:
            allOf:
              - type: object
                required:
                  - date
                properties:
                  date:
                    type: string
                    format: date
              - $ref: '#/components/schemas/ProfileRewardAmounts'
        maker_rebates:
          $ref: '#/components/schemas/ProfileMakerRebates'
    ErrorResponse:
      type: object
      additionalProperties: false
      required:
        - error
      properties:
        error:
          $ref: '#/components/schemas/APIError'
    ProfileHistoryPoint:
      type: object
      additionalProperties: false
      required:
        - date
        - realized_pnl_usdc
        - unrealized_pnl_usdc
        - total_pnl_usdc
        - market_value_usdc
        - volume_usdc
        - fees_usdc
      properties:
        date:
          type: string
          format: date
        realized_pnl_usdc:
          type: number
        unrealized_pnl_usdc:
          type: number
        total_pnl_usdc:
          type: number
        market_value_usdc:
          type: number
        volume_usdc:
          type: number
        fees_usdc:
          type: number
    ProfileRiskMetrics:
      type: object
      additionalProperties: false
      required:
        - sharpe_ratio
        - sortino_ratio
        - max_drawdown_usdc
        - pnl_volatility_usdc
        - consistency_score
        - calmar_ratio
      properties:
        sharpe_ratio:
          type: number
          nullable: true
        sortino_ratio:
          type: number
          nullable: true
        max_drawdown_usdc:
          type: number
          nullable: true
        pnl_volatility_usdc:
          type: number
          nullable: true
        consistency_score:
          type: number
          nullable: true
        calmar_ratio:
          type: number
          nullable: true
    ProfileActivity:
      type: object
      additionalProperties: false
      required:
        - typical_active_time_seconds_utc
        - active_time_spread_seconds
      properties:
        typical_active_time_seconds_utc:
          type: number
          nullable: true
        active_time_spread_seconds:
          type: number
          nullable: true
    ProfilePriceBucket:
      type: object
      additionalProperties: false
      required:
        - min_price
        - max_price
        - positions_count
        - volume_usdc
        - pnl_usdc
      properties:
        min_price:
          type: number
          minimum: 0
          maximum: 1
        max_price:
          type: number
          minimum: 0
          maximum: 1
        positions_count:
          type: integer
          format: int64
          minimum: 0
        volume_usdc:
          type: number
        pnl_usdc:
          type: number
    ProfilePositionHighlights:
      type: object
      additionalProperties: false
      required:
        - best_token_id
        - worst_token_id
      properties:
        best_real_token_id:
          $ref: '#/components/schemas/RealTokenID'
        best_token_id:
          type: string
          nullable: true
        worst_real_token_id:
          $ref: '#/components/schemas/RealTokenID'
        worst_token_id:
          type: string
          nullable: true
    ProfileCategory:
      type: object
      additionalProperties: false
      required:
        - slug
        - parent_slug
        - label
        - positions_count
        - open_positions_count
        - closed_positions_count
        - win_rate
        - total_pnl_usdc
        - volume_usdc
        - unique_markets_count
      properties:
        slug:
          type: string
        parent_slug:
          type: string
        label:
          type: string
        positions_count:
          type: integer
          format: int64
        open_positions_count:
          type: integer
          format: int64
        closed_positions_count:
          type: integer
          format: int64
        win_rate:
          type: number
          nullable: true
        total_pnl_usdc:
          type: number
        volume_usdc:
          type: number
        unique_markets_count:
          type: integer
          format: int64
    ProfileRewardAmounts:
      type: object
      required:
        - rebate_usdc
        - liquidity_usdc
        - holding_usdc
        - referral_usdc
        - taker_usdc
      properties:
        rebate_usdc:
          type: number
        liquidity_usdc:
          type: number
        holding_usdc:
          type: number
        referral_usdc:
          type: number
        taker_usdc:
          type: number
    ProfileMakerRebates:
      type: object
      additionalProperties: false
      required:
        - total_usdc
        - days_count
        - markets_count
        - daily
      properties:
        total_usdc:
          type: number
        days_count:
          type: integer
          format: int64
        markets_count:
          type: integer
          format: int64
        daily:
          type: array
          items:
            type: object
            additionalProperties: false
            required:
              - date
              - amount_usdc
              - markets_count
            properties:
              date:
                type: string
                format: date
              amount_usdc:
                type: number
              markets_count:
                type: integer
                format: int64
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
    RealTokenID:
      type: string
      nullable: true
      pattern: ^[0-9]+$
      description: >
        On-chain CTF position ID as a decimal string. Uses USDC.e collateral for
        normal markets and wrapped collateral
        (0x3a3bd7bb9528e159577f7c2e685cc81a765002e2) for NegRisk markets. Null
        when the mapping is missing, ambiguous, or temporarily unavailable. The
        existing token_id and financial values are unchanged; request filters
        retain their existing semantics.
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
    RateLimitExceeded:
      description: The API-key and endpoint sliding-window policy was exceeded.
      headers:
        X-Request-ID:
          $ref: '#/components/headers/RequestID'
        RateLimit-Limit:
          $ref: '#/components/headers/RateLimitLimit'
        RateLimit-Remaining:
          $ref: '#/components/headers/RateLimitRemaining'
        RateLimit-Reset:
          $ref: '#/components/headers/RateLimitReset'
        Retry-After:
          $ref: '#/components/headers/RetryAfter'
      content:
        application/json:
          schema:
            $ref: '#/components/schemas/ErrorResponse'
          example:
            error:
              code: rate_limit_exceeded
              message: rate limit exceeded
              request_id: 01f6c90f31d24db3a25c7dba6ca071ee
  securitySchemes:
    APIKey:
      type: apiKey
      in: header
      name: Authorization
      description: Raw database-backed API key.

````

This documentation is built and hosted on [Mintlify](https://mintlify.com), a developer documentation platform.