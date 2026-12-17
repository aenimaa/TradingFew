import './style.css';
import { createStudy } from './chart.ts';
import { levelLabel, retracements } from './drawing-geometry.ts';
import type { Viewport } from './viewport.ts';
import { createLayoutControls } from './layout-controls.ts';
import { loadBinance } from './binance.ts';
import { AVERAGE_COLORS, MAX_LENGTH, MAX_SMOOTHING_DAYS, type AverageMode, type AverageSettings, type LineCoverage } from './averages.ts';
import {
  BINANCE_BTC, DAY, HEADLINES, HISTORY, INTERVAL_SECONDS, MARKETS, TWELVE_GOLD, barsFor, candleCloseTime, isInterval, isLiveMarket,
  type Candle, type Interval, type LiveMarket, type Market, type MarketSnapshot,
} from './market.ts';
import {
  addLayout, DRAWING_TYPES, updateActiveLayout, validAnchors,
  type Anchor, type Drawing, type DrawingType, type Workspace,
} from './workspace.ts';

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const chartHost = byId<HTMLDivElement>('chart');
const view = createStudy(chartHost, renderCoverage, renderCandle);
const layoutName = byId<HTMLInputElement>('layout-name');
const savedLayouts = byId<HTMLSelectElement>('saved-layouts');
const objectList = byId<HTMLSelectElement>('object-list');
const averageForm = byId<HTMLFormElement>('averages-form');
const drawingForm = byId<HTMLFormElement>('drawing-form');
const anchorsContainer = byId<HTMLDivElement>('anchors');
const watchlist = byId<HTMLDivElement>('watchlist');
const status = byId<HTMLParagraphElement>('status');
const tools = document.querySelectorAll<HTMLButtonElement>('[data-tool]');
const intervalButtons = document.querySelectorAll<HTMLButtonElement>('[data-interval]');
const currency = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const watchEntries = new Map<Market, { button: HTMLButtonElement; price: HTMLElement; change: HTMLElement; age: HTMLElement }>();
const refreshButton = byId<HTMLButtonElement>('refresh-market');
const onLocalhost = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
const liveLabels = {
  [BINANCE_BTC]: { provider: 'Binance', quote: 'Last Binance trade', sourceId: 'binance' },
  [TWELVE_GOLD]: { provider: 'Twelve Data', quote: 'Latest Twelve Data minute', sourceId: 'twelve-data' },
};

let selected: string | null = null;
let tool: DrawingType | 'select' = 'select';
let draft: Anchor[] = [];
let drag: { pointerId: number; index: number; drawing: Drawing } | null = null;
const liveData: Partial<Record<LiveMarket, MarketSnapshot>> = {};
const liveErrors: Partial<Record<LiveMarket, string>> = {};
let marketRequest: AbortController | null = null;
const sessions = new Map<string, {
  viewport?: Viewport; drawing?: Drawing; fields?: FormData;
  tool: DrawingType | 'select'; draft: Anchor[];
}>();
let openKey = '';
let displayedDrawing: Drawing | undefined;
const clippedView = 'The previous view extends beyond available history. Showing the nearest candles.';

function message(content: string, error = false) {
  status.textContent = content;
  status.dataset.error = String(error);
}

const layouts = createLayoutControls(renderWorkspace, message);
const { persistCatalog, workspace } = layouts;

function persist(next: Workspace, detail: string) {
  return persistCatalog(updateActiveLayout(layouts.catalog, next), detail);
}

const drawings = () => workspace().drawings[workspace().market];
const selectedDrawing = () => drawings().find(drawing => drawing.id === selected);

function updateDrawings(next: Drawing[], detail: string) {
  const active = workspace();
  return persist({ ...active, drawings: { ...active.drawings, [active.market]: next } }, detail);
}

function saveDrawing(drawing: Drawing) {
  const isNew = !drawings().some(item => item.id === drawing.id);
  const next = isNew ? [...drawings(), drawing] : drawings().map(item => item.id === drawing.id ? drawing : item);
  if (!updateDrawings(next, isNew ? 'Drawing added to this symbol.' : 'Drawing changes saved.')) return false;
  selected = drawing.id;
  renderDrawings();
  return true;
}

const historyFor = (market: Market) => isLiveMarket(market) ? liveData[market]?.history ?? null : HISTORY[market];

function quote(market: Market) {
  const bars = historyFor(market)?.daily;
  if (!bars?.length) return null;
  const lastClose = bars[bars.length - 1];
  const live = isLiveMarket(market);
  const displayed = (live ? liveData[market]?.quote : undefined) ?? { price: lastClose.close, timeMs: lastClose.time * 1000 };
  // On a weekend or delayed feed the latest quote may belong to a day that already closed.
  let reference = live ? lastClose : bars[bars.length - 2];
  if (market === TWELVE_GOLD) {
    let index = bars.length - 1;
    while (index >= 0 && (bars[index].closedAt ?? bars[index].time) * 1000 > displayed.timeMs) index--;
    reference = bars[index];
  }
  const change = reference ? 100 * (displayed.price / reference.close - 1) : null;
  return {
    price: currency.format(displayed.price),
    change: change === null ? '' : `${change >= 0 ? '+' : ''}${change.toFixed(2)}%`,
    direction: change === null ? '' : change >= 0 ? 'up' : 'down',
    time: new Date(displayed.timeMs).toISOString(),
    old: live && Date.now() - displayed.timeMs >= 15 * 60_000,
  };
}

function renderCandle(bar?: Candle) {
  const prices = byId('ohlc');
  prices.replaceChildren();
  if (!bar) return;
  prices.dataset.direction = bar.close >= bar.open ? 'up' : 'down';
  for (const key of ['open', 'high', 'low', 'close'] as const) {
    const value = document.createElement('span');
    value.textContent = currency.format(bar[key]);
    prices.append(key[0].toUpperCase(), value);
  }
}

const picker = byId<HTMLSelectElement>('symbol-picker');
picker.addEventListener('change', () => {
  watchEntries.get(picker.value as Market)?.button.click();
  picker.value = workspace().market;
});
for (const market of Object.keys(MARKETS) as Market[]) {
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.market = market;
  button.disabled = isLiveMarket(market) && !onLocalhost;
  const identity = document.createElement('span');
  const symbol = document.createElement('strong');
  const source = document.createElement('small');
  symbol.textContent = market.split(':').at(-1)!;
  const option = new Option(symbol.textContent + ' · ' + MARKETS[market].source, market);
  option.disabled = button.disabled;
  picker.add(option);
  symbol.title = market;
  source.textContent = MARKETS[market].source;
  const age = document.createElement('small');
  age.className = 'quote-age';
  identity.append(symbol, source, age);
  const values = document.createElement('span');
  values.className = 'market-entry';
  const price = document.createElement('span');
  const change = document.createElement('small');
  change.title = isLiveMarket(market) ? 'Change since the daily close preceding the quote' : 'Synthetic daily change';
  values.append(price, change);
  const icon = document.createElement('i');
  icon.className = 'asset';
  icon.setAttribute('aria-hidden', 'true');
  icon.dataset.symbol = symbol.textContent;
  button.append(icon, identity, values);
  button.addEventListener('click', () => {
    const active = workspace();
    if (market === active.market || !persist({ ...active, market }, `Opened ${market}.`)) return;
    openMarket();
  });
  watchlist.append(button);
  watchEntries.set(market, { button, price, change, age });
}

const bitcoinNews = { label: 'Binance · BTCUSDT', url: 'https://www.tradingview.com/symbols/BTCUSDT/news/?exchange=BINANCE' };
const goldNews = { label: 'FOREX.com · XAUUSD', url: 'https://www.tradingview.com/symbols/XAUUSD/news/?exchange=FOREXCOM' };
const newsPages: Record<Market, typeof bitcoinNews> = {
  BTCUSDT: bitcoinNews, [BINANCE_BTC]: bitcoinNews,
  XAUUSD: goldNews, [TWELVE_GOLD]: goldNews,
};

function renderNews(market: Market) {
  const page = newsPages[market];
  byId<HTMLAnchorElement>('market-news').href = page.url;
  byId('news-market').textContent = page.label;
  const container = byId('news');
  byId('news-source').textContent = isLiveMarket(market) ? 'External link' : 'Synthetic';
  const list = isLiveMarket(market) ? [] : HEADLINES[market];
  if (list.length === 0) {
    const empty = document.createElement('p');
    empty.textContent = isLiveMarket(market) ? `No news feed connected for ${market}.` : `No synthetic headlines for ${market}.`;
    container.replaceChildren(empty);
    return;
  }
  const headlines = document.createElement('ul');
  for (const { title, publisher, date } of list) {
    const item = document.createElement('li');
    const headline = document.createElement('p');
    headline.textContent = title;
    const source = document.createElement('div');
    const name = document.createElement('span');
    name.textContent = publisher;
    const time = document.createElement('time');
    time.dateTime = date;
    time.textContent = date;
    source.append(name, time);
    item.append(headline, source);
    headlines.append(item);
  }
  container.replaceChildren(headlines);
}

function renderQuotes(market: Market) {
  const real = isLiveMarket(market);
  const current = quote(market);
  byId('last-price').textContent = current?.price ?? '—';
  const changeElement = byId('market-change');
  changeElement.textContent = current?.change ? `${current.change} ${real ? 'since daily close' : 'daily'}` : '';
  changeElement.dataset.direction = current?.direction ?? '';
  const quoteTime = byId<HTMLTimeElement>('quote-time');
  quoteTime.dateTime = current?.time ?? '';
  quoteTime.textContent = current ? `${current.time.slice(0, market === BINANCE_BTC ? 19 : 16).replace('T', ' ')} UTC` : '';
  const quoteStatus = byId('quote-status');
  quoteStatus.textContent = 'Synthetic close';
  if (real) {
    const labels = liveLabels[market];
    if (!onLocalhost) quoteStatus.textContent = `${labels.provider} is available in the local pilot`;
    else if (marketRequest) quoteStatus.textContent = `Fetching from ${labels.provider}`;
    else if (liveErrors[market]) quoteStatus.textContent = current ? `Refresh failed · ${labels.quote.toLowerCase()}` : `${labels.provider} unavailable`;
    else quoteStatus.textContent = labels.quote + (current?.old ? ' · Old quote' : '');
    refreshButton.textContent = `Refresh ${labels.provider}`;
  }
  refreshButton.hidden = !real || !onLocalhost;
  refreshButton.disabled = marketRequest !== null;

  const closed = byId('bar-close');
  const history = historyFor(market);
  const interval = workspace().intervals[market];
  const bar = real && history ? barsFor(history, interval).at(-1) : undefined;
  // Hide the previous market's axis while the selected interval has no data.
  if (real && !bar) chartHost.dataset.empty = marketRequest ? 'Loading candles…' : `No candles available for ${market}`;
  else delete chartHost.dataset.empty;
  closed.hidden = !bar;
  closed.textContent = bar
    ? `Candle closed ${new Date(candleCloseTime(bar) * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC` : '';

  for (const [symbol, entry] of watchEntries) {
    const item = quote(symbol);
    entry.button.setAttribute('aria-current', String(symbol === market));
    entry.price.textContent = item?.price ?? '—';
    entry.change.textContent = item?.change ?? '';
    entry.change.dataset.direction = item?.direction ?? '';
    const failed = isLiveMarket(symbol) && liveErrors[symbol];
    const loading = symbol === market && marketRequest;
    const warning = loading ? 'Loading…' : failed ? (item ? 'Refresh failed' : 'Unavailable') : item?.old ? 'Old quote' : '';
    const stamp = item && isLiveMarket(symbol) ? item.time.slice(11, 16) + ' UTC' : '';
    entry.age.hidden = !stamp && !warning;
    entry.age.textContent = [warning, stamp].filter(Boolean).join(' · ');
    entry.age.title = item?.time ?? '';
    entry.age.dataset.warning = String(!loading && !!warning);
  }
}

function renderMarket() {
  const { market, intervals, averages } = workspace();
  const real = isLiveMarket(market);
  byId('market-symbol').textContent = market.split(':').at(-1)!;
  byId('market-symbol').title = market;
  picker.value = market;
  byId('asset').dataset.symbol = byId('market-symbol').textContent!;
  const interval = intervals[market];
  byId('market-interval').textContent = interval === 'D' || interval === 'W' ? '1' + interval : interval;
  byId('market-name').textContent = MARKETS[market].name;
  const source = byId('market-source');
  source.textContent = real ? MARKETS[market].source : 'Synthetic data';
  source.dataset.source = real ? liveLabels[market].sourceId : 'demo';
  renderQuotes(market);
  for (const button of intervalButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.interval === intervals[market]));
  }
  const clipped = view.setMarket(historyFor(market), intervals[market], averages, sessions.get(openKey)?.viewport);
  if (clipped) message(clippedView);
  restoreEditor();
  renderNews(market);
}

async function loadMarket(market: LiveMarket, interval: Interval, signal: AbortSignal): Promise<MarketSnapshot> {
  if (market === BINANCE_BTC) {
    const { history, trade } = await loadBinance(interval, signal, workspace().averages);
    return { history, quote: trade };
  }
  const response = await fetch(`/api/twelve-data/xauusd?interval=${interval}`, {
    signal, headers: { 'X-TradingFew-Local': '1' }, credentials: 'omit', cache: 'no-store',
  });
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('Open TradingFew with the local Vite server to use Twelve Data.');
  }
  if (!response.ok) {
    const { error } = await response.json();
    throw new Error(typeof error === 'string' ? error : 'Twelve Data is unavailable.');
  }
  return response.json();
}

async function refreshMarket() {
  const { market, intervals } = workspace();
  if (!isLiveMarket(market) || !onLocalhost || marketRequest) return;
  const request = new AbortController();
  marketRequest = request;
  renderQuotes(market);
  try {
    const snapshot = await loadMarket(market, intervals[market], request.signal);
    if (marketRequest !== request) return;
    const clipped = view.refresh(snapshot.history, intervals[market], workspace().averages, sessions.get(openKey)?.viewport);
    // Keep previously visited intraday charts available during a slow or
    // failed return request. Each provider has its own in-memory series.
    const previous = liveData[market]?.history.intraday;
    liveData[market] = {
      ...snapshot,
      history: { ...snapshot.history, intraday: { ...previous, ...snapshot.history.intraday } },
    };
    delete liveErrors[market];
    message(clipped ? clippedView : `${MARKETS[market].source} updated. The chart uses completed candles.`);
  } catch (error) {
    if (marketRequest !== request) return;
    request.abort();
    liveErrors[market] = error instanceof Error ? error.message : `${liveLabels[market].provider} could not be reached.`;
    message(liveErrors[market], true);
  } finally {
    if (marketRequest === request) {
      marketRequest = null;
      renderQuotes(market);
    }
  }
}

function openMarket() {
  marketRequest?.abort();
  marketRequest = null;
  const { market, intervals } = workspace();
  const key = JSON.stringify([layouts.catalog.activeId, market, intervals[market]]);
  if (openKey) {
    sessions.set(openKey, {
      viewport: view.snapshot() ?? sessions.get(openKey)?.viewport,
      drawing: displayedDrawing, fields: displayedDrawing ? new FormData(drawingForm) : undefined,
      tool, draft,
    });
  }
  openKey = key;
  renderMarket();
  if (isLiveMarket(market)) void refreshMarket();
}

refreshButton.addEventListener('click', () => void refreshMarket());
// Age cached quotes locally without spending provider requests in the background.
window.setInterval(() => renderQuotes(workspace().market), 30_000);

const inspector = byId('inspector');
const togglePanel = byId('toggle-panel');
function showPanel(visible: boolean) {
  inspector.hidden = !visible;
  togglePanel.setAttribute('aria-expanded', String(visible));
}
togglePanel.addEventListener('click', () => showPanel(inspector.hidden));

const legend = byId('legend');
byId('indicators').addEventListener('click', () => legend.click());
for (const shortcut of document.querySelectorAll<HTMLButtonElement>('[data-panel]')) {
  shortcut.addEventListener('click', () => {
    showPanel(true);
    const panel = byId(shortcut.dataset.panel!).closest('section')!;
    panel.scrollIntoView({ block: 'nearest' });
    panel.tabIndex = -1;
    panel.focus({ preventScroll: true });
  });
}
legend.addEventListener('click', () => {
  showPanel(true);
  averageForm.scrollIntoView({ block: 'nearest' });
  averageForm.querySelector('input')?.focus({ preventScroll: true });
});

function renderCoverage(coverage: LineCoverage[]) {
  const { lengths, mode, smoothingDays } = workspace().averages;
  const basis = { chart: 'Chart', D: 'Daily', W: 'Weekly' }[mode];
  const notice = byId('average-history');
  const missing = new Map<string, number[]>();
  legend.replaceChildren(`SMMA · ${basis}${smoothingDays ? ' + ' + smoothingDays + 'd' : ''}`);
  lengths.forEach((value, i) => {
    const item = document.createElement('span');
    item.style.color = AVERAGE_COLORS[i];
    item.textContent = String(value);
    const line = coverage[i];
    if (line) {
      const { interval, availableBars, requiredBars, availableDays, requiredDays, points } = line;
      const unit = interval === 'D' ? 'daily' : interval === 'W' ? 'weekly' : interval;
      const bars = `${availableBars} of ${requiredBars} required ${unit} bars`;
      const days = `${availableDays} of ${requiredDays} required daily samples after SMMA`;
      item.title = `${availableBars} completed ${unit} bars · ${requiredBars} needed`
        + (requiredDays ? ` · ${availableDays} daily samples · ${requiredDays} needed` : '');
      if (points < 2) {
        const reason = points === 1 ? 'One plotted value. A line needs two.'
          : availableBars < requiredBars ? bars : days;
        const group = missing.get(reason) ?? [];
        group.push(value);
        missing.set(reason, group);
        item.dataset.short = 'true';
        item.title = reason;
      }
    } else {
      item.title = 'Waiting for completed candles';
    }
    legend.append(item);
  });
  legend.dataset.short = String(missing.size > 0);
  legend.title = missing.size ? 'Some lines need more history. Open indicator settings for counts.' : 'Edit moving averages';
  notice.replaceChildren();
  notice.hidden = !missing.size;
  for (const [reason, group] of missing) {
    const row = document.createElement('p');
    const name = document.createElement('strong');
    name.textContent = `SMMA ${group.join(', ')}`;
    row.append(name, ' · ', reason);
    notice.append(row);
  }
  const { market, intervals } = workspace();
  if (missing.size && market === BINANCE_BTC && mode === 'chart' && smoothingDays && INTERVAL_SECONDS[intervals[market]] < DAY) {
    notice.append('Binance checks up to 16 intraday pages on refresh. For a longer history, try Daily mode.');
  }
}

function renderAverageSettings() {
  const { lengths, mode, smoothingDays } = workspace().averages;
  lengths.forEach((value, index) => {
    (averageForm.elements.namedItem(`length${index}`) as HTMLInputElement).value = String(value);
  });
  (averageForm.elements.namedItem('mode') as HTMLSelectElement).value = mode;
  (averageForm.elements.namedItem('smoothingDays') as HTMLInputElement).value = String(smoothingDays);
}

function restoreEditor() {
  const previous = sessions.get(openKey);
  const drawing = previous?.drawing;
  selected = drawing && drawings().includes(drawing) ? drawing.id : null;
  drag = null;
  tool = previous?.tool ?? 'select';
  draft = previous?.draft ?? [];
  renderTool();
  renderDrawings();
  if (selected && previous?.fields) {
    for (const [name, value] of previous.fields) {
      const field = drawingForm.elements.namedItem(name);
      if (field instanceof HTMLInputElement || field instanceof HTMLSelectElement) field.value = String(value);
    }
  }
}

function setTool(next: typeof tool) {
  tool = next;
  draft = [];
  renderTool();
}

function renderTool() {
  for (const button of tools) button.setAttribute('aria-pressed', String(button.dataset.tool === tool));
  chartHost.dataset.armed = String(tool !== 'select');
  document.querySelector<HTMLElement>('.placement')!.hidden = tool === 'select';
  byId('drawing-guide').textContent = tool === 'select'
    ? 'Select a drawing to edit its anchors.'
    : `${DRAWING_TYPES[tool].label} · Place anchor ${draft.length + 1} of ${DRAWING_TYPES[tool].points}`;
}

function makeAnchorInput(index: number, anchor: Anchor) {
  const row = document.createElement('div');
  row.className = 'anchor-row';
  const date = document.createElement('input');
  const { market, intervals } = workspace();
  const intraday = anchor.time % DAY !== 0 || INTERVAL_SECONDS[intervals[market]] < DAY;
  date.type = intraday ? 'datetime-local' : 'date';
  date.name = `date${index}`;
  date.required = true;
  date.value = new Date(anchor.time * 1000).toISOString().slice(0, intraday ? 16 : 10);
  const price = document.createElement('input');
  price.type = 'number';
  price.name = `price${index}`;
  price.min = '0.00000001';
  price.max = '1000000000';
  price.step = 'any';
  price.required = true;
  price.value = String(anchor.price);
  const dateLabel = document.createElement('label');
  dateLabel.append(`Anchor ${index + 1} ${intraday ? 'time (UTC)' : 'date'}`, date);
  const priceLabel = document.createElement('label');
  priceLabel.append(`Anchor ${index + 1} price`, price);
  row.append(dateLabel, priceLabel);
  return row;
}

function renderDrawings() {
  const all = drawings();
  byId('drawing-count').textContent = String(all.length);
  objectList.replaceChildren(new Option(all.length ? 'Select a drawing' : 'No drawings for this symbol', ''));
  for (const [index, drawing] of all.entries()) {
    objectList.add(new Option(drawing.label || `${DRAWING_TYPES[drawing.type].label} ${index + 1}`, drawing.id));
  }
  objectList.value = selected ?? '';
  objectList.disabled = all.length === 0;
  const drawing = selectedDrawing();
  displayedDrawing = drawing;
  drawingForm.hidden = !drawing;
  byId('fib-details').hidden = drawing?.type !== 'fib';
  const levels = drawing?.type === 'fib' ? retracements(drawing.anchors) : [];
  byId('fib-levels').replaceChildren(...levels.map(level => {
    const row = document.createElement('li');
    row.textContent = levelLabel(level);
    return row;
  }));
  if (drawing) {
    (drawingForm.elements.namedItem('label') as HTMLInputElement).value = drawing.label;
    (drawingForm.elements.namedItem('color') as HTMLInputElement).value = drawing.style.color;
    (drawingForm.elements.namedItem('width') as HTMLInputElement).value = String(drawing.style.width);
    (drawingForm.elements.namedItem('stroke') as HTMLSelectElement).value = drawing.style.dashed ? 'dashed' : 'solid';
    anchorsContainer.replaceChildren(...drawing.anchors.map((anchor, index) => makeAnchorInput(index, anchor)));
  }
  view.draw(all, selected);
}

function renameLayout() {
  savedLayouts.hidden = true;
  layoutName.hidden = false;
  layoutName.select();
}
byId('rename-layout').addEventListener('click', renameLayout);
layoutName.addEventListener('keydown', event => {
  if (event.key !== 'Enter' && event.key !== 'Escape') return;
  event.preventDefault();
  event.stopPropagation();
  if (event.key === 'Escape') layoutName.value = workspace().name;
  layoutName.blur();
  savedLayouts.focus();
});
layoutName.addEventListener('blur', () => {
  layoutName.hidden = true;
  savedLayouts.hidden = false;
  const name = layoutName.value.trim();
  if (name === workspace().name) return;
  if (name.length === 0 || !persist({ ...workspace(), name }, 'Layout name saved.')) {
    layoutName.value = workspace().name;
    if (name.length === 0) message('Enter a layout name before saving.', true);
    return;
  }
  renderLayoutMenu();
});

savedLayouts.addEventListener('change', () => {
  const { catalog } = layouts;
  if (savedLayouts.selectedOptions[0]?.dataset.action === 'rename') {
    savedLayouts.value = catalog.activeId;
    renameLayout();
    return;
  }
  const activeId = savedLayouts.value;
  if (!Object.hasOwn(catalog.layouts, activeId)) return;
  if (persistCatalog({ ...catalog, activeId }, `Opened layout ${catalog.layouts[activeId].name}.`)) {
    renderWorkspace();
  } else {
    savedLayouts.value = catalog.activeId;
  }
});

byId('new-layout').addEventListener('click', () => {
  if (!persistCatalog(addLayout(layouts.catalog, crypto.randomUUID()), 'Created a new layout.')) return;
  renderWorkspace();
  renameLayout();
});

for (const button of intervalButtons) {
  button.addEventListener('click', () => {
    const interval = button.dataset.interval;
    if (!isInterval(interval)) return;
    const active = workspace();
    const { market, intervals } = active;
    if (interval === intervals[market]) return;
    if (persist({ ...active, intervals: { ...intervals, [market]: interval } }, 'Chart timeframe saved.')) {
      openMarket();
    }
  });
}

for (const button of tools) {
  button.addEventListener('click', () => {
    setTool(button.dataset.tool as typeof tool);
    if (tool !== 'select') {
      selected = null;
      renderDrawings();
    }
  });
}

averageForm.addEventListener('submit', event => {
  event.preventDefault();
  const data = new FormData(averageForm);
  const readNumber = (name: string) => Number(data.get(name));
  const lengths: AverageSettings['lengths'] = [readNumber('length0'), readNumber('length1'), readNumber('length2'), readNumber('length3')];
  const smoothingDays = readNumber('smoothingDays');
  if (lengths.some(value => !Number.isInteger(value) || value < 1 || value > MAX_LENGTH)
    || !Number.isInteger(smoothingDays) || smoothingDays < 0 || smoothingDays > MAX_SMOOTHING_DAYS) return;
  const averages: AverageSettings = { lengths, smoothingDays, mode: String(data.get('mode')) as AverageMode };
  const active = workspace();
  if (persist({ ...active, averages }, 'Moving-average settings saved.')) {
    view.setAverages(historyFor(active.market), active.intervals[active.market], averages);
  } else {
    renderAverageSettings();
  }
});

objectList.addEventListener('change', () => {
  selected = objectList.value || null;
  setTool('select');
  renderDrawings();
});

drawingForm.addEventListener('submit', event => {
  event.preventDefault();
  const drawing = selectedDrawing();
  if (!drawing) return;
  const data = new FormData(drawingForm);
  const anchors = drawing.anchors.map((_, index) => {
    const timestamp = String(data.get(`date${index}`) ?? '');
    return {
      time: Date.parse(timestamp.includes('T') ? `${timestamp}Z` : `${timestamp}T00:00:00Z`) / 1000,
      price: Number(data.get(`price${index}`)),
    };
  });
  if (!validAnchors(drawing.type, anchors)) {
    message('Check the anchor times and prices. The channel baseline needs two different times.', true);
    return;
  }
  saveDrawing({
    ...drawing,
    anchors,
    label: String(data.get('label')).trim(),
    style: { color: String(data.get('color')), width: Number(data.get('width')), dashed: data.get('stroke') === 'dashed' },
  });
});

byId('delete-drawing').addEventListener('click', () => {
  if (selected && updateDrawings(drawings().filter(drawing => drawing.id !== selected), 'Drawing deleted.')) {
    selected = null;
    renderDrawings();
  }
});

function pointerPoint(event: PointerEvent) {
  const rect = chartHost.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

function createDrawingAt(anchor: Anchor) {
  if (tool === 'select') return;
  const anchors = [...draft, anchor];
  if (anchors.length < DRAWING_TYPES[tool].points) {
    if (tool === 'channel' && anchors.length === 2 && anchors[0].time === anchor.time) {
      message('Place the second channel anchor on another date.', true);
      return;
    }
    draft = anchors;
    renderTool();
    return;
  }
  if (!validAnchors(tool, anchors)) {
    message('This placement falls outside the supported time or price range.', true);
    return;
  }
  if (saveDrawing({
    id: crypto.randomUUID(), type: tool, anchors, label: '',
    style: { color: '#f3d37e', width: 2, dashed: tool === 'trend' },
  })) setTool('select');
}

chartHost.addEventListener('pointerdown', event => {
  if (event.button !== 0 || drag) return;
  const p = pointerPoint(event);
  if (!view.inPane(p)) return;
  if (tool !== 'select') {
    event.preventDefault();
    event.stopPropagation();
    const anchor = view.anchorAt(p);
    if (anchor) createDrawingAt(anchor);
    return;
  }
  const hit = view.hit(p);
  if (!hit) {
    if (selected) {
      selected = null;
      renderDrawings();
    }
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  if (hit.id !== selected) {
    selected = hit.id;
    renderDrawings();
  }
  const drawing = selectedDrawing();
  if (drawing && hit.anchor !== undefined) {
    drag = { pointerId: event.pointerId, index: hit.anchor, drawing };
    chartHost.setPointerCapture(event.pointerId);
  }
}, true);

chartHost.addEventListener('pointermove', event => {
  if (!drag || drag.pointerId !== event.pointerId) return;
  event.stopPropagation();
  const p = pointerPoint(event);
  const anchor = view.inPane(p) ? view.anchorAt(p) : null;
  if (!anchor) return;
  const anchors = drag.drawing.anchors.map((point, index) => index === drag?.index ? anchor : point);
  if (!validAnchors(drag.drawing.type, anchors)) return;
  drag.drawing = { ...drag.drawing, anchors };
  view.draw(drawings(), selected, drag.drawing);
}, true);

function finishDrag(event: PointerEvent) {
  if (!drag || drag.pointerId !== event.pointerId) return;
  const moved = drag.drawing;
  drag = null;
  if (event.type === 'pointerup' && moved !== selectedDrawing() && saveDrawing(moved)) return;
  view.draw(drawings(), selected);
}
chartHost.addEventListener('pointerup', finishDrag);
chartHost.addEventListener('pointercancel', finishDrag);
chartHost.addEventListener('lostpointercapture', finishDrag);

function cancelPlacement() {
  setTool('select');
  message('Drawing placement canceled.');
}
byId('cancel-placement').addEventListener('click', cancelPlacement);
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && tool !== 'select' && !document.querySelector('dialog[open]')) cancelPlacement();
});

byId('reset-view').addEventListener('click', view.resetView);
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-range]')) {
  button.addEventListener('click', () => message(view.showRange(button.dataset.range!)));
}

function updateClock() {
  const time = new Date().toISOString();
  const clock = byId<HTMLTimeElement>('clock');
  clock.dateTime = time;
  clock.textContent = time.slice(11, 19) + ' UTC';
}
updateClock();
window.setInterval(updateClock, 1000);

function renderLayoutMenu() {
  const { catalog } = layouts;
  savedLayouts.replaceChildren(...Object.entries(catalog.layouts).map(([id, layout]) => new Option(layout.name, id)));
  const rename = new Option('Rename layout…', '');
  rename.dataset.action = 'rename';
  savedLayouts.add(rename);
  savedLayouts.value = catalog.activeId;
  layoutName.value = workspace().name;
}

function renderWorkspace(replaced = false) {
  // An explicit backup replacement reuses the layout ID. Do not bring back
  // an old placement or price scale on the imported chart.
  if (replaced) {
    openKey = '';
    for (const key of sessions.keys()) {
      if (JSON.parse(key)[0] === layouts.catalog.activeId) sessions.delete(key);
    }
  }
  renderLayoutMenu();
  renderAverageSettings();
  openMarket();
}

renderWorkspace();
