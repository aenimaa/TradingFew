import assert from 'node:assert/strict';
import test from 'node:test';
import { LayoutStore } from '../src/layout-store.ts';
import {
  activeWorkspace, addLayout, appendLayout, decodeLayoutCatalog, defaultCatalog,
  defaultWorkspace, encodeLayoutCatalog, encodeWorkspace, MAX_BACKUP_SIZE, STORAGE_KEY, updateActiveLayout,
} from '../src/workspace.ts';

function fixture(raw = null) {
  let tail = Promise.resolve();
  const storage = {
    raw, writes: 0, full: false,
    getItem(key) { assert.equal(key, STORAGE_KEY); return this.raw; },
    setItem(key, value) {
      assert.equal(key, STORAGE_KEY);
      if (this.full) throw new DOMException('Full', 'QuotaExceededError');
      this.writes++;
      this.raw = value;
    },
  };
  let revision = 0;
  const lock = task => {
    const run = () => { if (task(false, revision)) revision++; };
    return tail = tail.then(run, run);
  };
  return { storage, open: () => new LayoutStore(() => storage, lock) };
}

function rename(tab, name) {
  tab.stage(updateActiveLayout(tab.catalog, { ...activeWorkspace(tab.catalog), name }));
}

for (const order of ['AB', 'BA']) {
  test(`simultaneous writes in order ${order} preserve both versions on explicit copy`, async () => {
    const { storage, open } = fixture(encodeWorkspace(defaultWorkspace()));
    const tabs = { A: open(), B: open() };
    rename(tabs.A, 'A');
    rename(tabs.B, 'B');
    await Promise.all([...order].map(id => tabs[id].flush()));
    const winner = tabs[order[0]], stale = tabs[order[1]];
    assert.equal(winner.issue, null);
    assert.equal(stale.issue, 'conflict');
    assert.equal(storage.writes, 1);
    assert.equal(activeWorkspace(open().catalog).name, order[0]);
    stale.stage(addLayout(stale.catalog, 'more'));
    await stale.flush();
    assert.equal(storage.writes, 1);
    rename(winner, 'Most recent');
    await winner.flush();
    await stale.flush('copy');
    const { layouts } = open().catalog;
    assert.deepEqual(Object.values(layouts).map(item => item.name),
      ['Most recent', order[1] + ' (copy)', 'Layout 1 (copy)']);
    assert.equal(stale.dirty, false);
  });
}

test('a conflict copy waits for the latest revision even after an intermediate update arrives', async () => {
  const initial = defaultCatalog();
  const intermediate = updateActiveLayout(initial, { ...activeWorkspace(initial), name: 'Intermediate' });
  const latest = updateActiveLayout(initial, { ...activeWorkspace(initial), name: 'Latest' });
  const { storage } = fixture(encodeLayoutCatalog(initial, 1));
  const tab = new LayoutStore(() => storage, async write => { write(true, 3); });
  rename(tab, 'Pending');
  await tab.flush();
  assert.equal(tab.issue, 'conflict');
  storage.raw = encodeLayoutCatalog(intermediate, 2);
  await tab.flush('copy');
  assert.equal(storage.writes, 0);
  assert.equal(tab.dirty, true);
  storage.raw = encodeLayoutCatalog(latest, 3);
  await tab.flush('copy');
  assert.equal(tab.issue, null);
  assert.equal(JSON.parse(storage.raw).revision, 4);
  assert.deepEqual(Object.values(decodeLayoutCatalog(storage.raw).layouts).map(w => w.name), ['Latest', 'Pending (copy)']);
});

test('one tab keeps the last edit made while waiting for the lock', async () => {
  const { open, storage } = fixture();
  const tab = open();
  rename(tab, 'Earlier');
  const first = tab.flush();
  rename(tab, 'Latest');
  await Promise.all([first, tab.flush()]);
  assert.equal(activeWorkspace(open().catalog).name, 'Latest');
  assert.equal(storage.writes, 1);
});

test('a broken sibling never authorizes implicit replacement, including after failed recovery', async () => {
  const data = addLayout(defaultCatalog(), 'broken');
  data.layouts.broken.intervals.XAUUSD = 'bad-data';
  const original = encodeLayoutCatalog(data);
  const { storage, open } = fixture(original);
  const tab = open();
  assert.equal(tab.recovered, 1);
  assert.equal(tab.catalog.activeId, 'initial');
  rename(tab, 'Recovered');
  await tab.flush();
  await tab.flush('retry');
  assert.equal(storage.writes, 0);
  storage.full = true;
  await tab.flush('recover');
  assert.equal(tab.issue, 'damaged');
  assert.equal(tab.original, original);
  storage.full = false;
  await tab.flush();
  assert.equal(storage.raw, original);
  await tab.flush('recover');
  assert.equal(activeWorkspace(open().catalog).name, 'Recovered');
  assert.equal(tab.issue, null);
});

test('unsupported, empty and unreadable payloads remain intact until explicit recovery', async () => {
  for (const raw of ['', '{', '{"format":"tradingfew.layouts","version":2,"layouts":{}}']) {
    const { storage, open } = fixture(raw);
    const tab = open();
    assert.equal(tab.issue, 'damaged');
    assert.equal(tab.original, raw);
    assert.equal(tab.recovered, 0);
    rename(tab, 'Temporary');
    await tab.flush();
    assert.equal(storage.raw, raw);
    storage.raw = encodeLayoutCatalog(defaultCatalog());
    await tab.flush('recover');
    assert.equal(tab.issue, 'conflict');
    assert.equal(storage.writes, 0);
  }
});

test('lack of storage access or locking permits export only', async () => {
  const { storage } = fixture();
  const denied = new LayoutStore(() => { throw new Error('Denied'); }, async fn => fn());
  const unsafe = new LayoutStore(() => storage);
  assert.equal(denied.issue, 'unavailable');
  assert.equal(unsafe.issue, 'unsafe');
  for (const tab of [denied, unsafe]) {
    rename(tab, 'Temporary');
    for (const action of ['auto', 'copy', 'recover', 'retry']) await tab.flush(action);
    assert.equal(tab.dirty, true);
    assert.equal(JSON.parse(encodeWorkspace(activeWorkspace(tab.catalog))).workspace.name, 'Temporary');
  }
  assert.equal(storage.writes, 0);
});

test('failed save retries check the original snapshot and refuse to copy over damaged storage', async () => {
  const { storage, open } = fixture();
  const tab = open();
  storage.full = true;
  rename(tab, 'Pending');
  await tab.flush();
  assert.equal(tab.issue, 'write');
  assert.equal(storage.raw, null);
  storage.full = false;
  await tab.flush('retry');
  assert.equal(activeWorkspace(open().catalog).name, 'Pending');
  storage.full = true;
  rename(tab, 'Never overwrite');
  await tab.flush();
  storage.full = false;
  storage.raw = '{';
  await tab.flush('retry');
  await tab.flush('copy');
  assert.equal(tab.issue, 'conflict');
  assert.equal(storage.raw, '{');
  assert.equal(activeWorkspace(tab.catalog).name, 'Never overwrite');
});

test('duplicate names stay distinct, and oversized changes cannot replace a portable layout', () => {
  const first = { ...defaultWorkspace(), name: 'A'.repeat(48) };
  const second = appendLayout(defaultCatalog(first), 'second', first);
  const third = appendLayout(second, 'third', first);
  const names = Object.values(decodeLayoutCatalog(encodeLayoutCatalog(third)).layouts).map(w => w.name);
  assert.equal(new Set(names).size, 3);
  assert.ok(names.every(name => name.length <= 48));
  const { open } = fixture();
  const tab = open();
  assert.throws(() => rename(tab, 'x'.repeat(MAX_BACKUP_SIZE)), /backup size/);
  assert.equal(tab.dirty, false);
});
