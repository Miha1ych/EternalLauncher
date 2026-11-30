// Снос 3D-просмотрщика skinview3d. viewer.dispose() / renderer.dispose() освобождают ресурсы three, но сам WebGL-контекст
// живет, пока его не соберет сборщик мусора, а у Chromium их лимит (~16 на окно): открыв несколько раз экран со скином,
// получаешь «Too many active WebGL contexts» и пустой холст. forceContextLoss отдает контекст сразу.
export function disposeViewer(viewer) {
  if (!viewer) return;
  const renderer = viewer.renderer;
  try { viewer.dispose(); } catch { /* уже снесен */ }
  // В dev React StrictMode снимает эффект и тут же заводит его снова на ТОМ ЖЕ <canvas>: потерянный контекст на нем уже не
  // воскресить, холст остался бы пустым. В сборке StrictMode нет, там холст после сноса не переиспользуется.
  if (import.meta.env?.DEV) return;
  try { renderer?.forceContextLoss?.(); } catch { /* контекста уже нет */ }
}
