# TradingFew

TradingFew is a local charting workspace for marking up Bitcoin and gold charts. Drawings stay editable when you change timeframes, reopen a layout, or restore a backup. The app includes a watchlist, eight chart intervals, and four configurable smoothed moving averages.

## Run the browser pilot

Install Node.js 22.18 or later, then run these commands from the project directory.

```sh
npm ci
npm run dev
```

Open [TradingFew on localhost](http://127.0.0.1:5173/). Pick **BTCUSDT** or **XAUUSD** for an offline demo, or **BINANCE:BTCUSDT** for Binance Spot. Use **Refresh Binance** to pull a new snapshot. [Node.js downloads](https://nodejs.org/en/download)

If the operating system blocks port 5173, run `npm run dev -- --port 15173` and open [TradingFew on port 15173](http://127.0.0.1:15173/). The browser keeps layouts separate for each host and port. Return to the original address to see earlier saves, or use **Export backup** and **Restore → Open as new layout** to move a layout between addresses.

For **TWELVEDATA:XAUUSD**, use a Twelve Data API key with commodity market data and personal display access. Add the following line to the gitignored `.env.local` file, replace the placeholder with your key, and restart Vite. Select the watchlist row to open the weekly chart. Vite reads the key on the server and sends it to Twelve Data. [Twelve Data plans](https://twelvedata.com/pricing)

```dotenv
TWELVE_DATA_API_KEY=your_key_here
```

## Charts and layouts

Choose a symbol and timeframe in the top bar. The watchlist includes the source for each symbol so you can distinguish demo candles from provider data. On desktop, move the crosshair to read a candle’s open, high, low and close. Move off the chart to see the last candle again. The quote and its timestamp stay separate from the crosshair readout.

The left toolbar holds the drawing tools and **Reset view**. The right edge has shortcuts to the watchlist, drawing list, indicator settings and headlines. Use the top-right button to hide or reopen the panel. On narrow screens the panel sits below the chart. The bottom bar shows save feedback and drawing placement progress. Press **Esc** or choose **Cancel** to stop placing a drawing.

The bottom range buttons zoom within loaded history, ending at the last available candle. They keep the selected interval and make no provider requests. For example, **1D** at the bottom of a daily chart shows one candle. For an intraday view, select a shorter interval above the chart first. **YTD** starts in January of the last candle’s UTC year. **All** fits the loaded candles.

Choose **Rename layout…** from the layout list or use the pencil button. Press **Enter** to save the name or **Esc** to cancel. Click the color-coded **SMMA** legend to jump to the moving-average settings. Its lengths, timeframe and smoothing reflect the last applied settings.

- **Timeframes** include 1m, 5m, 30m, 1h, 3h, 4h, 1D, and 1W. Provider charts and indicators use completed candles. The 3h chart combines three consecutive hourly candles on UTC boundaries. Intraday history is bounded.
- **Drawing tools** include price zones, horizontal levels, trend lines, Fibonacci retracements, and parallel channels. Choose a tool and click its anchor points. Use the Drawings panel for exact times, prices, labels, and styles, or drag an active drawing’s anchor on the chart.
- **Fibonacci retracements** run from 0 at the first anchor to 1 at the second. The chart pairs each ratio with a price and hides overlapping labels. Select the drawing and expand **Saved retracement levels** for all seven prices. The channel’s dashed midpoint follows its two outer lines. Anchors between candles retain their position when switching intervals.
- **Layouts** save the selected symbol, each symbol’s chart timeframe and drawings, and indicator settings in the browser. Use **New layout** to start a blank workspace. **Export backup** saves the active layout as version 1 JSON. Back up each layout individually.
- **Moving averages** default to 20, 50, 100, and 200 periods and use the mean of open, high, low, and close. Chart follows the active interval. Daily and Weekly use fixed intervals. Optional smoothing averages the most recent completed daily samples of each line. Crossover markers pair lines 1 and 2, and lines 3 and 4.

### When a moving average is missing

A dotted underline and **!** in the SMMA legend flag a line with fewer than two plotted values. Select the legend to see which lengths need more completed candles or daily samples. Hover over a length to inspect its counts. The first daily sample must be at or after the initial SMMA calculation. A weekend with no daily candles adds no samples. The app keeps the full smoothing period and never fills missing history with a forming bar.

**Apply** recalculates from loaded data. For Chart mode on an intraday Binance chart, use **Refresh Binance** after increasing smoothing. Opening or refreshing checks whether earlier bars are needed and can request up to 16 intraday pages of 1,000 rows each. Very long periods may exceed that window. Daily or Weekly mode changes the calculation timeframe while leaving the chart interval alone. Twelve Data uses at most one page of 5,000 rows per interval and a separate quote request. [Binance candles](https://developers.binance.com/en/docs/catalog/core-trading-spot-trading/api/rest-api/market#klinecandlestick-data) · [Twelve Data historical requests](https://support.twelvedata.com/en/articles/5656039-how-to-get-historical-prices)

### Keeping your place

Pan back to study older candles. Refresh keeps the same historical window, manual price scale and drawing edits. When the latest candle is in view, new bars advance the chart. **Reset view** returns to the recent candles with automatic price scaling. If the provider drops older history, TradingFew shows the nearest available candles.

Switching layouts, symbols or timeframes remembers the view, selected drawing, pending fields and unfinished placement for each chart in this tab. Changing a drawing elsewhere invalidates its older draft. Use **Save drawing** before reloading or closing the tab. Backups contain saved drawings only.

Provider charts show the quote time separately from the last completed candle’s close, both in UTC. The watchlist marks failed refreshes and flags quotes at least 15 minutes old, including during market closures. Age is checked locally every 30 seconds. Refreshing prices remains manual while you stay on the same chart. After a failed request, previously loaded candles remain available in the tab.

## Protecting your layouts

**Restore** validates a backup and defaults to **Open as new layout**. Choose **Replace active layout** only when you want to discard its previous contents. If you edit the layout while the file is being read, choose the file again. Each backup can contain up to 4,000,000 bytes. Browser storage for all layouts can fill up sooner.

TradingFew checks the saved collection under a browser lock before writing. Layouts stay in local storage. A revision number in IndexedDB helps detect competing edits when another tab’s updates are slow to arrive. Reload older tabs after upgrading so they use the same protection. If autosave pauses, your edits stay in the current tab. **Export this layout** includes pending changes. Export each edited layout before closing the tab or discarding changes.

| What happened | What to do |
| --- | --- |
| Another tab saved first | **Save as copy** keeps the newer collection and adds separate copies of your edited layouts. **Reload saved layouts** discards your unsaved changes after confirmation. |
| Damaged or unsupported local data | **Download original data** preserves the raw collection for recovery. This file differs from an individual layout backup. Review the readable layouts before confirming replacement. With no readable layouts, you can import a backup before starting a new collection. |
| A write failed | Export pending changes, check available space and permissions, then use **Retry save**. |
| Storage or browser locks are unavailable | Keep local JSON backups. Reopen on localhost in a browser with local storage, IndexedDB and Web Locks enabled before relying on autosave. |

## Data sources

| Watchlist | Data and access | Sources |
| --- | --- | --- |
| `BTCUSDT`, `XAUUSD` | Synthetic demo candles and quotes. The Bitcoin demo includes sample headlines generated in the project. | [Demo generator and headlines](src/market.ts) |
| `BINANCE:BTCUSDT` | Binance Spot Bitcoin/USDT. The browser requests public candles, exchange time, and the latest returned trade directly from the market-data API. The quote shows its UTC timestamp. | [Market-data API](https://github.com/binance/binance-spot-api-docs/blob/master/faqs/market_data_only.md) · [Data terms](https://www.binance.com/en/about-legal/terms-market-data) |
| `TWELVEDATA:XAUUSD` | Twelve Data’s aggregate Gold Spot / US Dollar series. The local server requests completed candles and a timestamped minute quote. The connector checks that the account response includes weekly candles back to January 2014. | [Instrument](https://twelvedata.com/markets/300755/commodity/xau-usd) · [2014 weekly history](https://twelvedata.com/markets/300755/commodity/xau-usd/historical-data?start_date=2014-01-01&end_date=2014-12-31&interval=1week) · [API](https://twelvedata.com/docs/market-data/time-series) · [Data terms](https://twelvedata.com/terms) |

Gold uses the exchange time zone reported with the daily and weekly series. The connector requires every Monday opening date from January 6, 2014 through the latest week whose next exchange-local Monday has begun. This conservative calendar cutoff keeps developing weeks out of the indicator. A missing week, unknown time zone or unexpected weekly calendar blocks that snapshot. Account access, actual session boundaries and quote delay still need verification against a live entitled response. [Twelve Data time series](https://twelvedata.com/docs/market-data/time-series)

Provider prices stay in memory while the app runs. Layout backups contain workspace settings and drawings. Only the demo Bitcoin chart displays synthetic headlines.

The **Headlines** panel links to the selected market’s news on TradingView in a new tab. Bitcoin opens [Binance BTCUSDT](https://www.tradingview.com/symbols/BTCUSDT/news/?exchange=BINANCE). Gold opens [FOREX.com XAUUSD](https://www.tradingview.com/symbols/XAUUSD/news/?exchange=FOREXCOM), including when the chart source is Twelve Data. TradingFew does not fetch or store external headlines.

## Packages and tools

| Package or tool | Version | Role | Project |
| --- | --- | --- | --- |
| `lightweight-charts` | 5.3.0 | Candlestick and indicator rendering | [TradingView Lightweight Charts™](https://github.com/tradingview/lightweight-charts) |
| `fancy-canvas` | 2.1.0 | Canvas rendering dependency of Lightweight Charts | [Fancy Canvas](https://github.com/tradingview/fancy-canvas) |
| `typescript` | 5.9.3 | Source language and type checking | [TypeScript](https://github.com/microsoft/TypeScript) |
| `vite` | 8.4.1 | Local server, preview, and production build | [Vite](https://vite.dev/) |
| Node.js and npm | Node.js 22.18+ | Runtime, package installation, and built-in test runner | [Node.js](https://nodejs.org/) · [npm](https://docs.npmjs.com/cli/) |
| `@playwright/mcp` and Chrome | Playwright MCP 0.0.83 | Optional browser tests in isolated, headless Chrome profiles | [Playwright MCP](https://github.com/microsoft/playwright-mcp) · [Chrome](https://www.google.com/chrome/) |

The package manifest lists direct npm dependencies. The lockfile records the full dependency tree, including build tools and platform-specific packages. The production build writes bundled dependency notices to `dist/third-party-licenses.md`. [Package manifest](package.json) · [Lockfile](package-lock.json)

## Development

```sh
npm run check
npm run build
npm run preview
```

`check` runs the TypeScript and model tests. `build` writes to `dist/`. `preview` serves the build locally.

For browser tests, keep `npm run dev` running. With Chrome and Playwright MCP installed, point `TRADINGFEW_PLAYWRIGHT_CLI` to the `@playwright/mcp` package’s `cli.js` and run `npm run check:browser` in a second terminal. If you changed the port, set `TRADINGFEW_TEST_PORT` to the same number in the second terminal first. The suite checks two-tab edits, damaged storage, backup recovery, chart interactions, quote updates and news destinations. It mocks both provider APIs with synthetic data and writes screenshots and backups to the ignored `.playwright-mcp/` directory.

The repository also includes an optional Pine indicator for DegenView and a fixture that compares its moving averages against the browser implementation. [DegenView indicator and parity check](tools/degenview/README.md)

## Contributing

In an issue, describe the chart workflow, the symbol and timeframe, and the behavior you expect. Use public symbols and synthetic examples. Discuss substantial changes before opening a pull request.

## License

TradingFew code is MIT-licensed. TradingView Lightweight Charts™ is distributed under Apache-2.0. Market data use is governed by each provider’s terms in the data sources table. [TradingFew license](LICENSE) · [Lightweight Charts license and attribution](https://github.com/tradingview/lightweight-charts#license)
