# DegenView moving-average candidate

The original [Pine v6 indicator](tradingfew-averages.pine) supports the pilot's 1D and 1W charts. It plots four editable OHLC4 SMMAs, defaults to 20, 50, 100, and 200, and marks crossovers for slots 1/2 and 3/4 on completed displayed bars. Chart uses the current chart interval. Daily and Weekly use fixed calculation intervals.

The optional smoothing setting averages the last X completed daily samples of each calculated line. A daily close receives the latest weekly value available at that close. The weekly view samples the smoothed daily series at the weekly close. Zero turns off the extra pass.

Run the parity fixture from the TradingFew root with Node.js 22.18 or later.

```sh
node tools/degenview/parity.mjs
```

The fixture models the Pine candidate's alignment paths and compares values and markers against the browser implementation. It covers synthetic Bitcoin and gold candles, shorter weeks with missing daily sessions, both chart intervals, all three modes, and multiple length and smoothing settings. DegenView compilation and runtime behavior are separate checks.

In an isolated DegenView test session, open Pine Studio, create a script, paste the file, and check Problems and the compile status. Add the script to a 1D and a 1W chart. Try all three modes with smoothing off and at five days. Compare completed-bar values and crossover dates using the same candle feed, history start, and session boundaries. In Weekly mode on a daily chart, check the last daily close before the weekly close and the first daily close at or after it. Also inspect a forming bar for premature markers. [Pine Studio](https://docs.degenview.app/pine/writing-scripts) · [DegenView Pine support](https://docs.degenview.app/pine/language)
