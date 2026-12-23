(function() {
  window.NodeDefaults.ai_queueing = {
    worker_count: 1,
    max_retries: 3,
    paused: false,
    progress_pct: 0,
    ai_history: [],
    last_logs: null,
    logs_height: 60,
    history_height: 160,
    history_width: null,
    node_width: null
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
        ? ` (Konflik ${node.properties.processed_count}/${node.properties.total_count})`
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

    // --- AI Answers Resolution History Panel (Resizable) ---
    const historyGroup = document.createElement('div');
    historyGroup.className = 'field-group ai-history-group';
    historyGroup.style.cssText = 'margin-top: 6px; border: 1px solid rgba(255,255,255,0.08); border-radius: 6px; padding: 6px; background: rgba(15, 23, 42, 0.6); width: 100%; box-sizing: border-box;';

    const historyHeader = document.createElement('div');
    historyHeader.style.cssText = 'display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px; font-size: 0.72rem; font-weight: bold; color: #94a3b8; user-select: none;';
    
    const historyList = Array.isArray(node.properties.ai_history) ? node.properties.ai_history : [];
    const validCount = historyList.filter(h => h.valid).length;
    const badgeText = historyList.length > 0 ? `${validCount}/${historyList.length} Konflik` : '0 Konflik';
    
    historyHeader.innerHTML = `
      <span style="display:flex; align-items:center; gap:5px; color:#38bdf8;">
        📜 <span>AI Answer History</span>
        <span style="font-size:0.65rem; background:rgba(56,189,248,0.2); color:#38bdf8; padding:1px 6px; border-radius:10px; font-weight:normal;">${badgeText}</span>
      </span>
      <span style="font-size:0.65rem; color:var(--text-muted); font-weight:normal;">(Frame Aktif)</span>
    `;
    historyGroup.appendChild(historyHeader);

    const historyContainer = document.createElement('div');
    historyContainer.className = 'ai-history-container resizable-box';
    historyContainer.id = `history-container-${node.id}`;
    historyContainer.style.cssText = `
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding-right: 2px;
      resize: both;
      min-height: 80px;
      min-width: 280px;
      box-sizing: border-box;
      background: rgba(6, 10, 20, 0.4);
      border-radius: 4px;
      padding: 4px;
    `;

    if (node.properties.history_height) {
      historyContainer.style.height = node.properties.history_height + 'px';
      historyContainer.style.maxHeight = 'none';
    } else {
      historyContainer.style.height = '160px';
    }

    if (node.properties.history_width) {
      historyContainer.style.width = node.properties.history_width + 'px';
    }

    historyContainer.onmouseup = () => {
      if (historyContainer.clientHeight) {
        node.properties.history_height = historyContainer.clientHeight;
      }
      if (historyContainer.clientWidth) {
        node.properties.history_width = historyContainer.clientWidth;
      }
      if (el.clientWidth) {
        node.properties.node_width = el.clientWidth;
      }
      window.App.saveCanvas();
    };

    if (historyList.length === 0) {
      const emptyNotice = document.createElement('div');
      emptyNotice.style.cssText = 'font-size: 0.68rem; color: var(--text-muted); text-align: center; padding: 16px 4px; font-style: italic;';
      emptyNotice.textContent = 'Belum ada keputusan AI pada frame ini.';
      historyContainer.appendChild(emptyNotice);
    } else {
      historyList.forEach((item, idx) => {
        const itemCard = document.createElement('div');
        itemCard.style.cssText = `
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 6px;
          padding: 5px 8px;
          border-radius: 4px;
          background: ${item.valid ? 'rgba(16, 185, 129, 0.08)' : 'rgba(239, 68, 68, 0.08)'};
          border: 1px solid ${item.valid ? 'rgba(16, 185, 129, 0.25)' : 'rgba(239, 68, 68, 0.25)'};
          font-size: 0.7rem;
          width: 100%;
          box-sizing: border-box;
        `;

        // Left side: Thumbnail + Info
        const leftSide = document.createElement('div');
        leftSide.style.cssText = 'display: flex; align-items: center; gap: 6px; flex: 1; min-width: 0;';

        if (item.thumbnail) {
          const thumb = document.createElement('img');
          thumb.src = `data:image/jpeg;base64,${item.thumbnail}`;
          thumb.style.cssText = 'width: 34px; height: 34px; object-fit: contain; background: #000; border-radius: 3px; border: 1px solid rgba(255,255,255,0.1); flex-shrink: 0;';
          leftSide.appendChild(thumb);
        }

        const infoCol = document.createElement('div');
        infoCol.style.cssText = 'display: flex; flex-direction: column; gap: 1px; min-width: 0; flex: 1;';
        
        const topText = document.createElement('div');
        topText.style.cssText = 'display: flex; align-items: center; gap: 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;';
        topText.innerHTML = `
          <span style="font-weight: 700; color: #e2e8f0;">Konflik #${item.conflict_index || (idx+1)}</span>
          <span style="color: ${item.valid ? '#34d399' : '#f87171'}; font-weight: 600;">${item.valid ? `✓ Pilihan ${item.choice}` : '✗ Gagal'}</span>
        `;

        const subText = document.createElement('div');
        subText.style.cssText = 'font-size: 0.64rem; color: var(--text-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;';
        subText.textContent = item.valid ? `${item.selected_class_name} (${item.selected_pin})` : 'Parsing failed';

        infoCol.append(topText, subText);
        leftSide.appendChild(infoCol);

        // Right side: Repeat Button 🔁
        const repeatBtn = document.createElement('button');
        repeatBtn.className = 'btn';
        repeatBtn.title = 'Masukkan kembali ke antrean untuk dievaluasi ulang oleh AI';
        repeatBtn.style.cssText = `
          padding: 3px 6px;
          font-size: 0.68rem;
          background: rgba(56, 189, 248, 0.15);
          border: 1px solid rgba(56, 189, 248, 0.4);
          color: #38bdf8;
          border-radius: 4px;
          cursor: pointer;
          display: flex;
          align-items: center;
          gap: 3px;
          font-weight: 600;
          flex-shrink: 0;
          transition: all 0.15s ease;
        `;
        repeatBtn.innerHTML = '🔁 Repeat';

        repeatBtn.onmouseenter = () => {
          repeatBtn.style.background = 'rgba(56, 189, 248, 0.3)';
        };
        repeatBtn.onmouseleave = () => {
          repeatBtn.style.background = 'rgba(56, 189, 248, 0.15)';
        };

        repeatBtn.onclick = async (e) => {
          e.preventDefault();
          e.stopPropagation();
          repeatBtn.disabled = true;
          repeatBtn.innerHTML = '⏳...';

          try {
            const res = await fetch('/api/ai-queue/requeue', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                node_id: node.id,
                pair_id: item.pair_id,
                history_id: item.id
              })
            });
            const data = await res.json();
            if (data.success) {
              if (typeof window.showToast === 'function') {
                window.showToast(data.message || `Conflict #${item.conflict_index} masuk antrean kembali!`, 'success');
              }
            } else {
              if (typeof window.showToast === 'function') {
                window.showToast(data.message || 'Gagal requeue item.', 'warning');
              }
            }
          } catch (err) {
            console.error('Requeue failed:', err);
            if (typeof window.showToast === 'function') {
              window.showToast('Gagal mengirim request requeue.', 'error');
            }
          } finally {
            repeatBtn.disabled = false;
            repeatBtn.innerHTML = '🔁 Repeat';
          }
        };

        itemCard.append(leftSide, repeatBtn);
        historyContainer.appendChild(itemCard);
      });
    }

    historyGroup.appendChild(historyContainer);
    body.appendChild(historyGroup);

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
    
    // Apply saved node width
    if (node.properties.node_width) {
      el.style.width = node.properties.node_width + 'px';
    }
    el.onmouseup = () => {
      if (el.clientWidth) {
        node.properties.node_width = el.clientWidth;
        window.App.saveCanvas();
      }
    };
  };
})();
