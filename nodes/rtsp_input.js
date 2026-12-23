(function() {
  window.NodeDefaults.rtsp_input = {
    rtsp_url: ''
  };

  window.NodeRenderers.rtsp_input = function(node, body, el) {
    const pins = window.App.createPinsLayout(node, [], [
      { name: 'image', label: 'Image' }
    ]);
    body.appendChild(pins);

    // 1. RTSP URL input
    const urlInput = window.App.createInputField(
      'RTSP URL',
      'text',
      node.properties.rtsp_url || '',
      (v) => {
        node.properties.rtsp_url = v;
        window.App.saveCanvas();
      }
    );
    const inputEl = urlInput.querySelector('input');
    if (inputEl) {
      inputEl.placeholder = 'rtsp://user:pass@ip:554/stream';
    }
    body.appendChild(urlInput);

    // 2. Play / Stop controls + live status badge
    const ctrlRow = document.createElement('div');
    ctrlRow.style.cssText = 'display:flex; align-items:center; gap:8px;';

    const playBtn = document.createElement('button');
    playBtn.className = 'btn btn-secondary';
    playBtn.style.cssText = 'padding:5px 12px; font-size:0.75rem; font-weight:700; border:none; border-radius:6px; cursor:pointer; color:#fff; white-space:nowrap; transition:background 0.15s;';

    const statusBadge = document.createElement('span');
    statusBadge.style.cssText = 'flex:1; min-width:0; font-size:0.7rem; color:var(--text-muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;';
    statusBadge.textContent = 'Idle';

    ctrlRow.append(playBtn, statusBadge);
    body.appendChild(ctrlRow);

    // 3. Live Preview Container (below controls, fills remaining node space on resize)
    const previewContainer = document.createElement('div');
    previewContainer.className = 'preview-container rtsp-preview-box';
    previewContainer.id = `preview-container-${node.id}`;
    previewContainer.style.cssText = 'width:100%; min-height:150px; flex:1; display:flex; align-items:center; justify-content:center; position:relative; overflow:hidden; background:#070b14; border:1px solid var(--border); border-radius:8px; box-sizing:border-box;';

    const previewPlaceholder = document.createElement('span');
    previewPlaceholder.className = 'preview-placeholder';
    previewPlaceholder.textContent = 'Klik ▶ Play untuk preview live RTSP';

    const previewImg = document.createElement('img');
    previewImg.className = 'preview-img';
    previewImg.id = `rtsp-preview-img-${node.id}`;
    previewImg.style.cssText = 'width:100%; height:100%; object-fit:contain; display:none;';
    previewImg.draggable = false;

    previewContainer.append(previewPlaceholder, previewImg);
    body.appendChild(previewContainer);

    let isPlaying = false;
    let streamToken = 0;
    let statusTimer = null;

    function updateButtonVisual(playing) {
      isPlaying = playing;
      if (playing) {
        playBtn.textContent = '⏹ Stop';
        playBtn.style.background = '#ef4444';
      } else {
        playBtn.textContent = '▶ Play';
        playBtn.style.background = '#10b981';
      }
    }

    function stopPolling() {
      if (statusTimer) {
        clearInterval(statusTimer);
        statusTimer = null;
      }
    }

    function applyStatusUI(d) {
      if (!d.running) {
        updateButtonVisual(false);
        stopPolling();
        previewImg.removeAttribute('src');
        previewImg.style.display = 'none';
        previewPlaceholder.style.display = 'block';
        statusBadge.style.color = 'var(--text-muted)';
        statusBadge.textContent = 'Idle';
        return;
      }
      if (d.status === 'live') {
        statusBadge.style.color = '#34d399';
        statusBadge.textContent = `● Live • ${d.fps} fps • ${d.width}x${d.height}`;
        statusBadge.title = statusBadge.textContent;
      } else if (d.status === 'waiting_keyframe') {
        statusBadge.style.color = '#fbbf24';
        statusBadge.textContent = 'Waiting for keyframe (SPS/PPS)...';
        statusBadge.title = 'Menunggu IDR keyframe pertama dari kamera RTSP';
      } else if (d.status === 'connecting') {
        statusBadge.style.color = '#fbbf24';
        statusBadge.textContent = 'Connecting...';
        statusBadge.title = 'Connecting to RTSP stream...';
      } else if (d.status === 'error') {
        statusBadge.style.color = '#f87171';
        statusBadge.textContent = d.error || 'Stream error';
        statusBadge.title = d.error || 'Stream error';
      }
    }

    async function pollStatus(myToken) {
      if (!document.body.contains(el) || myToken !== streamToken || !isPlaying) {
        stopPolling();
        return;
      }
      try {
        const r = await fetch(`/api/rtsp/status/${encodeURIComponent(node.id)}`);
        if (!r.ok || myToken !== streamToken) return;
        const d = await r.json();
        if (myToken !== streamToken) return;
        applyStatusUI(d);
      } catch (e) {}
    }

    function attachPreview(myToken) {
      previewPlaceholder.style.display = 'none';
      previewImg.style.display = 'block';
      previewImg.src = `/api/rtsp/mjpeg/${encodeURIComponent(node.id)}?t=${Date.now()}`;
      stopPolling();
      statusTimer = setInterval(() => pollStatus(myToken), 700);
      pollStatus(myToken);
    }

    async function startStream() {
      const url = (node.properties.rtsp_url || '').trim();
      if (!url) {
        window.App.showToast('Masukkan RTSP URL terlebih dahulu.', 'warning');
        return;
      }
      const myToken = ++streamToken;
      updateButtonVisual(true);
      statusBadge.style.color = '#fbbf24';
      statusBadge.textContent = 'Connecting...';

      try {
        const r = await fetch('/api/rtsp/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ node_id: node.id, rtsp_url: url })
        });
        const d = await r.json();
        if (myToken !== streamToken) {
          // User clicked Stop while start request was in flight — ensure backend is stopped
          fetch('/api/rtsp/stop', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ node_id: node.id })
          }).catch(() => {});
          return;
        }
        if (!r.ok || !d.success) {
          throw new Error(d.detail || 'Gagal memulai stream RTSP');
        }
        attachPreview(myToken);
      } catch (err) {
        if (myToken !== streamToken) return;
        updateButtonVisual(false);
        previewImg.removeAttribute('src');
        previewImg.style.display = 'none';
        previewPlaceholder.style.display = 'block';
        statusBadge.style.color = '#f87171';
        statusBadge.textContent = err.message;
        window.App.showToast('RTSP Error: ' + err.message, 'error');
      }
    }

    async function stopStream() {
      ++streamToken;
      updateButtonVisual(false);
      stopPolling();
      // Abort browser MJPEG connection immediately
      previewImg.removeAttribute('src');
      previewImg.src = '';
      previewImg.style.display = 'none';
      previewPlaceholder.style.display = 'block';
      statusBadge.style.color = 'var(--text-muted)';
      statusBadge.textContent = 'Stopping...';
      try {
        await fetch('/api/rtsp/stop', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ node_id: node.id })
        });
      } catch (e) {}
      if (!isPlaying) {
        statusBadge.textContent = 'Idle';
      }
    }

    playBtn.onclick = (e) => {
      e.stopPropagation();
      if (isPlaying) {
        stopStream();
      } else {
        startStream();
      }
    };

    // Initial UI state: sync with backend status without auto-starting a new RTSP connection
    updateButtonVisual(false);
    fetch(`/api/rtsp/status/${encodeURIComponent(node.id)}`)
      .then(r => r.ok ? r.json() : null)
      .then(d => {
        if (!d || !document.body.contains(el)) return;
        if (d.running) {
          const myToken = ++streamToken;
          updateButtonVisual(true);
          attachPreview(myToken);
        }
      })
      .catch(() => {});
  };
})();
