import './style.css';
import { createStudy } from './chart.ts';
import { loadBinance } from './binance.ts';
import { MAX_LENGTH, MAX_SMOOTHING_DAYS, type AverageMode, type AverageSettings } from './averages.ts';
import {
  BINANCE_BTC, DAY, HEADLINES, HISTORY, INTERVAL_SECONDS, MARKETS, TWELVE_GOLD, isInterval, isLiveMarket,
  type Interval, type LiveMarket, type Market, type MarketSnapshot,
} from './market.ts';
import {
  activeWorkspace, addLayout, decodeWorkspace, defaultCatalog, DRAWING_TYPES, encodeWorkspace, MAX_BACKUP_SIZE,
  readLayoutCatalog, saveLayoutCatalog, updateActiveLayout, validAnchors,
  type Anchor, type Drawing, type DrawingType, type LayoutCatalog, type Workspace,
} from './workspace.ts';

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const chartHost = byId<HTMLDivElement>('chart');
const view = createStudy(chartHost);
const layoutName = byId<HTMLInputElement>('layout-name');
const savedLayouts = byId<HTMLSelectElement>('saved-layouts');
const objectList = byId<HTMLSelectElement>('object-list');
const averageForm = byId<HTMLFormElement>('averages-form');
const drawingForm = byId<HTMLFormElement>('drawing-form');
const anchorsContainer = byId<HTMLDivElement>('anchors');
const watchlist = byId<HTMLDivElement>('watchlist');
const restoreFile = byId<HTMLInputElement>('restore-file');
const status = byId<HTMLParagraphElement>('status');
const tools = document.querySelectorAll<HTMLButtonElement>('[data-tool]');
const intervalButtons = document.querySelectorAll<HTMLButtonElement>('[data-interval]');
const currency = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const watchEntries = new Map<Market, { button: HTMLButtonElement; price: HTMLElement; change: HTMLElement }>();
const refreshButton = byId<HTMLButtonElement>('refresh-market');
const onLocalhost = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
const liveLabels = {
  [BINANCE_BTC]: { provider: 'Binance', quote: 'Last Binance trade', sourceId: 'binance' },
  [TWELVE_GOLD]: { provider: 'Twelve Data', quote: 'Latest Twelve Data minute', sourceId: 'twelve-data' },
};

let catalog: LayoutCatalog;
let selected: string | null = null;
let tool: DrawingType | 'select' = 'select';
let draft: Anchor[] = [];
let drag: { pointerId: number; index: number; drawing: Drawing } | null = null;
let restoreRequest = 0;
const liveData: Partial<Record<LiveMarket, MarketSnapshot>> = {};
const liveErrors: Partial<Record<LiveMarket, string>> = {};
let marketRequest: AbortController | null = null;

function message(content: string, error = false) {
  status.textContent = content;
  status.dataset.error = String(error);
}

try {
  catalog = readLayoutCatalog(localStorage);
  message('Changes are saved in this browser.');
} catch {
  catalog = defaultCatalog();
  message('The local layout could not be opened. You can restore a backup.', true);
}

const workspace = () => activeWorkspace(catalog);

function persistCatalog(next: LayoutCatalog, detail: string) {
  try {
    saveLayoutCatalog(localStorage, next);
  } catch {
    message('The change could not be saved. Check browser storage and try again.', true);
    return false;
  }
  catalog = next;
  message(detail);
  return true;
}

function persist(next: Workspace, detail: string) {
  return persistCatalog(updateActiveLayout(catalog, next), detail);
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
  };
}

for (const market of Object.keys(MARKETS) as Market[]) {
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.market = market;
  button.disabled = isLiveMarket(market) && !onLocalhost;
  const identity = document.createElement('span');
  const symbol = document.createElement('strong');
  const source = document.createElement('small');
  symbol.textContent = market;
  source.textContent = MARKETS[market].source;
  identity.append(symbol, source);
  const values = document.createElement('span');
  values.className = 'market-entry';
  const price = document.createElement('span');
  const change = document.createElement('small');
  change.title = isLiveMarket(market) ? 'Change since the daily close preceding the quote' : 'Synthetic daily change';
  values.append(price, change);
  button.append(identity, values);
  button.addEventListener('click', () => {
    const active = workspace();
    if (market === active.market || !persist({ ...active, market }, `Opened ${market}.`)) return;
    resetDrawingInteraction();
    openMarket();
  });
  watchlist.append(button);
  watchEntries.set(market, { button, price, change });
}

function renderNews(market: Market) {
  const container = byId('news');
  byId('news-source').textContent = isLiveMarket(market) ? '' : 'Synthetic';
  const list = isLiveMarket(market) ? [] : HEADLINES[market];
  if (list.length === 0) {
    const empty = document.createElement('p');
    empty.textContent = isLiveMarket(market) ? `No linked news feed for ${MARKETS[market].source}.` : `No synthetic headlines for ${market}.`;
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
    else quoteStatus.textContent = labels.quote;
    refreshButton.textContent = `Refresh ${labels.provider}`;
  }
  refreshButton.hidden = !real || !onLocalhost;
  refreshButton.disabled = marketRequest !== null;

  for (const [symbol, entry] of watchEntries) {
    const item = quote(symbol);
    entry.button.setAttribute('aria-current', String(symbol === market));
    entry.price.textContent = item?.price ?? '—';
    entry.change.textContent = item?.change ?? '';
    entry.change.dataset.direction = item?.direction ?? '';
  }
}

function renderMarket() {
  const { market, intervals, averages } = workspace();
  const real = isLiveMarket(market);
  byId('market-symbol').textContent = market;
  byId('market-name').textContent = MARKETS[market].name;
  const source = byId('market-source');
  source.textContent = real ? MARKETS[market].source : 'Synthetic data';
  source.dataset.source = real ? liveLabels[market].sourceId : 'demo';
  renderQuotes(market);
  for (const button of intervalButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.interval === intervals[market]));
  }
  view.draw(drawings(), selected);
  view.setMarket(historyFor(market), intervals[market], averages);
  renderDrawings();
  renderNews(market);
}

async function loadMarket(market: LiveMarket, interval: Interval, signal: AbortSignal): Promise<MarketSnapshot> {
  if (market === BINANCE_BTC) {
    const { history, trade } = await loadBinance(interval, signal);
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
  delete liveErrors[market];
  renderQuotes(market);
  try {
    const snapshot = await loadMarket(market, intervals[market], request.signal);
    if (marketRequest !== request) return;
    liveData[market] = snapshot;
    message(`${MARKETS[market].source} updated. The chart uses completed candles.`);
  } catch (error) {
    if (marketRequest !== request) return;
    request.abort();
    liveErrors[market] = error instanceof Error ? error.message : `${liveLabels[market].provider} could not be reached.`;
    message(liveErrors[market], true);
  } finally {
    if (marketRequest === request) {
      marketRequest = null;
      renderMarket();
    }
  }
}

function openMarket() {
  marketRequest?.abort();
  marketRequest = null;
  if (isLiveMarket(workspace().market)) void refreshMarket();
  renderMarket();
}

refreshButton.addEventListener('click', () => void refreshMarket());

function renderAverageSettings() {
  const { lengths, mode, smoothingDays } = workspace().averages;
  lengths.forEach((value, index) => {
    (averageForm.elements.namedItem(`length${index}`) as HTMLInputElement).value = String(value);
  });
  (averageForm.elements.namedItem('mode') as HTMLSelectElement).value = mode;
  (averageForm.elements.namedItem('smoothingDays') as HTMLInputElement).value = String(smoothingDays);
}

function resetDrawingInteraction() {
  selected = null;
  drag = null;
  setTool('select');
}

function setTool(next: typeof tool) {
  tool = next;
  draft = [];
  renderTool();
}

function renderTool() {
  for (const button of tools) button.setAttribute('aria-pressed', String(button.dataset.tool === tool));
  chartHost.dataset.armed = String(tool !== 'select');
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
  drawingForm.hidden = !drawing;
  if (drawing) {
    (drawingForm.elements.namedItem('label') as HTMLInputElement).value = drawing.label;
    (drawingForm.elements.namedItem('color') as HTMLInputElement).value = drawing.style.color;
    (drawingForm.elements.namedItem('width') as HTMLInputElement).value = String(drawing.style.width);
    (drawingForm.elements.namedItem('stroke') as HTMLSelectElement).value = drawing.style.dashed ? 'dashed' : 'solid';
    anchorsContainer.replaceChildren(...drawing.anchors.map((anchor, index) => makeAnchorInput(index, anchor)));
  }
  view.draw(all, selected);
}

layoutName.addEventListener('change', () => {
  const name = layoutName.value.trim();
  if (name.length === 0 || !persist({ ...workspace(), name }, 'Layout name saved.')) {
    layoutName.value = workspace().name;
    if (name.length === 0) message('Enter a layout name before saving.', true);
    return;
  }
  renderLayoutMenu();
});

savedLayouts.addEventListener('change', () => {
  const activeId = savedLayouts.value;
  if (!Object.hasOwn(catalog.layouts, activeId)) return;
  if (persistCatalog({ ...catalog, activeId }, `Opened layout ${catalog.layouts[activeId].name}.`)) {
    restoreRequest++;
    renderWorkspace();
  } else {
    savedLayouts.value = catalog.activeId;
  }
});

byId('new-layout').addEventListener('click', () => {
  if (!persistCatalog(addLayout(catalog, crypto.randomUUID()), 'Created a new layout.')) return;
  restoreRequest++;
  renderWorkspace();
  layoutName.select();
});

for (const button of intervalButtons) {
  button.addEventListener('click', () => {
    const interval = button.dataset.interval;
    if (!isInterval(interval)) return;
    const active = workspace();
    const { market, intervals } = active;
    if (interval === intervals[market]) return;
    if (persist({ ...active, intervals: { ...intervals, [market]: interval } }, 'Chart timeframe saved.')) {
      resetDrawingInteraction();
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

document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || tool === 'select') return;
  setTool('select');
  message('Drawing placement canceled.');
});

byId('reset-view').addEventListener('click', view.resetView);
byId('backup').addEventListener('click', () => {
  const url = URL.createObjectURL(new Blob([encodeWorkspace(workspace())], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'tradingfew.workspace.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  message('Workspace backup exported.');
});

byId('restore').addEventListener('click', () => restoreFile.click());
restoreFile.addEventListener('change', async () => {
  const file = restoreFile.files?.[0];
  restoreFile.value = '';
  if (!file) return;
  const request = ++restoreRequest;
  try {
    if (file.size > MAX_BACKUP_SIZE) throw new Error('This backup exceeds the import size limit.');
    const restored = decodeWorkspace(await file.text());
    if (request !== restoreRequest) return;
    if (persist(restored, 'Workspace backup restored.')) renderWorkspace();
  } catch (error) {
    if (request !== restoreRequest) return;
    message(`Restore failed. ${error instanceof Error ? error.message : 'The backup could not be read.'}`, true);
  }
});

function renderLayoutMenu() {
  savedLayouts.replaceChildren(...Object.entries(catalog.layouts).map(([id, layout]) => new Option(layout.name, id)));
  savedLayouts.value = catalog.activeId;
  layoutName.value = workspace().name;
}

function renderWorkspace() {
  renderLayoutMenu();
  resetDrawingInteraction();
  renderAverageSettings();
  openMarket();
}

renderWorkspace();
