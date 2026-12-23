(function () {
  window.NodeDefaults.save_video = { fps: 30 };
  window.App.updateVideoExport = (event) => {
    document.getElementById(event.node_id)?.dispatchEvent(new CustomEvent('video-export', { detail: event }));
  };

  window.NodeRenderers.save_video = function (node, body, el) {
    body.appendChild(window.App.createPinsLayout(node, [
      { name: 'image', label: 'Image' },
      { name: 'annotation', label: 'Annotation', optional: true },
      { name: 'class', label: 'Class', optional: true }
    ], []));

    const fpsLabel = document.createElement('label');
    fpsLabel.className = 'field-group';
    const caption = document.createElement('span');
    caption.className = 'field-label';
    caption.textContent = 'FPS Output';
    const fps = document.createElement('input');
    fps.className = 'field-input';
    fps.type = 'number';
    fps.min = '0.01';
    fps.max = '240';
    fps.step = 'any';
    fps.value = node.properties.fps ?? 30;
    fps.oninput = () => {
      node.properties.fps = fps.value === '' ? '' : fps.valueAsNumber;
      window.App.saveCanvas();
    };
    fpsLabel.append(caption, fps);

    const status = document.createElement('div');
    status.className = 'tracker-status';
    status.setAttribute('role', 'status');
    const link = document.createElement('a');
    link.className = 'tracker-button video-export-link';
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = 'Buka MP4';
    body.append(fpsLabel, status, link);

    let runId = -1;
    let state = 'idle';
    let timer;
    function showResult(result) {
      link.hidden = !result?.file;
      if (!result?.file) return;
      link.href = `/api/save-video/media/${encodeURIComponent(result.file)}`;
      link.title = `video/exports/${result.file}`;
      status.textContent = `${result.frames} frame · ${result.fps} FPS`;
    }

    function applyStatus(data) {
      if (!data || data.run_id < runId) return;
      if (data.run_id === runId && state !== 'recording' && data.state === 'recording') return;
      runId = data.run_id;
      state = data.state;
      clearTimeout(timer);
      if (state === 'recording') {
        status.textContent = 'Merekam frame…';
        timer = setTimeout(refresh, 800);
      } else if (state === 'ready') {
        const { file, fps, frames } = data;
        if (node.properties.last_export?.file !== file) {
          node.properties.last_export = { file, fps, frames };
          window.App.saveCanvas();
        }
        showResult(node.properties.last_export);
      } else {
        status.textContent = data.message || 'Belum ada frame untuk disimpan.';
      }
    }

    async function refresh() {
      if (!el.isConnected) return;
      try {
        const response = await fetch(`/api/save-video/status/${encodeURIComponent(node.id)}`, { cache: 'no-store' });
        if (response.ok) applyStatus(await response.json());
      } catch {
        if (state === 'recording') timer = setTimeout(refresh, 800);
      }
    }

    status.textContent = 'Menunggu flow';
    showResult(node.properties.last_export);
    el.addEventListener('video-export', (event) => applyStatus(event.detail));
    setTimeout(refresh, 0);
  };
})();
