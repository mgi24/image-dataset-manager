(function() {
  window.NodeDefaults.ai_queueing = {
    worker_count: 1,
    max_retries: 3,
    paused: false,
    progress_pct: 0,
    last_preview: null,
    last_logs: null,
    preview_width: 320,
    preview_height: 180,
    logs_height: 60
  };

  window.NodeRenderers.ai_queueing = function(node, body, el) {
    const wCount = node.properties.worker_count || 1;
    const inputs = [
      { name: 'image', label: 'Image' },
      { name: 'processed_annotation', label: 'Processed annotation' },
      { name: 'original_annotate', label: 'Original annotate', optional: true }
    ];
    for (let i = 1; i <= wCount; i++) {
      inputs.push({ name: `worker_output_${i}`, label: `Worker Output ${i}` });
    }

    const outputs = [
      { name: 'image', label: 'Image' },
      { name: 'annotation', label: 'Annotation' },
      { name: 'failed_image', label: 'Failed Image' },
      { name: 'failed_annotation', label: 'Failed Annotation' }
    ];
    for (let i = 1; i <= wCount; i++) {
      outputs.push({ name: `worker_input_${i}`, label: `Worker Input ${i}` });
    }

    // --- Floating Progress Banner Above Node ---
    const pct = typeof node.properties.progress_pct === 'number' 
      ? Math.min(100, Math.max(0, node.properties.progress_pct))
      : (node.properties.last_logs && (node.properties.last_logs.includes('finished') || node.properties.last_logs.includes('Queue finished')) ? 100 : 0);
    const isProcessing = !!node.properties.is_processing;
    const isPaused = !!node.properties.paused;
    const hasError = !!node.properties._has_error;

    const topProgress = document.createElement('div');
    topProgress.className = 'ai-queueing-top-progress';
    topProgress.style.cssText = `
      position: absolute;
      top: -36px;
      left: 0;
      right: 0;
      height: 28px;
      background: rgba(15, 23, 42, 0.94);
      backdrop-filter: blur(8px);
      border: 1px solid ${hasError ? '#ef4444' : isPaused ? '#f59e0b' : isProcessing ? '#3b82f6' : pct === 100 ? '#10b981' : 'var(--border)'};
      border-radius: 8px;
      padding: 0 10px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      box-shadow: 0 4px 14px rgba(0, 0, 0, 0.5), 0 0 12px ${hasError ? 'rgba(239, 68, 68, 0.4)' : isProcessing ? 'rgba(59, 130, 246, 0.4)' : 'transparent'};
      z-index: 10;
      pointer-events: none;
      font-size: 0.72rem;
      font-weight: 700;
      box-sizing: border-box;
    `;

    // Left Status Label
    const statusLabel = document.createElement('div');
    statusLabel.style.cssText = 'display:flex; align-items:center; gap:5px; white-space:nowrap; flex-shrink:0;';
    if (hasError) {
      statusLabel.style.color = '#f87171';
      statusLabel.innerHTML = '⚠️ Error';
    } else if (isPaused) {
      statusLabel.style.color = '#fbbf24';
      statusLabel.innerHTML = '⏸️ Paused';
    } else if (isProcessing) {
      statusLabel.style.color = '#38bdf8';
      const procInfo = (typeof node.properties.processed_count === 'number' && typeof node.properties.total_count === 'number' && node.properties.total_count > 0)
        ? ` (${node.properties.processed_count}/${node.properties.total_count})`
        : '';
      statusLabel.innerHTML = `<span class="processing-spinner" style="width:7px; height:7px; border:1.5px solid #38bdf8; border-top-color:transparent; border-radius:50%; display:inline-block; vertical-align:middle; animation: spin 1s linear infinite;"></span> Queueing${procInfo}...`;
    } else if (pct === 100) {
      statusLabel.style.color = '#34d399';
      statusLabel.innerHTML = '✓ Complete';
    } else {
      statusLabel.style.color = 'var(--text-muted)';
      statusLabel.innerHTML = '⚡ Queue Progress';
    }

    // Center Progress Track
    const track = document.createElement('div');
    track.style.cssText = 'flex:1; height:6px; background:rgba(255,255,255,0.08); border-radius:3px; overflow:hidden; border:1px solid rgba(255,255,255,0.05); min-width:40px;';

    const fill = document.createElement('div');
    const fillBg = hasError ? '#ef4444' : isPaused ? '#f59e0b' : pct === 100 ? '#10b981' : 'linear-gradient(90deg, #3b82f6, #10b981)';
    fill.style.cssText = `
      width: ${pct}%;
      height: 100%;
      background: ${fillBg};
      border-radius: 3px;
      transition: width 0.3s ease;
      box-shadow: ${isProcessing ? '0 0 8px rgba(56, 189, 248, 0.6)' : 'none'};
    `;
    track.appendChild(fill);

    // Right Percentage Label
    const pctLabel = document.createElement('div');
    const pctColor = hasError ? '#f87171' : isPaused ? '#fbbf24' : pct === 100 ? '#34d399' : isProcessing ? '#38bdf8' : 'var(--text-muted)';
    pctLabel.style.cssText = `
      color: ${pctColor};
      font-weight: 800;
      font-family: monospace;
      font-size: 0.78rem;
      min-width: 38px;
      text-align: right;
      flex-shrink: 0;
    `;
    pctLabel.textContent = `${Math.round(pct)}%`;

    topProgress.append(statusLabel, track, pctLabel);
    el.appendChild(topProgress);

    const pins = window.App.createPinsLayout(node, inputs, outputs);
    body.appendChild(pins);

    // Warning label below original_annotate
    const warningText = document.createElement('div');
    warningText.style.cssText = 'color:#f87171; font-size:0.62rem; padding: 2px 8px; line-height: 1.25; margin-bottom: 6px; font-style: italic; border-left: 2px solid #ef4444; background: rgba(239, 68, 68, 0.08); border-radius: 3px;';
    warningText.textContent = 'Warning: Hanya connect original annotate ke node input (jika ada)';
    body.appendChild(warningText);

    // Pause / Resume and settings row
    const ctrlGroup = document.createElement('div');
    ctrlGroup.className = 'field-group';
    ctrlGroup.style.cssText = 'display:flex; flex-direction:column; gap:6px; border:1px solid var(--border); border-radius:6px; padding:8px; background:rgba(255,255,255,0.02);';
    
    const btnRow = document.createElement('div');
    btnRow.style.cssText = 'display:flex; gap:6px; align-items:center;';
    
    const pauseBtn = document.createElement('button');
    pauseBtn.className = 'btn';
    pauseBtn.style.cssText = 'flex:1; padding:4px 10px; font-size:0.75rem; display:flex; align-items:center; justify-content:center; gap:6px; font-weight:700; transition:all 0.15s ease;';
    
    if (node.properties.paused) {
      pauseBtn.innerHTML = '🟢 Resume';
      pauseBtn.style.background = '#10b981';
      pauseBtn.title = 'Lanjutkan antrean AI';
    } else {
      pauseBtn.innerHTML = '⏸️ Pause';
      pauseBtn.style.background = isProcessing ? '#ef4444' : '#374151';
      pauseBtn.title = isProcessing ? 'Jeda antrean AI yang sedang berjalan' : 'Jeda antrean';
    }
    
    pauseBtn.onclick = async (e) => {
      e.preventDefault();
      node.properties.paused = !node.properties.paused;
      await window.App.saveCanvas();
      try {
        await fetch('/api/ai-queue/pause-toggle', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ node_id: node.id, paused: node.properties.paused })
        });
      } catch (err) {
        console.warn('Failed to sync pause toggle:', err);
      }
      window.App.refreshNodeDOM(node);
    };

    btnRow.appendChild(pauseBtn);
    
    // Retries input
    const retriesRow = window.App.createInputField('Max Retries', 'number', node.properties.max_retries || 3, (v) => {
      node.properties.max_retries = parseInt(v) || 3;
      window.App.saveCanvas();
    });
    retriesRow.style.cssText = 'flex:1.2; margin:0;';
    
    btnRow.appendChild(retriesRow);
    ctrlGroup.appendChild(btnRow);
    body.appendChild(ctrlGroup);

    // Resizable Preview frame
    const previewContainer = document.createElement('div');
    previewContainer.className = 'preview-container resizable-box';
    previewContainer.id = `preview-container-${node.id}`;
    previewContainer.style.cssText = 'overflow-y: auto; display: flex; flex-direction: column; gap: 4px; padding: 6px; align-items: stretch; justify-content: flex-start; margin-top: 6px;';
    if (node.properties.preview_width) {
      previewContainer.style.width = node.properties.preview_width + 'px';
    }
    if (node.properties.preview_height) {
      previewContainer.style.height = node.properties.preview_height + 'px';
    }
    previewContainer.onmouseup = () => {
      if (previewContainer.clientHeight) {
        node.properties.preview_height = previewContainer.clientHeight;
      }
      if (previewContainer.clientWidth) {
        node.properties.preview_width = previewContainer.clientWidth;
      }
      window.App.saveCanvas();
    };
    
    body.appendChild(previewContainer);

    // Logs console
    const logsConsole = document.createElement('div');
    logsConsole.className = 'yolo-logs-console';
    logsConsole.id = `yolo-logs-${node.id}`;
    logsConsole.style.cssText = 'height:60px; font-family:monospace; font-size:0.7rem; background:#070a13; border:1px solid var(--border); border-radius:6px; padding:6px; color:#34d399; overflow-y:auto; box-sizing:border-box; margin-top:4px; font-weight:normal; line-height:1.2; resize:vertical;';
    if (node.properties.logs_height) {
      logsConsole.style.height = node.properties.logs_height + 'px';
      logsConsole.style.maxHeight = 'none';
    }
    logsConsole.onmouseup = () => {
      if (logsConsole.clientHeight) {
        node.properties.logs_height = logsConsole.clientHeight;
        window.App.saveCanvas();
      }
    };
    logsConsole.innerHTML = node.properties.last_logs || '<div style="color:var(--text-muted);">No logs available. Run flow to see output.</div>';
    
    body.appendChild(logsConsole);
    
    if (node.properties.node_width) {
      el.style.width = node.properties.node_width + 'px';
    }
    el.onmouseup = () => {
      if (el.clientWidth) {
        node.properties.node_width = el.clientWidth;
        window.App.saveCanvas();
      }
    };
    
    setTimeout(() => {
      window.App.renderPreviewContent(node.id, node.properties.last_preview);
    }, 0);
  };
})();
