import { useEffect, useMemo, useState } from 'react';
import OptimizeModal from './OptimizeModal.jsx';
import ModPresetsModal from './ModPresetsModal.jsx';
import {
  SearchIcon, UploadIcon, DownloadIcon, RefreshIcon, TrashIcon, BoxIcon,
} from './Icons.jsx';

const KIND_LABEL = { mod: 'Мод', shader: 'Шейдерпак', resourcepack: 'Текстурпак' };
const KIND_LABEL_PLURAL = { mod: 'моды', shader: 'шейдерпаки', resourcepack: 'текстурпаки' };
const contentKey = (item) => `${item.kind}:${item.filename}`;

export default function ContentTab({ instance, onFindProjects, onOpenProject, refreshKey }) {
  const [items, setItems] = useState(null);
  const [error, setError] = useState(null);
  const [filterKind, setFilterKind] = useState('all');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(new Set());
  const [updates, setUpdates] = useState({});
  const [checkingAll, setCheckingAll] = useState(false);
  const [updateSummary, setUpdateSummary] = useState(null);
  const [applyProgress, setApplyProgress] = useState(null);
  const [selected, setSelected] = useState(new Set());
  const [dragging, setDragging] = useState(false);
  const [dropError, setDropError] = useState(null);
  const [presetModal, setPresetModal] = useState(null);

  async function load() {
    setError(null);
    const res = await window.api.content.list(instance.id);
    if (res.ok) setItems(res.items);
    else setError(res.error);
  }

  useEffect(() => { setItems(null); setSelected(new Set()); load(); }, [instance.id, refreshKey]);

  function toggleSelected(key) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }

  async function bulkAction(action) {
    const targets = filtered.filter((i) => selected.has(contentKey(i)));
    for (const item of targets) {
      if (action === 'delete') {
        // eslint-disable-next-line no-await-in-loop
        await window.api.content.delete(instance.id, item.filename, item.kind);
      } else if (action === 'enable' && !item.enabled) {
        // eslint-disable-next-line no-await-in-loop
        await window.api.content.toggle(instance.id, item.filename, item.kind);
      } else if (action === 'disable' && item.enabled) {
        // eslint-disable-next-line no-await-in-loop
        await window.api.content.toggle(instance.id, item.filename, item.kind);
      }
    }
    setSelected(new Set());
    load();
  }

  function markBusy(key, on) {
    setBusy((prev) => {
      const next = new Set(prev);
      if (on) next.add(key); else next.delete(key);
      return next;
    });
  }

  async function toggle(item) {
    markBusy(contentKey(item), true);
    const res = await window.api.content.toggle(instance.id, item.filename, item.kind);
    markBusy(contentKey(item), false);
    if (res.ok) load();
  }

  async function remove(item) {
    if (item.kind !== 'mod' && !confirm(`Удалить «${item.resolved?.title || item.displayName}»?`)) return;
    markBusy(contentKey(item), true);
    await window.api.content.delete(instance.id, item.filename, item.kind);
    markBusy(contentKey(item), false);
    load();
  }

  async function addFiles(kind) {
    const res = await window.api.content.addFiles(instance.id, kind);
    if (res.ok && res.added.length) load();
  }

  function handleDragOver(e) {
    e.preventDefault();
    setDragging(true);
  }

  function handleDragLeave(e) {
    if (e.currentTarget.contains(e.relatedTarget)) return;
    setDragging(false);
  }

  async function handleDrop(e) {
    e.preventDefault();
    setDragging(false);
    setDropError(null);
    // The File objects themselves go to the preload: it takes their paths on disk (the page never passes a path).
    const dropped = [...e.dataTransfer.files];
    if (!dropped.length) return;
    // On a specific tab, everything dropped goes into that bucket; on "Всё"
    // each file's kind is auto-detected (.jar -> mod, .zip peeked for a
    // shaders/ folder vs a plain resource pack).
    const res = await window.api.content.addDropped(instance.id, filterKind === 'all' ? null : filterKind, dropped);
    if (!res.ok) { setDropError(res.error); return; }
    if (res.skipped?.length) setDropError(`Не удалось определить тип файла: ${res.skipped.join(', ')}`);
    if (res.added.length) load();
  }

  async function checkUpdate(item) {
    markBusy(contentKey(item), true);
    const res = await window.api.content.checkUpdate(instance.id, item, instance.mcVersion, instance.loader);
    markBusy(contentKey(item), false);
    if (res.ok) setUpdates((prev) => ({ ...prev, [contentKey(item)]: res.update || false }));
  }

  async function applyUpdateWith(item, update) {
    markBusy(contentKey(item), true);
    const res = await window.api.content.applyUpdate(instance.id, item, update);
    markBusy(contentKey(item), false);
    if (res.ok) {
      setUpdates((prev) => { const next = { ...prev }; delete next[contentKey(item)]; return next; });
    }
    return res.ok;
  }

  async function applyUpdate(item) {
    const update = updates[contentKey(item)];
    if (!update) return;
    if (await applyUpdateWith(item, update)) load();
  }

  // Checks every Modrinth project (four at a time), then offers to update
  // all that have a newer version in one go. CurseForge projects can't be
  // checked for updates yet, so they're counted and skipped.
  async function checkAllUpdates() {
    setCheckingAll(true);
    setUpdateSummary(null);
    const checkable = (items || []).filter((i) => i.resolved?.platform === 'modrinth');
    let next = 0;
    async function worker() {
      while (next < checkable.length) {
        const item = checkable[next++];
        // eslint-disable-next-line no-await-in-loop
        await checkUpdate(item);
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, checkable.length) }, worker));
    setUpdateSummary({
      checked: checkable.length,
      skipped: (items || []).filter((i) => i.resolved && i.resolved.platform !== 'modrinth').length,
    });
    setCheckingAll(false);
  }

  async function applyAllUpdates() {
    const todo = (items || [])
      .filter((i) => updates[contentKey(i)])
      .map((i) => ({ item: i, update: updates[contentKey(i)] }));
    if (!todo.length) return;
    setApplyProgress({ done: 0, total: todo.length, failed: 0 });
    let failed = 0;
    for (let idx = 0; idx < todo.length; idx++) {
      // eslint-disable-next-line no-await-in-loop
      const ok = await applyUpdateWith(todo[idx].item, todo[idx].update);
      if (!ok) failed++;
      setApplyProgress({ done: idx + 1, total: todo.length, failed });
    }
    setApplyProgress(null);
    setUpdateSummary((prev) => (prev ? { ...prev, failed } : prev));
    load();
  }

  // After an update check with results, the list narrows to just the
  // projects that can be updated (until the bar is dismissed).
  const availableCount = Object.values(updates).filter(Boolean).length;
  const updatesOnly = (!!updateSummary && availableCount > 0) || !!applyProgress;

  const filtered = useMemo(() => {
    if (!items) return [];
    return items
      .filter((i) => filterKind === 'all' || i.kind === filterKind)
      .filter((i) => !updatesOnly || updates[contentKey(i)])
      .filter((i) => {
        const label = (i.resolved?.title || i.displayName).toLowerCase();
        return label.includes(search.toLowerCase());
      })
      .sort((a, b) => (a.resolved?.title || a.displayName).localeCompare(b.resolved?.title || b.displayName));
  }, [items, filterKind, search, updatesOnly, updates]);

  const counts = useMemo(() => {
    if (!items) return { all: 0, mod: 0, shader: 0, resourcepack: 0 };
    return {
      all: items.length,
      mod: items.filter((i) => i.kind === 'mod').length,
      shader: items.filter((i) => i.kind === 'shader').length,
      resourcepack: items.filter((i) => i.kind === 'resourcepack').length,
    };
  }, [items]);

  const addKind = filterKind === 'all' ? 'mod' : filterKind;

  return (
    <div
      className={`content-dropzone ${dragging ? 'dragging' : ''}`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {dragging && (
        <div className="content-dropzone-hint">
          <UploadIcon width={28} height={28} />
          <p>Отпустите, чтобы добавить {filterKind === 'all' ? 'файлы' : KIND_LABEL_PLURAL[filterKind]}</p>
        </div>
      )}
      <div className="content-toolbar">
        <div className="search-bar">
          <SearchIcon width={18} height={18} />
          <input placeholder={`Поиск (${counts.all} проектов)…`} value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <button className="btn" onClick={() => addFiles(addKind)}>
          <UploadIcon width={16} height={16} /> Добавить файлы
        </button>
        <button className="btn" onClick={() => setPresetModal('list')}>
          Пресеты
        </button>
        <button className="btn btn-primary" onClick={onFindProjects}>
          <SearchIcon width={16} height={16} /> Найти проекты
        </button>
      </div>

      {dropError && <div className="error-text" style={{ marginBottom: 12 }}>{dropError}</div>}

      <div className="filter-row">
        <div className="pill-tabs" style={{ marginBottom: 0 }}>
          <button className={`pill-tab ${filterKind === 'all' ? 'active' : ''}`} onClick={() => setFilterKind('all')}>Всё</button>
          <button className={`pill-tab ${filterKind === 'mod' ? 'active' : ''}`} onClick={() => setFilterKind('mod')}>Моды</button>
          <button className={`pill-tab ${filterKind === 'shader' ? 'active' : ''}`} onClick={() => setFilterKind('shader')}>Шейдеры</button>
          <button className={`pill-tab ${filterKind === 'resourcepack' ? 'active' : ''}`} onClick={() => setFilterKind('resourcepack')}>Текстурпаки</button>
        </div>
        <div className="filter-row-right">
          <button className="btn-text" onClick={checkAllUpdates} disabled={checkingAll || !items?.length}>
            <DownloadIcon width={15} height={15} /> {checkingAll ? 'Проверка…' : 'Проверить обновления'}
          </button>
          <button className="btn-text" onClick={load}>
            <RefreshIcon width={15} height={15} /> Перезагрузить
          </button>
        </div>
      </div>

      {error && <div className="error-text" style={{ marginBottom: 12 }}>{error}</div>}

      {(updateSummary || applyProgress) && (() => {
        const available = availableCount;
        return (
          <div className="update-bar">
            {applyProgress ? (
              <span>Обновление {applyProgress.done} из {applyProgress.total}…</span>
            ) : available > 0 ? (
              <>
                <span>Доступно обновлений: <strong>{available}</strong></span>
                <button className="btn btn-primary" onClick={applyAllUpdates}>
                  <DownloadIcon width={15} height={15} /> Обновить все ({available})
                </button>
                <button className="btn" onClick={() => setUpdateSummary(null)}>Отмена</button>
              </>
            ) : (
              <span>
                {updateSummary.failed ? `Не удалось обновить: ${updateSummary.failed}. ` : ''}
                {updateSummary.checked ? `Всё актуально (проверено проектов: ${updateSummary.checked}).` : 'Нечего проверять — обновления ищутся для проектов с Modrinth.'}
              </span>
            )}
            {!applyProgress && updateSummary?.skipped > 0 && (
              <span className="update-bar-note">CurseForge-проекты пропущены: {updateSummary.skipped}</span>
            )}
            {!applyProgress && (
              <button className="icon-btn" title="Скрыть" onClick={() => setUpdateSummary(null)}>✕</button>
            )}
          </div>
        );
      })()}
      {items === null ? (
        <div className="progress-label">Сканирование папки сборки…</div>
      ) : filtered.length === 0 ? (
        <div className="empty-state">
          <p>Ничего не найдено. Добавьте файлы или найдите проекты на Modrinth/CurseForge.</p>
        </div>
      ) : (
        <div className="content-table">
          <div className="content-table-head">
            <input
              type="checkbox"
              className="content-row-check"
              checked={selected.size > 0 && filtered.every((i) => selected.has(contentKey(i)))}
              onChange={(e) => setSelected(e.target.checked ? new Set(filtered.map(contentKey)) : new Set())}
            />
            {selected.size > 0 ? (
              <div style={{ gridColumn: '2 / span 2', display: 'flex', gap: 14, alignItems: 'center' }}>
                <span className="progress-label">Выбрано: {selected.size}</span>
                <button className="btn-text" onClick={() => bulkAction('enable')}>Включить</button>
                <button className="btn-text" onClick={() => bulkAction('disable')}>Отключить</button>
                <button className="btn-text" style={{ color: 'var(--danger)' }} onClick={() => bulkAction('delete')}>Удалить</button>
              </div>
            ) : (
              <>
                <span>Проект</span>
                <span className="content-row-version">Версия</span>
              </>
            )}
            <span style={{ textAlign: 'right' }}>{selected.size === 0 && 'Действия'}</span>
          </div>
          {filtered.map((item) => {
            const key = contentKey(item);
            const update = updates[key];
            const isBusy = busy.has(key);
            return (
              <div className={`content-row ${item.enabled ? '' : 'disabled-row'}`} key={key}>
                <input
                  type="checkbox"
                  className="content-row-check"
                  checked={selected.has(key)}
                  onChange={() => toggleSelected(key)}
                />
                <div
                  className={`content-row-project ${item.resolved?.projectId && onOpenProject ? 'clickable' : ''}`}
                  onClick={() => item.resolved?.projectId && onOpenProject?.(item.resolved.platform, String(item.resolved.projectId), item.kind)}
                  title={item.resolved?.projectId && onOpenProject ? 'Открыть страницу проекта' : undefined}
                >
                  {item.resolved?.icon ? (
                    <img className="content-row-icon" src={item.resolved.icon} alt="" />
                  ) : (
                    <div className="content-row-icon placeholder"><BoxIcon width={20} height={20} /></div>
                  )}
                  <div className="content-row-title-wrap">
                    <div className="content-row-title">{item.resolved?.title || item.displayName}</div>
                    <div className="content-row-sub">
                      {item.resolved ? (
                        <>
                          <span className={`platform-chip ${item.resolved.platform}`}>{item.resolved.platform === 'modrinth' ? 'MR' : 'CF'}</span>
                          {item.resolved.author && <span className="content-row-author">{item.resolved.author}</span>}
                        </>
                      ) : (
                        KIND_LABEL[item.kind]
                      )}
                    </div>
                  </div>
                </div>
                <div className="content-row-version">
                  <div className="content-row-version-num">{item.resolved?.versionNumber || '—'}</div>
                  <div className="content-row-filename">{item.filename}</div>
                </div>
                <div className="content-row-actions">
                  {update ? (
                    <button className="icon-btn accent" title={`Обновить до ${update.versionNumber}`} onClick={() => applyUpdate(item)} disabled={isBusy}>
                      <DownloadIcon width={17} height={17} />
                    </button>
                  ) : item.resolved?.platform === 'modrinth' ? (
                    <button className={`icon-btn ${isBusy ? 'spin' : ''}`} title="Проверить обновление" onClick={() => checkUpdate(item)} disabled={isBusy}>
                      <RefreshIcon width={17} height={17} />
                    </button>
                  ) : null}
                  <input
                    type="checkbox"
                    className="switch"
                    checked={item.enabled}
                    disabled={isBusy}
                    onChange={() => toggle(item)}
                    title={item.enabled ? 'Отключить' : 'Включить'}
                  />
                  <button className="icon-btn danger" title="Удалить" onClick={() => remove(item)} disabled={isBusy}>
                    <TrashIcon width={17} height={17} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {presetModal === 'list' && (
        <ModPresetsModal
          key={instance.id}
          instance={instance}
          items={items}
          onClose={() => setPresetModal(null)}
          onOptimize={() => setPresetModal('optimize')}
          onInstalled={load}
        />
      )}
      {presetModal === 'optimize' && (
        <OptimizeModal
          instance={instance}
          onClose={() => setPresetModal('list')}
          onInstalled={load}
        />
      )}
    </div>
  );
}
