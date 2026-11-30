import { BoxIcon, DownloadIcon, HeartIcon } from './Icons.jsx';
import { formatCount } from '../api/modrinth.js';
import { PLATFORM_CHIP } from '../utils/platforms.js';

const versionOrder = new Intl.Collator('en', { numeric: true });

export default function ModRow({ project, onClick, action }) {
  const gameVersions = action ? (project.game_versions || project.versions || []).filter((v) => /^\d/.test(v)) : [];
  const latest = [...new Set(gameVersions)].sort((a, b) => versionOrder.compare(b, a));
  const content = (
    <>
      {project.icon_url
        ? <img className="mod-row-icon" src={project.icon_url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} />
        : <span className="mod-row-icon mod-row-placeholder"><BoxIcon width={24} height={24} /></span>}
      <div className="mod-row-info">
        <div className="mod-row-title">
          <span className="mod-row-name" title={action ? project.title : undefined}>{project.title}</span>
          <span className={`platform-chip ${project.platform}`}>{PLATFORM_CHIP[project.platform] || 'CF'}</span>
        </div>
        <div className="mod-row-desc">{project.description}</div>
        {action && (project.author || latest.length > 0) && (
          <div className="mod-row-meta">
            {project.author && <span>от {project.author}</span>}
            {latest.length > 0 && <span>Minecraft {latest.slice(0, 3).join(', ')}{latest.length > 3 ? ` +${latest.length - 3}` : ''}</span>}
          </div>
        )}
      </div>
    </>
  );
  return (
    <div className={`mod-row${action ? ' mod-row-with-action' : ''}`} onClick={action ? undefined : onClick}>
      {action ? <button className="mod-row-link" onClick={onClick} aria-label={`Открыть ${project.title}`}>{content}</button> : content}
      <div className="mod-row-stats">
        <span><DownloadIcon width={14} height={14} /> {formatCount(project.downloads || 0)}</span>
        <span><HeartIcon width={14} height={14} /> {formatCount(project.follows || 0)}</span>
      </div>
      {action}
    </div>
  );
}
