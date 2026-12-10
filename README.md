# TradingFew

TradingFew is an open-source charting project for marking up and revisiting market charts. It aims to keep drawings editable and portable, with local storage and no fixed drawing quota.

## Run the browser pilot

Use Node.js 22.18 or later.

```sh
npm ci
npm run dev
```

Open the localhost address printed by Vite and choose **BINANCE:BTCUSDT** in the watchlist for real Binance Spot prices. The app requests public data directly from Binance and shows the latest returned trade and its UTC timestamp. The chart and indicators use completed candles. **Refresh Binance** requests a fresh snapshot. The 3h view combines complete hourly candles on UTC boundaries. Intraday history is bounded. An indicator starts plotting once its calculation and smoothing windows have enough history. [Binance public market API](https://github.com/binance/binance-spot-api-docs/blob/master/faqs/market_data_only.md) · [Binance market-data terms](https://www.binance.com/en/about-legal/terms-market-data)

The **TWELVEDATA:XAUUSD** row opens on 1W. It uses Twelve Data’s aggregate Gold Spot / US Dollar series, and requires an API key with commodity market data and personal display access. Put the key in the gitignored `.env.local` as `TWELVE_DATA_API_KEY` and restart the local Vite server. The server sends the key to Twelve Data and returns completed candles and a timestamped minute quote to the chart. The provider’s public table shows weekly candles back to January 2014. The connector checks that the authorized response includes that history. [Weekly gold history](https://twelvedata.com/markets/300755/commodity/xau-usd/historical-data?start_date=2014-01-01&end_date=2014-12-31&interval=1week) · [Twelve Data plans](https://twelvedata.com/pricing)

The **BTCUSDT** and **XAUUSD** demo rows use synthetic prices. Each provider has its own drawings and chart timeframe. Provider prices stay in memory, and layout backups contain drawing and indicator settings. Real-market news is pending a linked feed.

Chart shortcuts are 1m, 5m, 30m, 1h, 3h, 4h, 1D, and 1W. Demo intraday candles are generated from the same synthetic daily series. Each symbol keeps its chart timeframe. Intraday drawing anchors retain minute precision in UTC when switching timeframe, reopening a layout, or restoring a backup.

Select a drawing tool and click its anchor points on the chart. Use the Drawings panel to edit labels, styles, or anchor values, or drag an active drawing's anchor on the chart.

Use **New layout** to start a blank layout and the layout picker to switch between saved layouts. The browser saves each layout's name, selected symbol, chart timeframes, drawings, and indicator settings. Existing browser saves open as an initial layout. **Export backup** downloads the active layout as a version 1 JSON file. **Restore** validates the entire file before replacing the active layout. Each layout can be backed up individually.

The indicator plots four configurable SMMAs using OHLC4. Daily and Weekly use fixed candle intervals, and Chart follows the active chart interval. Smoothing averages the last X completed daily samples of each calculated line, using the latest completed weekly value when the calculation is weekly. Zero disables the extra pass. The first and second lengths cross as a pair, and so do the third and fourth. Markers use completed values on the displayed interval.

Run `npm run check` for type and feasibility checks and `npm run build` for the production bundle. The browser suite mocks both provider responses with synthetic data. An exact FOREX.com gold feed and public market-data release remain under evaluation.

On the maintainer's Windows setup, keep the dev server running on port 5173 and run `npm run check:browser` in a second terminal. The test starts the shared Playwright MCP CLI in TradingFew's directory with isolated headless Chrome profiles. It writes synthetic backups and screenshots to `.playwright-mcp/` and prints browser automation timings for two drawing-entry exercises. Set `TRADINGFEW_PLAYWRIGHT_CLI` to the location of the pinned CLI if it is installed outside the shared tools directory.

## Contributing

Open an issue with the chart workflow you want to improve, the instrument and timeframe needed to reproduce it, and what you expect to see. Use public symbols and synthetic examples. Discuss substantial changes before opening a pull request.

## License

[MIT](LICENSE)

The chart uses TradingView Lightweight Charts™, distributed under Apache-2.0. [Upstream license and attribution](https://github.com/tradingview/lightweight-charts#license)
