// Модель плаща использует просмотрщик скинов с невидимым персонажем.
import { useEffect, useRef, useState } from 'react';
import { SkinViewer } from 'skinview3d';
import { loadImage } from 'skinview-utils';
import { Box3, Group, PointLight, Vector3 } from 'three';
import { disposeViewer } from '../utils/disposeViewer.js';

export default function PremiumCape({ texture, turn = 1 }) {
  const canvasRef = useRef(null);
  const [previewFailed, setPreviewFailed] = useState(false);

  useEffect(() => {
    if (!canvasRef.current) return undefined;
    let viewer;
    let raf = 0;
    let dead = false;
    try {
      viewer = new SkinViewer({ canvas: canvasRef.current, width: 134, height: 222, fov: 34, zoom: 1.55 });
      viewer.controls.enableRotate = false;
      viewer.controls.enableZoom = false;
      viewer.controls.enablePan = false;
      viewer.autoRotate = false;
      const player = viewer.playerObject;
      player.skin.visible = false; // персонажа нет — виден только плащ
      // Плащ висит позади центра персонажа, поэтому вращаем не персонажа, а «ось» (pivot), совмещённую с центром плаща.
      const pivot = new Group();
      viewer.scene.remove(player);
      pivot.add(player);
      viewer.scene.add(pivot);
      loadImage(texture).then((image) => {
        if (dead) return;
        viewer.loadCape(image);
        player.cape.rotation.x = 0; // по умолчанию плащ откинут на 10° — для витрины он должен висеть ровно
        // Центр плаща считаем в неповёрнутом виде (цикл анимации уже мог повернуть pivot), иначе плащ съедет в сторону
        const angle = pivot.rotation.y;
        pivot.rotation.y = 0;
        player.position.set(0, 0, 0);
        pivot.updateMatrixWorld(true);
        const c = new Box3().setFromObject(player.cape).getCenter(new Vector3());
        player.position.set(-c.x, -c.y, -c.z);
        pivot.rotation.y = angle;
      }).catch(() => { if (!dead) setPreviewFailed(true); });
      const glow = new PointLight(0xffd27a, 2.4, 140);
      viewer.scene.add(glow);
      const t0 = performance.now();
      const loop = () => {
        if (dead) return;
        const t = (performance.now() - t0) / 1000;
        // Не крутится: стоит рисунком к нам, чуть под углом (π — лицевая сторона к зрителю), едва заметно покачивается
        pivot.rotation.y = Math.PI + turn * (0.32 + Math.sin(t * 0.8) * 0.04);
        // свет облетает плащ, поэтому складки и края по очереди вспыхивают
        glow.position.set(Math.cos(t * 1.5) * 20, Math.sin(t * 0.9) * 10, Math.sin(t * 1.5) * 20 + 4);
        glow.intensity = 2.2 + Math.sin(t * 2.2) * 0.8;
        raf = requestAnimationFrame(loop);
      };
      raf = requestAnimationFrame(loop);
    } catch {
      setPreviewFailed(true);
    }
    return () => {
      dead = true;
      cancelAnimationFrame(raf);
      disposeViewer(viewer);
    };
  }, [previewFailed, texture, turn]);

  return (
    <div className="pm-cape">
      <div className="pm-cape-glow" />
      {previewFailed
        ? <div className="pm-cape-flat" style={{ backgroundImage: `url("${texture}")` }} />
        : <canvas ref={canvasRef} />}
    </div>
  );
}
