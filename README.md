# TradingFew

TradingFew is an open-source charting project for marking up and revisiting market charts. It aims to keep drawings editable and portable, with local storage and no fixed drawing quota.

## Run the browser prototype

Use Node.js 22.18 or later.

```sh
npm ci
npm run dev
```

Open the localhost address printed by Vite. Choose BTCUSDT or XAUUSD in the watchlist. The candles and prices are synthetic. Select a drawing tool and click its anchor points on the chart. Use the Drawings panel to change the label, style, or anchor values, or drag an active drawing's anchor on the chart.

The browser saves the layout, selected symbol, each chart's timeframe, drawings, and indicator settings. Export a JSON backup to keep a portable copy. Restore validates the entire file before replacing the current workspace.

The indicator plots four configurable SMMAs using OHLC4. Daily and Weekly use fixed candle intervals, and Chart follows the active chart interval. Smoothing averages the last X completed daily samples of each calculated line, using the latest completed weekly value when the calculation is weekly. Zero disables the extra pass. The first and second lengths cross as a pair, and so do the third and fourth. Markers use completed values on the displayed interval.

Run `npm run check` for type and feasibility checks and `npm run build` for the production bundle. The first prototype uses synthetic market data. TradingView drawing migration and headline feeds are still under evaluation.

On the maintainer's Windows setup, keep the dev server running on port 5173 and run `npm run check:browser` in a second terminal. The test starts the shared Playwright MCP CLI in TradingFew's directory with isolated headless Chrome profiles. It writes the synthetic backups and screenshot to `.playwright-mcp/`. Set `TRADINGFEW_PLAYWRIGHT_CLI` to the location of the pinned CLI if it is installed outside the shared tools directory.

## Contributing

Open an issue with the chart workflow you want to improve, the instrument and timeframe needed to reproduce it, and what you expect to see. Use public symbols and synthetic examples. Discuss substantial changes before opening a pull request.

## License

[MIT](LICENSE)

The chart uses TradingView Lightweight Charts™, distributed under Apache-2.0. [Upstream license and attribution](https://github.com/tradingview/lightweight-charts#license)
