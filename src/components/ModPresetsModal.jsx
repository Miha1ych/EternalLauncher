import { Fragment, useEffect, useRef, useState } from 'react';
import { CloseIcon, EditIcon, SearchIcon, TrashIcon } from './Icons.jsx';
import ProjectBrowser from './ProjectBrowser.jsx';
import ProjectPage from './ProjectPage.jsx';
import './ModPresetsModal.css';

const api = () => window.api.modPresets;
const keyOf = (mod) => `${mod.platform}:${mod.projectId}`;
const platformName = { modrinth: 'Modrinth', curseforge: 'CurseForge' };
const statusLabel = { add: 'К установке', have: 'Уже включён', enable: 'К включению', disable: 'К выключению', off: 'Выключен', blocked: 'Пропущен' };
const blank = { name: '', projects: [] };
const CONTENT_TYPES = [
  { id: 'mod', title: 'Моды', count: 'Модов' },
  { id: 'resourcepack', title: 'Текстурпаки', count: 'Текстурпаков' },
  { id: 'shader', title: 'Шейдеры', count: 'Шейдеров' },
];
const CONTENT_KIND_IDS = CONTENT_TYPES.map(({ id }) => id);
const kindOf = (project) => project.kind ?? 'mod';
const asPresetProject = (hit, kind) => ({ platform: hit.platform, projectId: String(hit.project_id), kind, title: hit.title });

function describePreset(projects) {
  return CONTENT_TYPES.map(({ id, count }) => {
    const total = projects.filter((project) => kindOf(project) === id).length;
    return total ? `${count}: ${total}` : '';
  }).filter(Boolean).join(' · ');
}

async function request(action) {
  try {
    const result = await action();
    if (!result.ok) throw new Error(result.error);
    return result;
  } catch (err) {
    throw new Error(err.message || 'Операцию не удалось выполнить.');
  }
}

function ProjectList({ projects, selected, onToggle, onRemove, plan }) {
  const results = new Map((plan?.rows || []).map((row) => [keyOf(row), row]));
  return (
    <div className="preset-mod-list">
      {CONTENT_TYPES.map(({ id, title }) => {
        const group = projects.filter((project) => kindOf(project) === id);
        if (!group.length) return null;
        return (
          <Fragment key={id}>
            <div className="preset-group-title">{title}</div>
            {group.map((project) => {
              const key = keyOf(project);
              const row = results.get(key);
              return (
                <div className={`opt-row${row?.action === 'blocked' ? ' opt-error' : ''}`} key={key}>
                  <label className="preset-mod-toggle">
                    <input type="checkbox" className="switch small" aria-label={project.title}
                      checked={selected.has(key)} onChange={() => onToggle(key)} />
                    <span className="opt-row-text">
                      <span className="opt-row-name">{project.title}</span>
                      <span className="preset-detail">{row?.reason || platformName[project.platform]}</span>
                    </span>
                  </label>
                  {row && <span className="opt-row-status">{statusLabel[row.action]}</span>}
                  <button type="button" className="icon-btn danger" title="Убрать из пресета"
                    aria-label={`Убрать из пресета: ${project.title}`} onClick={() => onRemove(key)}>
                    <TrashIcon width={16} height={16} />
                  </button>
                </div>
              );
            })}
          </Fragment>
        );
      })}
    </div>
  );
}

function EditPreset({ draft, setDraft, unknown, targetName, disabled, selected, onToggle, onRemove, onBrowse, plan }) {
  return (
    <fieldset className="preset-editor" disabled={disabled}>
      <label className="preset-name">
        <span className="preset-name-label">
          <span>Название</span>
          <span className="hint-text" title={targetName}>Сборка «{targetName}»</span>
        </span>
        <input aria-label="Название" value={draft.name} maxLength={80} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
      </label>
      <div className="preset-browse">
        <button type="button" className="btn" onClick={onBrowse}>
          <SearchIcon width={16} height={16} /> Добавить контент
        </button>
        {draft.projects.length > 0 && <span className="hint-text">Выбрано: {selected.size}</span>}
      </div>
      {!draft.projects.length && <p className="settings-block-hint">В каталоге есть моды, текстурпаки и шейдеры.</p>}
      {unknown.length > 0 && (
        <details className="settings-block-hint">
          <summary>Неопознанные файлы ({unknown.length}) не войдут в пресет</summary>
          <ul>{unknown.map((name) => <li key={name}>{name}</li>)}</ul>
        </details>
      )}
      {draft.projects.length > 0 && (
        <ProjectList projects={draft.projects} selected={selected} onToggle={onToggle} onRemove={onRemove} plan={plan} />
      )}
    </fieldset>
  );
}

export default function ModPresetsModal({ instance, items, onClose, onOptimize, onInstalled }) {
  const [presets, setPresets] = useState(null);
  const [screen, setScreen] = useState('list');
  const [draft, setDraft] = useState(blank);
  const [unknown, setUnknown] = useState([]);
  const [active, setActive] = useState(null);
  const [project, setProject] = useState(null);
  const dialogRef = useRef(null);
  const catalogScroll = useRef(0);
  const [selected, setSelected] = useState(new Set());
  const [plan, setPlan] = useState(null);
  const [pending, setPending] = useState(null);
  const busy = pending !== null;
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const installed = items || [];

  useEffect(() => {
    let alive = true;
    request(() => api().list()).then((res) => {
      if (alive) setPresets(res.presets);
    }).catch((err) => {
      if (alive) setError(err.message);
    });
    return () => { alive = false; };
  }, []);

  function toList() {
    setError('');
    setMessage('');
    setScreen('list');
  }

  function back() {
    if (busy) return;
    if (screen === 'list') onClose();
    else if (screen === 'catalog') {
      if (project) closeProject();
      else setScreen('edit');
    }
    else toList();
  }

  useEffect(() => {
    function onKey(event) {
      if (event.key === 'Escape' && !event.defaultPrevented) back();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  function wantsEnabled(mod) {
    const matches = installed.filter((item) => item.kind === kindOf(mod) && item.resolved && keyOf(item.resolved) === keyOf(mod));
    return matches.length === 0 || matches.some((item) => item.enabled);
  }

  function beginEdit(preset, skipped = []) {
    setError('');
    setMessage('');
    setDraft(preset);
    setSelected(new Set(preset.projects.filter(wantsEnabled).map(keyOf)));
    setPlan(null);
    setUnknown(skipped);
    setProject(null);
    setScreen('edit');
  }

  function removeProject(key) {
    setDraft((prev) => ({ ...prev, projects: prev.projects.filter((item) => keyOf(item) !== key) }));
    setSelected((prev) => new Set([...prev].filter((item) => item !== key)));
    setPlan(null);
    setMessage('');
  }

  function addProject(mod) {
    setDraft((prev) => ({
      ...prev,
      projects: [...prev.projects, mod],
    }));
    if (wantsEnabled(mod)) setSelected((prev) => new Set([...prev, keyOf(mod)]));
    setPlan(null);
    setMessage('');
  }

  function openProject(_id, type, _platform, hit) {
    catalogScroll.current = dialogRef.current?.scrollTop || 0;
    setProject(asPresetProject(hit, type));
  }

  function closeProject() {
    setProject(null);
    requestAnimationFrame(() => {
      if (dialogRef.current) dialogRef.current.scrollTop = catalogScroll.current;
    });
  }

  function projectAction(mod, compact = false) {
    const added = draft.projects.some((item) => keyOf(item) === keyOf(mod));
    const label = added ? 'Убрать из пресета' : 'Добавить в пресет';
    return (
      <button className={`btn ${added ? '' : 'btn-primary'} ${compact ? 'preset-catalog-add' : 'pp-install'}`}
        aria-pressed={added} aria-label={`${label}: ${mod.title}`} title={label}
        onClick={() => { if (added) removeProject(keyOf(mod)); else addProject(mod); }}>
        {added ? 'В пресете' : 'В пресет'}
      </button>
    );
  }

  function fromInstalled() {
    const projects = new Map();
    const skipped = [];
    for (const item of installed) {
      const ref = item.resolved;
      if (!ref?.projectId || !platformName[ref.platform]) {
        skipped.push(item.displayName);
        continue;
      }
      const mod = { platform: ref.platform, projectId: String(ref.projectId), kind: item.kind, title: ref.title || item.displayName };
      projects.set(keyOf(mod), mod);
    }
    beginEdit({ name: instance.name, projects: [...projects.values()] }, skipped);
  }

  function toggle(key) {
    setPlan(null);
    setMessage('');
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function run(operation, action) {
    if (busy) return;
    setPending(operation);
    setError('');
    try { await action(); }
    catch (err) { setError(err.message); }
    finally { setPending(null); }
  }

  async function saveDraft() {
    const { preset } = await request(() => api().save(draft));
    setPresets((prev) => draft.id ? prev.map((item) => item.id === draft.id ? preset : item) : [...prev, preset]);
    setDraft(preset);
    return preset;
  }

  function save() {
    run('save', async () => {
      await saveDraft();
      toList();
    });
  }

  function remove() {
    run('remove', async () => {
      await request(() => api().remove(active.id));
      setPresets((prev) => prev.filter((item) => item.id !== active.id));
      toList();
    });
  }

  function apply() {
    run('apply', async () => {
      setMessage('');
      setPlan(null);
      const preset = draft === presets.find((item) => item.id === draft.id) ? draft : await saveDraft();
      const next = await request(() => api().preview(instance.id, preset.id, [...selected]));
      setPlan(next);
      const skipped = next.rows.filter(({ action }) => action === 'blocked').length;
      if (next.actions.length === 0) {
        setMessage(skipped ? `Пропущено: ${skipped}.` : 'Сборка уже соответствует выбранным настройкам.');
        return;
      }
      const res = await request(() => api().apply(instance.id, next.token));
      const blocked = next.rows.filter(({ action }) => action === 'blocked');
      setPlan({ rows: blocked });
      setMessage(`Установлено: ${res.installed}. Включено: ${res.enabled}. Выключено: ${res.disabled}.${skipped ? ` Пропущено: ${skipped}.` : ''}`);
      onInstalled();
    });
  }

  const title = screen === 'catalog' ? 'Каталог'
    : screen === 'edit' ? (draft.id ? 'Редактировать пресет' : 'Новый пресет')
    : screen === 'delete' ? 'Удалить пресет?' : screen === 'list' ? 'Пресеты' : active.name;
  const fullSize = screen === 'edit';
  const canSave = !busy && !!draft.name.trim() && draft.projects.length > 0;

  return (
    <div className="modal-overlay" onClick={() => { if (!busy) onClose(); }}>
      <div className={`modal mod-presets${screen === 'catalog' ? ' mod-presets-catalog' : ''}${fullSize ? ' preset-mod-dialog' : ''}`}
        ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="mod-presets-title"
        onClick={(e) => e.stopPropagation()}>
        <div className="schem-detail-header">
          <h2 id="mod-presets-title">{title}</h2>
          <button className="icon-btn" aria-label="Закрыть" disabled={busy} onClick={onClose}><CloseIcon /></button>
        </div>
        {error && <div className="error-text" role="alert">{error}</div>}
        {message && <div className="progress-label" role="status">{message}</div>}
        {screen === 'list' && (
          <>
            <div className="preset-list">
              <button className="opt-row preset-optimization" disabled={instance.loader === 'vanilla'}
                title={instance.loader === 'vanilla' ? 'Для модов нужен Fabric, Quilt, Forge или NeoForge' : undefined} onClick={onOptimize}>
                <span className="opt-row-text">
                  <span className="opt-row-name">Оптимизация</span>
                  <span className="preset-detail">Готовый набор модов для FPS</span>
                </span>
                <span className="opt-row-status">Открыть</span>
              </button>
              {presets?.map((preset) => (
                <div className="opt-row preset-saved" key={preset.id}>
                  <button className="preset-open opt-row-text" onClick={() => beginEdit(preset)}>
                    <span className="opt-row-name">{preset.name}</span>
                    <span className="preset-detail">{describePreset(preset.projects)}</span>
                  </button>
                  <div className="preset-actions">
                    <button className="icon-btn" title="Изменить" aria-label={`Изменить «${preset.name}»`}
                      onClick={() => beginEdit(preset)}><EditIcon width={17} height={17} /></button>
                    <button className="icon-btn danger" title="Удалить" aria-label={`Удалить «${preset.name}»`}
                      onClick={() => { setMessage(''); setActive(preset); setScreen('delete'); }}><TrashIcon width={17} height={17} /></button>
                  </div>
                </div>
              ))}
            </div>
            {presets === null && !error && <p className="settings-block-hint">Читаю пресеты…</p>}
            <div className="modal-actions">
              <button className="btn" disabled={!presets || !installed.length} onClick={fromInstalled}>Сохранить контент сборки</button>
              <button className="btn btn-primary" disabled={!presets} onClick={() => beginEdit(blank)}>Новый пресет</button>
            </div>
          </>
        )}
        {screen === 'edit' && (
          <>
            {draft.projects.some((project) => kindOf(project) !== 'mod') &&
              <p className="settings-block-hint">Активные текстурпаки и шейдер выбираются в Minecraft.</p>}
            <EditPreset draft={draft} setDraft={setDraft} unknown={unknown} targetName={instance.name} disabled={busy}
              selected={selected} onToggle={toggle} onRemove={removeProject} onBrowse={() => setScreen('catalog')} plan={plan} />
            <div className="modal-actions">
              <button className="btn" disabled={busy} onClick={toList}>Назад</button>
              <button className="btn" disabled={!canSave} onClick={save}>Сохранить</button>
              <button className="btn btn-primary" title="Применить к выбранной сборке" disabled={!canSave} onClick={apply}>
                {pending === 'apply' ? 'Применяю…' : 'Применить'}
              </button>
            </div>
          </>
        )}
        {screen === 'catalog' && (
          <>
            <div className="preset-catalog-toolbar">
              <button className="btn" onClick={back}>{project ? 'Назад к результатам' : 'К пресету'}</button>
              <span className="hint-text" role="status">Выбрано: {draft.projects.length}</span>
            </div>
            <div className="preset-catalog-browser" hidden={!!project}>
              <ProjectBrowser allowedTypes={CONTENT_KIND_IDS} onOpenProject={openProject} allowCurseForgeShaders
                renderProjectAction={(hit, type) => projectAction(asPresetProject(hit, type), true)} />
            </div>
            {project && <ProjectPage platform={project.platform} projectId={project.projectId} type={project.kind}
              instances={[instance]} embedded presetAction={projectAction(project)} />}
          </>
        )}
        {screen === 'delete' && (
          <>
            <p className="settings-block-hint">«{active.name}» исчезнет из списка пресетов.</p>
            <div className="modal-actions">
              <button className="btn" disabled={busy} onClick={toList}>Отмена</button>
              <button className="btn btn-primary" disabled={busy} onClick={remove}>Удалить пресет</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
