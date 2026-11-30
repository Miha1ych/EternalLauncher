import { useEffect } from 'react';
import { loadImage } from 'skinview-utils';

export function previewCape(viewer, customCapeId, customCapeUrl, mojangCapeUrl, readImage = loadImage) {
  // A selected Eternal cape takes priority even while its catalog entry is loading.
  const url = customCapeId ? customCapeUrl : mojangCapeUrl;
  viewer.loadCape(null);
  if (!url) return undefined;

  // Passing a URL to SkinViewer would apply the texture as soon as it arrived,
  // even if the selection had changed or the viewer had been disposed.
  let active = true;
  readImage(url).then((image) => {
    if (active) viewer.loadCape(image);
  }).catch(() => {});
  return () => { active = false; };
}

export function useCapePreview(viewerRef, customCapeId, customCapeUrl, mojangCapeUrl) {
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer) return undefined;
    return previewCape(viewer, customCapeId, customCapeUrl, mojangCapeUrl);
  }, [viewerRef, customCapeId, customCapeUrl, mojangCapeUrl]);
}
