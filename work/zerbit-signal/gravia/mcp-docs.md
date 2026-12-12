> ## Documentation Index
> Fetch the complete documentation index at: https://docs.gravia.trade/llms.txt
> Use this file to discover all available pages before exploring further.

# Gravia for Claude and assistant

Gravia's connector gives AI assistants access to public Polymarket data. You can ask Claude or assistant about top wallets, a wallet's statistics, positions and recent activity, and prediction markets on any topic, and the assistant looks up the answer through Gravia. The assistant interprets the results with your own Claude or assistant model, and Gravia's AI isn't involved.

The connector is **read-only** and needs **no Gravia account**.

| | |
| - | - |
| Server URL | `https://gravia.trade/mcp` |
| Transport | Streamable HTTP |
| Authentication | None |
| Access | Read-only, public data |
| Works in | Claude (web, desktop, mobile, Claude Code) and assistant |

***

## What you can do

* **Find top wallets:** rank Polymarket wallets by profit or ROI over a recent time window.
* **Look up a wallet:** see a public wallet's lifetime statistics and the market categories it has been active in recently.
* **Review positions:** list a wallet's open or closed positions, one page at a time.
* **See recent activity:** get a wallet's most recent public trades and other activity.
* **Search markets:** find prediction markets on a topic and check each one's exact question, status and Yes/No prices.

## What it does not do

The connector only reads public data. It **cannot**:

* access your private Gravia portfolio or saved copy-trading settings
* place, change or cancel trades, or move funds
* run backtests or simulate copy-trading returns
* call the Gravia Ask agent

For those features, use [gravia.trade](https://gravia.trade) directly. The connector never asks for wallet keys, seed phrases or passwords. If anything claiming to be Gravia asks for them, don't share them.

***

## Set up in Claude

### From the Connectors Directory

1. In Claude, open **Customize → Connectors** and browse the directory.
2. Search for **Gravia** and click **Connect**.

No sign-in is needed, so the connector is ready as soon as you've added it.

### As a custom connector

If Gravia isn't in the directory for you yet, add it by URL:

1. In Claude, open **Customize → Connectors**.
2. Choose **Add custom connector**.
3. Enter the name `Gravia` and the URL `https://gravia.trade/mcp`.
4. Leave the OAuth fields empty and click **Add**.

On Team and Enterprise plans, an Owner adds the connector for the organization, and members can then turn it on.

### Claude Code

```bash theme={"system"}
claude mcp add --transport http gravia https://gravia.trade/mcp
```

***

## Set up in assistant

### From the assistant app directory

1. In assistant, open **Plugins** (formerly Apps).
2. Search for **Gravia** and add it.

No sign-in is needed.

### As a custom MCP server

If Gravia isn't listed for you yet, add it by URL:

1. In assistant, open **Plugins**.
2. Select the **+** button, then **Add custom MCP server**.
3. Enter the name `Gravia` and the URL `https://gravia.trade/mcp`, and set authentication to **None**.
4. Review the warning and confirm.

Custom MCP servers depend on your plan and, for Business, Enterprise and Edu workspaces, on your admin's settings. Some setups also require **Developer mode**. If you don't see the option, see OpenAI's guide to [connecting custom MCP servers](https://help.openai.com/articles/12584461).

### Using it in a chat

Mention Gravia or Polymarket in your request, or choose Gravia from the composer's tools menu, so assistant knows to use it.

***

## Example prompts

* "Show the top five Polymarket wallets by profit over the last 30 days."
* "Summarize the lifetime statistics for wallet 0x2c335066fe58fe9237c3d3dc7b275c2a034a0563 and its activity categories over the last 7 days."
* "Show the three largest open positions for wallet 0x2c33…0563. Are there more?" Then follow up with "Show the next page."
* "What are the three most recent public activities for that wallet?"
* "Find Bitcoin prediction markets and explain their current odds."

***

## Tools

All tools are read-only, and both Claude and assistant see the same six. The assistant chooses which ones to call based on your request.

| Tool | What it does | Main inputs |
| - | - | - |
| `get_top_traders` | Ranks wallets over a recent time window. | `window` (for example `30d`), `order_by` (for example `pnl`), `limit` |
| `get_wallet_overview` | Shows a wallet's lifetime statistics and the market categories it was recently active in. | `wallet`, `category_window_days` |
| `get_wallet_positions` | Lists a wallet's positions, one page at a time. | `wallet`, `status` (for example `open`), `limit`, `offset` |
| `get_wallet_activity` | Lists a wallet's most recent public activity. | `wallet`, `limit` |
| `search_markets` | Searches for markets and events by topic. | `query`, `limit` (up to 20) |
| `get_market` | Shows details for one market, including its question, status and prices. | `slug` (from `search_markets`) |

### Pagination

`get_wallet_positions` returns one page at a time and says whether more pages exist (`has_more`). If you ask for the next page, the assistant requests the next `offset`. Totals from a single page cover only that page, not the whole portfolio.

***

## How to read the data

* **Public data only.** Everything comes from public Polymarket data. A wallet address isn't linked to a person's identity, and Gravia doesn't try to link it.
* **Data may be cached or incomplete.** Results can lag the live market. The retrieval time in a response is when Gravia fetched the data, not when the source last changed.
* **Prices are indications.** Market prices show what was available when the data was fetched. You may not be able to trade at that price.
* **Time windows matter.** Leaderboards and category stats cover the window you ask for. Lifetime figures are reported separately.
* **Missing values stay missing.** If a field isn't available, Gravia leaves it out and doesn't estimate it.
* **Not financial advice.** A wallet's rank or past profit doesn't mean it's suitable to copy or that it will profit in the future.

***

## Privacy

Gravia only needs the parameters of each request, such as a wallet address, search term or time window, to answer it. The connector doesn't read your Claude or assistant conversations, memory or files, and it doesn't require an account.

Gravia's data handling is covered by the [Gravia Privacy Policy](https://gravia.trade/privacy) and the [Terms of Service](https://gravia.trade/terms).

***

## Troubleshooting

**The assistant doesn't use Gravia.** In Claude, check that the connector is turned on for the conversation. In assistant, select Gravia in the composer's tools menu. Then mention Gravia or Polymarket in your request.

**Can't add a custom server in assistant.** Your plan or workspace admin may not allow custom MCP servers. Ask your admin, or wait for the directory listing.

**"No results" for a market.** Try a broader search term, or name the event instead of a specific outcome.

**Numbers differ from Polymarket's site.** Results can be cached. Check the retrieval time in the response, or ask again later.

**An invalid wallet address error.** Wallet addresses are 42 characters long and start with `0x`. Paste the full address instead of a shortened one.

***

## Support

* Discord: [discord.gg/gravia](https://discord.gg/gravia)
* Website: [gravia.trade](https://gravia.trade)

## Changelog

**0.1.2:** First production release, with six anonymous, read-only Polymarket data tools and request limits.


This documentation is built and hosted on [Mintlify](https://mintlify.com), a developer documentation platform.