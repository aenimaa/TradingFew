import { LayoutStore, type SaveAction } from './layout-store.ts';
import {
  activeWorkspace, appendLayout, decodeWorkspace, encodeWorkspace, MAX_BACKUP_SIZE,
  STORAGE_KEY, updateActiveLayout, type LayoutCatalog,
} from './workspace.ts';

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function download(json: string, filename: string) {
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function browserLock() {
  try {
    const locks = navigator.locks;
    if (locks) return (write: () => void) => locks.request(STORAGE_KEY, write);
  } catch {
    // A restricted browser context may block access to the lock manager itself.
  }
}

export function createLayoutControls(renderWorkspace: (replaced?: boolean) => void, message: (text: string, error?: boolean) => void) {
  const store = new LayoutStore(() => localStorage, browserLock());
  const workspace = () => activeWorkspace(store.catalog);
  let saveNumber = 0;

  function renderSaveState() {
    const { issue, saving, recovered } = store;
    document.body.dataset.saving = String(saving);
    byId('save-warning').hidden = !issue;
    if (!issue) return;
    const details = {
      unavailable: 'Browser storage cannot be read. Changes are temporary.',
      unsafe: 'Safe saving is unavailable in this browser. Changes are temporary.',
      damaged: `Saved data is damaged or unsupported. Recovered ${recovered} valid layout${recovered === 1 ? '' : 's'}. The original is unchanged.`,
      conflict: 'Saved layouts changed in another tab. Save a separate copy to keep both versions.',
      write: 'The last saved layouts are unchanged.',
    };
    byId('save-detail').textContent = [
      'Autosave paused.', details[issue], store.failure,
      'Export each edited layout before leaving.', !store.canWrite && issue === 'damaged' ? 'Safe saving is unavailable.' : '',
    ].filter(Boolean).join(' ');
    byId('download-original').hidden = store.original === null;
    byId('recover-layouts').hidden = issue !== 'damaged' || !store.canWrite;
    byId('recover-layouts').textContent = recovered ? 'Use recovered layouts' : 'Start a new collection';
    byId('save-copy').hidden = issue !== 'conflict';
    byId('retry-save').hidden = issue !== 'write';
    for (const id of ['save-copy', 'recover-layouts', 'retry-save', 'reload-saved']) {
      byId<HTMLButtonElement>(id).disabled = saving;
    }
  }

  async function save(detail: string, action: SaveAction = 'auto') {
    const current = ++saveNumber;
    const pending = store.flush(action);
    renderSaveState();
    if (store.saving) message('Saving changes…');
    await pending;
    if (action === 'copy' && !store.issue) renderWorkspace();
    if (current !== saveNumber) return;
    renderSaveState();
    if (store.issue) {
      message('Changes are only in this tab. Export a backup before leaving.', true);
    } else {
      message(detail);
    }
  }

  function persistCatalog(next: LayoutCatalog, detail: string) {
    try {
      store.stage(next);
    } catch {
      message('This change exceeds the 4,000,000-byte backup limit. Start a new layout.', true);
      return false;
    }
    void save(detail);
    return true;
  }

  function exportLayout() {
    download(encodeWorkspace(workspace()), 'tradingfew.workspace.json');
    message('Workspace backup exported.');
  }

  byId('backup').addEventListener('click', exportLayout);
  byId('export-pending').addEventListener('click', exportLayout);
  byId('download-original').addEventListener('click', () => {
    if (store.original !== null) download(store.original, 'tradingfew.original.json');
  });
  byId('recover-layouts').addEventListener('click', () => {
    if (confirm('Replace the damaged collection with the layouts now in this tab? Unreadable data will be lost. Download the original first if you need it.')) {
      void save('Recovered layouts saved.', 'recover');
    }
  });
  byId('save-copy').addEventListener('click', () => void save('Changes saved as a separate copy.', 'copy'));
  byId('retry-save').addEventListener('click', () => void save('Changes saved.', 'retry'));
  function guardUnsaved(event: BeforeUnloadEvent) {
    if (store.dirty) {
      event.preventDefault();
      event.returnValue = true;
    }
  }
  window.addEventListener('beforeunload', guardUnsaved);
  byId('reload-saved').addEventListener('click', () => {
    if (store.dirty && !confirm('Discard unsaved changes in this tab and reload the saved layouts?')) return;
    window.removeEventListener('beforeunload', guardUnsaved);
    location.reload();
  });

  const dialog = byId<HTMLDialogElement>('import-dialog');
  const restoreFile = byId<HTMLInputElement>('restore-file');
  let restoreRequest = 0;
  byId('restore').addEventListener('click', () => restoreFile.click());
  restoreFile.addEventListener('change', async () => {
    const file = restoreFile.files?.[0];
    restoreFile.value = '';
    if (!file) return;
    const request = ++restoreRequest;
    const target = store.catalog;
    function stillCurrent() {
      if (request !== restoreRequest) return false;
      if (target === store.catalog) return true;
      message('The layout changed. Choose the backup again.', true);
      return false;
    }
    try {
      if (file.size > MAX_BACKUP_SIZE) throw new Error('This backup exceeds the import size limit.');
      const restored = decodeWorkspace(await file.text());
      if (!stillCurrent()) return;
      byId('import-description').textContent = `Open “${restored.name}” separately to keep “${workspace().name}”. Replacing the active layout discards its drawings and settings.`;
      dialog.returnValue = 'cancel';
      dialog.addEventListener('close', () => {
        if (dialog.returnValue === 'cancel' || !stillCurrent()) return;
        const replace = dialog.returnValue === 'replace';
        const next = replace
          ? updateActiveLayout(target, restored) : appendLayout(target, crypto.randomUUID(), restored);
        if (persistCatalog(next, 'Workspace backup restored.')) renderWorkspace(replace);
      }, { once: true });
      dialog.showModal();
    } catch (error) {
      if (request !== restoreRequest) return;
      message(`Restore failed. ${error instanceof Error ? error.message : 'The backup could not be read.'}`, true);
    }
  });

  renderSaveState();
  message(store.issue ? 'Autosave paused.' : 'Changes are saved in this browser.', !!store.issue);
  return { get catalog() { return store.catalog; }, workspace, persistCatalog };
}
