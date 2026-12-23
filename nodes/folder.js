(function() {
  window.NodeDefaults.folder = {
    dataset_dir: '',
    move_to_dir: '',
    progress_pct: 0,
    processed_count: 0,
    total_count: 0,
    current_filename: '',
    classes: [
      { name: 'person', color: '#10b981' },
      { name: 'car', color: '#3b82f6' }
    ]
  };

  window.App.updateFolderNodeProgress = function(nodeId, progressPct, processedCount, totalCount, filename) {
    const node = (window.App.getNodes ? window.App.getNodes() : []).find(n => n.id === nodeId);
    if (node) {
      node.properties.progress_pct = progressPct;
      node.properties.processed_count = processedCount;
      node.properties.total_count = totalCount;
      if (filename) node.properties.current_filename = filename;
    }
    const pctEl = document.getElementById(`folder-progress-pct-${nodeId}`);
    if (pctEl) pctEl.textContent = `${Math.round(progressPct)}%`;

    const barEl = document.getElementById(`folder-progress-bar-${nodeId}`);
    if (barEl) barEl.style.width = `${Math.min(100, Math.max(0, progressPct))}%`;

    const countEl = document.getElementById(`folder-progress-count-${nodeId}`);
    if (countEl) countEl.textContent = `${processedCount} / ${totalCount}`;

    const fileEl = document.getElementById(`folder-progress-file-${nodeId}`);
    if (fileEl) {
      fileEl.textContent = filename ? `📄 ${filename}` : 'Idle (Ready)';
      fileEl.title = filename || '';
    }

    const headerBadge = document.querySelector(`#${nodeId} .folder-header-pct`);
    if (headerBadge) {
      headerBadge.textContent = `${Math.round(progressPct)}%`;
    }
  };

  window.NodeRenderers.folder = function(node, body, el) {
    // Migration helper for legacy properties
    if (!node.properties.dataset_dir && node.properties.images_dir) {
      node.properties.dataset_dir = node.properties.images_dir;
    }

    const pins = window.App.createPinsLayout(node, [], [
      { name: 'image', label: 'Image' },
      { name: 'annotation', label: 'Annotation' },
      { name: 'class', label: 'Class' }
    ]);
    body.appendChild(pins);

    // Helper to create input with Browse button and hint
    const createFolderInputWithBrowse = (label, propKey, hintText, onUpdate) => {
      const group = document.createElement('div');
      group.className = 'field-group';
      group.innerHTML = `<span class="field-label">${label}</span>`;

      const inputRow = document.createElement('div');
      inputRow.style.cssText = 'display:flex; gap:6px; align-items:center;';

      const dirInp = document.createElement('input');
      dirInp.className = 'field-input';
      dirInp.type = 'text';
      dirInp.placeholder = `Select ${label.toLowerCase()}...`;
      dirInp.value = node.properties[propKey] || '';
      dirInp.style.flex = '1';
      dirInp.oninput = () => {
        node.properties[propKey] = dirInp.value;
        window.App.saveCanvas();
        if (onUpdate) onUpdate(dirInp.value);
      };

      const browseBtn = document.createElement('button');
      browseBtn.className = 'btn btn-secondary';
      browseBtn.style.cssText = 'padding:6px 10px; font-size:0.75rem; white-space:nowrap;';
      browseBtn.textContent = 'Browse...';
      browseBtn.onclick = async (e) => {
        e.preventDefault();
        browseBtn.disabled = true;
        browseBtn.textContent = 'Opening...';
        try {
          const r = await fetch('/api/select-folder', { method: 'POST' });
          const d = await r.json();
          if (d.success && d.path) {
            dirInp.value = d.path;
            node.properties[propKey] = d.path;
            window.App.saveCanvas();
            if (onUpdate) onUpdate(d.path);
            window.App.showToast(`Folder ${label} dipilih: ` + d.path, 'success');
          } else if (d.message) {
            window.App.showToast(d.message, 'info');
          }
        } catch (err) {
          window.App.showToast('Gagal memilih folder: ' + err.message, 'error');
        } finally {
          browseBtn.disabled = false;
          browseBtn.textContent = 'Browse...';
        }
      };

      inputRow.append(dirInp, browseBtn);
      group.appendChild(inputRow);

      if (hintText) {
        const hintEl = document.createElement('div');
        hintEl.style.cssText = 'font-size:0.65rem; color:var(--text-muted); margin-top:3px;';
        hintEl.textContent = hintText;
        group.appendChild(hintEl);
      }

      return group;
    };

    // 1. Dataset Folder (Must contain 'images' and 'labels' subfolders)
    body.appendChild(createFolderInputWithBrowse(
      'Dataset Folder',
      'dataset_dir',
      '* Harus berisi subfolder "images" dan "labels"',
      (v) => {
        window.App.refreshConnectedPointers(node.id);
      }
    ));

    // 2. Move To Folder (Processed image & label pairs moved here)
    body.appendChild(createFolderInputWithBrowse(
      'Move To Folder',
      'move_to_dir',
      '* Pair images & labels yang selesai diproses akan dipindah ke sini'
    ));

    // Folder Progress Section
    const progressGroup = document.createElement('div');
    progressGroup.className = 'field-group';
    progressGroup.style.cssText = 'margin-top: 8px; border: 1px solid var(--border); border-radius: 6px; padding: 8px; background: rgba(0,0,0,0.25);';

    const currentPct = Math.round(node.properties.progress_pct || 0);
    const currentProcessed = node.properties.processed_count || 0;
    const currentTotal = node.properties.total_count || 0;
    const currentFile = node.properties.current_filename || '';

    progressGroup.innerHTML = `
      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px;">
        <span class="field-label" style="margin: 0; font-size: 0.7rem; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.05em;">Dataset Progress</span>
        <span id="folder-progress-pct-${node.id}" style="font-size: 0.75rem; font-weight: 700; color: #38bdf8;">${currentPct}%</span>
      </div>
      <div class="progress-bar-container" style="height: 8px; margin-bottom: 6px; background: rgba(255, 255, 255, 0.08); border-radius: 4px; overflow: hidden;">
        <div id="folder-progress-bar-${node.id}" class="progress-bar-fill" style="width: ${Math.min(100, Math.max(0, currentPct))}%; height: 100%; background: linear-gradient(90deg, #38bdf8, #10b981); border-radius: 4px; transition: width 0.3s ease;"></div>
      </div>
      <div style="display: flex; justify-content: space-between; align-items: center; font-size: 0.68rem; color: var(--text-secondary); margin-bottom: 6px;">
        <span id="folder-progress-file-${node.id}" style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 180px;" title="${currentFile || 'Idle (Ready)'}">
          ${currentFile ? `📄 ${currentFile}` : 'Idle (Ready)'}
        </span>
        <span id="folder-progress-count-${node.id}" style="font-weight: 600; color: var(--text-primary);">
          ${currentProcessed} / ${currentTotal}
        </span>
      </div>
    `;

    const resetBtn = document.createElement('button');
    resetBtn.className = 'btn btn-secondary';
    resetBtn.style.cssText = 'width: 100%; padding: 4px 8px; font-size: 0.68rem; line-height: 1.3;';
    resetBtn.textContent = '↺ Move All Back to Dataset (Reset)';
    resetBtn.title = 'Pindahkan kembali seluruh file dari Move To Folder ke Dataset Folder untuk memulai ulang';
    resetBtn.onclick = async (e) => {
      e.preventDefault();
      if (!node.properties.dataset_dir || !node.properties.move_to_dir) {
        window.App.showToast('Dataset Folder dan Move To Folder harus ditentukan terlebih dahulu!', 'warning');
        return;
      }
      resetBtn.disabled = true;
      resetBtn.textContent = 'Moving files back...';
      try {
        const r = await fetch('/api/folder-move-back', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            dataset_dir: node.properties.dataset_dir,
            move_to_dir: node.properties.move_to_dir
          })
        });
        const d = await r.json();
        if (d.success) {
          node.properties.progress_pct = 0;
          node.properties.processed_count = 0;
          node.properties.current_filename = '';
          window.App.updateFolderNodeProgress(node.id, 0, 0, d.total_count || d.count || 0, '');
          window.App.saveCanvas();
          window.App.showToast(d.message || 'Semua file berhasil dikembalikan ke Dataset Folder.', 'success');
        } else {
          window.App.showToast(d.detail || 'Gagal mengembalikan file.', 'error');
        }
      } catch (err) {
        window.App.showToast('Error saat reset: ' + err.message, 'error');
      } finally {
        resetBtn.disabled = false;
        resetBtn.textContent = '↺ Move All Back to Dataset (Reset)';
      }
    };
    progressGroup.appendChild(resetBtn);
    body.appendChild(progressGroup);

    // Classes editor
    const classGroup = document.createElement('div');
    classGroup.className = 'field-group';
    classGroup.style.cssText = 'margin-top: 8px;';
    classGroup.innerHTML = `
      <span class="field-label">Classes & Colors</span>
      <div class="class-list-container" id="class-list-${node.id}"></div>
    `;
    const addBtn = document.createElement('button');
    addBtn.className = 'btn-add-class';
    addBtn.textContent = '+ Add Class';
    addBtn.onclick = () => {
      node.properties.classes.push({ name: `class_${node.properties.classes.length}`, color: '#a855f7' });
      window.App.renderClassesList(node);
      window.App.saveCanvas();
      window.App.refreshAllYoloBindings();
    };
    classGroup.append(addBtn);
    body.append(classGroup);
    setTimeout(() => window.App.renderClassesList(node), 0);
  };
})();
