(function() {
  window.NodeDefaults.overlap_comparator = {
    input_pins: ['image', 'class', 'annotation1', 'annotation2'],
    iou_threshold: 0.5,
    comparator_rules: [],
    last_preview: null,
    last_logs: null,
    preview_width: 320,
    preview_height: 240
  };

  window.NodeRenderers.overlap_comparator = function(node, body, el) {
    const inputPins = node.properties.input_pins || ['image', 'class', 'annotation1', 'annotation2'];
    if (!inputPins.includes('class')) {
      const idx = inputPins.indexOf('image');
      inputPins.splice(idx !== -1 ? idx + 1 : 1, 0, 'class');
      node.properties.input_pins = inputPins;
    }
    const pins_in = inputPins.map(name => {
      let label = name === 'image' ? 'Image' : (name === 'class' ? 'Class' : `Annotation ${name.replace('annotation', '')}`);
      let optional = name === 'class';
      return { name, label, optional };
    });
    const pins_out = [
      { name: 'image', label: 'Image' },
      { name: 'processed_annotation', label: 'Processed Annotation' },
      { name: 'forced_annotation', label: 'Forced Annotation' }
    ];
    const pins = window.App.createPinsLayout(node, pins_in, pins_out);
    body.appendChild(pins);

    // Clean up any orphan rules that reference non-existent input pins
    if (Array.isArray(node.properties.comparator_rules)) {
      node.properties.comparator_rules = node.properties.comparator_rules.filter(r => 
        inputPins.includes(r.src) && (
          r.target === 'None' || r.target === 'none' ||
          r.target === 'Remaining Conflict' || r.target === 'remaining_conflict' ||
          inputPins.includes(r.target)
        )
      );
    }

    // Comparator Action Section
    const actionGroup = document.createElement('div');
    actionGroup.className = 'field-group';
    actionGroup.style.cssText = 'margin-top:4px; margin-bottom:8px; border:1px solid var(--border); border-radius:6px; padding:8px; background:rgba(255,255,255,0.02);';
    
    const actionHeader = document.createElement('div');
    actionHeader.style.cssText = 'display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;';

    const headerTitle = document.createElement('span');
    headerTitle.className = 'field-label';
    headerTitle.style.cssText = 'margin:0; font-size:0.7rem; color:var(--text-muted); text-transform:uppercase; letter-spacing:0.05em;';
    headerTitle.textContent = 'Comparator Action (Priority Top-Down)';

    const clearAllBtn = document.createElement('button');
    clearAllBtn.style.cssText = 'font-size:0.65rem; color:#ef4444; background:none; border:none; cursor:pointer; font-weight:600; padding:0; display:none;';
    clearAllBtn.textContent = '✕ Clear All';
    clearAllBtn.title = 'Hapus semua aturan aksi pasang (Kembali ke Default Compare All)';
    clearAllBtn.onclick = (e) => {
      e.preventDefault();
      node.properties.comparator_rules = [];
      window.App.saveCanvas();
      renderComparatorRules();
      window.App.showToast('Semua aturan aksi telah dihapus (Default Compare All).', 'info');
    };

    actionHeader.append(headerTitle, clearAllBtn);
    actionGroup.appendChild(actionHeader);

    const rulesContainer = document.createElement('div');
    rulesContainer.id = `comparator-rules-list-${node.id}`;
    rulesContainer.style.cssText = 'display:flex; flex-direction:column; gap:4px; margin-bottom:8px; max-height:135px; overflow-y:auto;';
    actionGroup.appendChild(rulesContainer);

    const renderComparatorRules = () => {
      rulesContainer.innerHTML = '';
      const rules = node.properties.comparator_rules || [];
      if (rules.length === 0) {
        clearAllBtn.style.display = 'none';
        const hint = document.createElement('div');
        hint.style.cssText = 'font-size:0.7rem; color:var(--text-muted); text-align:center; padding:6px 2px; font-style:italic; border:1px dashed var(--border); border-radius:4px;';
        hint.textContent = 'Default: Compare All Pairs (Semua pasang dibandingkan)';
        rulesContainer.appendChild(hint);
      } else {
        clearAllBtn.style.display = 'inline-block';
        rules.forEach((rule, rIdx) => {
          const rRow = document.createElement('div');
          rRow.style.cssText = 'display:flex; justify-content:space-between; align-items:center; background:rgba(0,0,0,0.25); border:1px solid var(--border); padding:3px 6px; border-radius:4px; font-size:0.72rem; gap:5px;';
          
          const pBadge = document.createElement('span');
          pBadge.style.cssText = 'font-size:0.62rem; color:var(--accent, #38bdf8); font-weight:700; min-width:16px; flex-shrink:0; text-align:center;';
          pBadge.textContent = `#${rIdx + 1}`;
          pBadge.title = `Prioritas #${rIdx + 1} (dijalankan ke-${rIdx + 1})`;

          const isNoneTarget = (rule.target === 'None' || rule.target === 'none');
          const isRemTarget = (rule.target === 'Remaining Conflict' || rule.target === 'remaining_conflict');
          const rLabel = document.createElement('span');
          rLabel.style.cssText = 'color:var(--text-primary); font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; flex-shrink:0; max-width:125px;';
          if (isNoneTarget) {
            rLabel.textContent = `${rule.src} ↔ None:`;
            rLabel.title = `${rule.src} ↔ None`;
          } else if (isRemTarget) {
            rLabel.textContent = `${rule.src} ↔ Remaining:`;
            rLabel.title = `${rule.src} ↔ Remaining Conflict`;
          } else {
            rLabel.textContent = `${rule.src} ↔ ${rule.target}:`;
            rLabel.title = `${rule.src} ↔ ${rule.target}`;
          }

          const actSel = document.createElement('select');
          actSel.className = 'binding-select';
          actSel.style.cssText = 'flex:1; font-size:0.7rem; padding:2px 4px; min-width:0; color:#38bdf8; font-weight:700; background:rgba(15,23,42,0.8); border:1px solid var(--border); border-radius:3px;';

          if (isNoneTarget) {
            const optConf = document.createElement('option');
            optConf.value = 'choose_highest_conf';
            optConf.textContent = 'Choose Highest Conf';
            optConf.selected = true;
            actSel.appendChild(optConf);
          } else if (isRemTarget) {
            const opt1 = document.createElement('option');
            opt1.value = 'choose_src';
            opt1.textContent = `Choose ${rule.src}`;
            if (rule.action === 'choose_src') opt1.selected = true;

            const opt2 = document.createElement('option');
            opt2.value = 'choose_target';
            opt2.textContent = `Choose Remaining Conflict`;
            if (rule.action === 'choose_target') opt2.selected = true;

            const opt3 = document.createElement('option');
            opt3.value = 'geom_src_class_target';
            opt3.textContent = `Use ${rule.src} (Geom) + Remaining (Class)`;
            if (rule.action === 'geom_src_class_target') opt3.selected = true;

            const opt4 = document.createElement('option');
            opt4.value = 'geom_target_class_src';
            opt4.textContent = `Use Remaining (Geom) + ${rule.src} (Class)`;
            if (rule.action === 'geom_target_class_src') opt4.selected = true;

            const opt5 = document.createElement('option');
            opt5.value = 'compare';
            opt5.textContent = 'Compare';
            if (rule.action === 'compare' || !rule.action) opt5.selected = true;

            const opt6 = document.createElement('option');
            opt6.value = 'choose_highest_conf';
            opt6.textContent = 'Choose Highest Conf';
            if (rule.action === 'choose_highest_conf') opt6.selected = true;

            actSel.append(opt1, opt2, opt3, opt4, opt5, opt6);
          } else {
            const opt1 = document.createElement('option');
            opt1.value = 'choose_src';
            opt1.textContent = `Choose ${rule.src}`;
            if (rule.action === 'choose_src' || rule.action === 'choose_annotation1') opt1.selected = true;

            const opt2 = document.createElement('option');
            opt2.value = 'choose_target';
            opt2.textContent = `Choose ${rule.target}`;
            if (rule.action === 'choose_target' || rule.action === 'choose_annotation2') opt2.selected = true;

            const opt3 = document.createElement('option');
            opt3.value = 'geom_src_class_target';
            opt3.textContent = `Use ${rule.src} (Geom) + ${rule.target} (Class)`;
            if (rule.action === 'geom_src_class_target') opt3.selected = true;

            const opt4 = document.createElement('option');
            opt4.value = 'geom_target_class_src';
            opt4.textContent = `Use ${rule.target} (Geom) + ${rule.src} (Class)`;
            if (rule.action === 'geom_target_class_src') opt4.selected = true;

            const opt5 = document.createElement('option');
            opt5.value = 'compare';
            opt5.textContent = 'Compare';
            if (rule.action === 'compare' || !rule.action) opt5.selected = true;

            actSel.append(opt1, opt2, opt3, opt4, opt5);
          }

          actSel.onchange = () => {
            rule.action = actSel.value;
            window.App.saveCanvas();
            window.App.showToast(`Aksi ${rule.src} ↔ ${rule.target} diubah ke '${actSel.options[actSel.selectedIndex].text}' dan tersimpan!`, 'success');
          };

          const btnGroup = document.createElement('div');
          btnGroup.style.cssText = 'display:flex; align-items:center; gap:2px; flex-shrink:0; margin-left:2px;';

          // Up Button (Move to higher priority)
          const upBtn = document.createElement('button');
          upBtn.innerHTML = '▲';
          const isFirst = (rIdx === 0);
          upBtn.title = isFirst ? 'Sudah berada di prioritas teratas' : 'Pindahkan ke atas (Prioritas lebih tinggi)';
          upBtn.disabled = isFirst;
          upBtn.style.cssText = `font-size:0.58rem; width:17px; height:18px; padding:0; background:${isFirst ? 'transparent' : 'rgba(255,255,255,0.06)'}; border:1px solid ${isFirst ? 'transparent' : 'var(--border)'}; border-radius:3px; color:${isFirst ? 'var(--text-muted)' : 'var(--text-primary)'}; cursor:${isFirst ? 'default' : 'pointer'}; opacity:${isFirst ? '0.3' : '1'}; display:flex; align-items:center; justify-content:center;`;
          if (!isFirst) {
            upBtn.onmouseenter = () => { upBtn.style.background = 'rgba(255,255,255,0.18)'; upBtn.style.color = '#38bdf8'; };
            upBtn.onmouseleave = () => { upBtn.style.background = 'rgba(255,255,255,0.06)'; upBtn.style.color = 'var(--text-primary)'; };
            upBtn.onclick = (e) => {
              e.preventDefault();
              const temp = node.properties.comparator_rules[rIdx];
              node.properties.comparator_rules[rIdx] = node.properties.comparator_rules[rIdx - 1];
              node.properties.comparator_rules[rIdx - 1] = temp;
              window.App.saveCanvas();
              renderComparatorRules();
            };
          }

          // Down Button (Move to lower priority)
          const downBtn = document.createElement('button');
          downBtn.innerHTML = '▼';
          const isLast = (rIdx === rules.length - 1);
          downBtn.title = isLast ? 'Sudah berada di prioritas terbawah' : 'Pindahkan ke bawah (Prioritas lebih rendah)';
          downBtn.disabled = isLast;
          downBtn.style.cssText = `font-size:0.58rem; width:17px; height:18px; padding:0; background:${isLast ? 'transparent' : 'rgba(255,255,255,0.06)'}; border:1px solid ${isLast ? 'transparent' : 'var(--border)'}; border-radius:3px; color:${isLast ? 'var(--text-muted)' : 'var(--text-primary)'}; cursor:${isLast ? 'default' : 'pointer'}; opacity:${isLast ? '0.3' : '1'}; display:flex; align-items:center; justify-content:center;`;
          if (!isLast) {
            downBtn.onmouseenter = () => { downBtn.style.background = 'rgba(255,255,255,0.18)'; downBtn.style.color = '#38bdf8'; };
            downBtn.onmouseleave = () => { downBtn.style.background = 'rgba(255,255,255,0.06)'; downBtn.style.color = 'var(--text-primary)'; };
            downBtn.onclick = (e) => {
              e.preventDefault();
              const temp = node.properties.comparator_rules[rIdx];
              node.properties.comparator_rules[rIdx] = node.properties.comparator_rules[rIdx + 1];
              node.properties.comparator_rules[rIdx + 1] = temp;
              window.App.saveCanvas();
              renderComparatorRules();
            };
          }

          // Delete button
          const rDelBtn = document.createElement('button');
          rDelBtn.className = 'node-close-btn';
          rDelBtn.textContent = '×';
          rDelBtn.title = 'Hapus Aturan Aksi Ini';
          rDelBtn.style.cssText = 'font-size:0.85rem; width:17px; height:18px; padding:0; color:#ef4444; background:none; border:none; cursor:pointer; flex-shrink:0; display:flex; align-items:center; justify-content:center; line-height:1;';
          rDelBtn.onclick = (e) => {
            e.preventDefault();
            node.properties.comparator_rules.splice(rIdx, 1);
            window.App.saveCanvas();
            renderComparatorRules();
          };

          btnGroup.append(upBtn, downBtn, rDelBtn);
          rRow.append(pBadge, rLabel, actSel, btnGroup);
          rulesContainer.appendChild(rRow);
        });
      }
    };

    // Add Rule Form
    const addRuleForm = document.createElement('div');
    addRuleForm.style.cssText = 'display:flex; flex-direction:column; gap:4px;';
    
    const selectsRow = document.createElement('div');
    selectsRow.style.cssText = 'display:flex; gap:4px; align-items:center;';

    const srcSel = document.createElement('select');
    srcSel.className = 'binding-select';
    srcSel.style.cssText = 'flex:1; font-size:0.7rem; padding:2px; min-width:0;';
    
    const targetSel = document.createElement('select');
    targetSel.className = 'binding-select';
    targetSel.style.cssText = 'flex:1; font-size:0.7rem; padding:2px; min-width:0;';

    const actionSel = document.createElement('select');
    actionSel.className = 'binding-select';
    actionSel.style.cssText = 'flex:1; font-size:0.7rem; padding:2px; min-width:0;';

    const updateSelectOptions = () => {
      const currentPins = (node.properties.input_pins || []).filter(p => p.startsWith('annotation'));
      srcSel.innerHTML = '';
      targetSel.innerHTML = '';
      currentPins.forEach(p => {
        const opt1 = document.createElement('option');
        opt1.value = p; 
        opt1.textContent = p;
        srcSel.appendChild(opt1);

        const opt2 = document.createElement('option');
        opt2.value = p; 
        opt2.textContent = p;
        targetSel.appendChild(opt2);
      });
      // Add Remaining Conflict option
      const optRem = document.createElement('option');
      optRem.value = 'Remaining Conflict';
      optRem.textContent = 'Remaining Conflict';
      targetSel.appendChild(optRem);

      // Add None option for self-conflict resolution
      const optNone = document.createElement('option');
      optNone.value = 'None';
      optNone.textContent = 'None';
      targetSel.appendChild(optNone);

      if (targetSel.options.length > 2) {
        targetSel.selectedIndex = 1;
      }
      updateActionOptions();
    };

    const updateActionOptions = () => {
      actionSel.innerHTML = '';
      const sVal = srcSel.value || 'Input 1';
      const tVal = targetSel.value || 'Input 2';

      if (tVal === 'None' || tVal === 'none') {
        const oConf = document.createElement('option');
        oConf.value = 'choose_highest_conf';
        oConf.textContent = 'Choose Highest Conf';
        actionSel.appendChild(oConf);
        return;
      }

      if (tVal === 'Remaining Conflict' || tVal === 'remaining_conflict') {
        const o1 = document.createElement('option');
        o1.value = 'choose_src'; o1.textContent = `Choose ${sVal}`;
        
        const o2 = document.createElement('option');
        o2.value = 'choose_target'; o2.textContent = `Choose Remaining Conflict`;

        const o3 = document.createElement('option');
        o3.value = 'geom_src_class_target'; o3.textContent = `Use ${sVal} (Geom) + Remaining (Class)`;

        const o4 = document.createElement('option');
        o4.value = 'geom_target_class_src'; o4.textContent = `Use Remaining (Geom) + ${sVal} (Class)`;

        const o5 = document.createElement('option');
        o5.value = 'compare'; o5.textContent = 'Compare';

        const o6 = document.createElement('option');
        o6.value = 'choose_highest_conf'; o6.textContent = 'Choose Highest Conf';

        actionSel.append(o1, o2, o3, o4, o5, o6);
        return;
      }

      const o1 = document.createElement('option');
      o1.value = 'choose_src'; o1.textContent = `Choose ${sVal}`;
      
      const o2 = document.createElement('option');
      o2.value = 'choose_target'; o2.textContent = `Choose ${tVal}`;

      const o3 = document.createElement('option');
      o3.value = 'geom_src_class_target'; o3.textContent = `Use ${sVal} (Geom) + ${tVal} (Class)`;

      const o4 = document.createElement('option');
      o4.value = 'geom_target_class_src'; o4.textContent = `Use ${tVal} (Geom) + ${sVal} (Class)`;

      const o5 = document.createElement('option');
      o5.value = 'compare'; o5.textContent = 'Compare';

      actionSel.append(o1, o2, o3, o4, o5);
    };

    srcSel.onchange = updateActionOptions;
    targetSel.onchange = updateActionOptions;

    updateSelectOptions();

    const addRuleBtn = document.createElement('button');
    addRuleBtn.className = 'btn';
    addRuleBtn.style.cssText = 'padding:3px 8px; font-size:0.7rem; background:var(--accent); margin-top:2px; width:100%;';
    addRuleBtn.textContent = '+ Add Action Rule';
    addRuleBtn.onclick = (e) => {
      e.preventDefault();
      const sVal = srcSel.value;
      const tVal = targetSel.value;
      const aVal = actionSel.value;
      if (!sVal || !tVal) return;
      if (sVal === tVal && tVal !== 'None' && tVal !== 'none' && tVal !== 'Remaining Conflict' && tVal !== 'remaining_conflict') {
        window.App.showToast('Source 1 dan Source 2 annotation harus berbeda (atau pilih Remaining Conflict / None).', 'error');
        return;
      }
      if (!node.properties.comparator_rules) node.properties.comparator_rules = [];
      
      if (tVal === 'None' || tVal === 'none') {
        node.properties.comparator_rules = node.properties.comparator_rules.filter(r => 
          !(r.src === sVal && (r.target === 'None' || r.target === 'none'))
        );
      } else if (tVal === 'Remaining Conflict' || tVal === 'remaining_conflict') {
        node.properties.comparator_rules = node.properties.comparator_rules.filter(r => 
          !(r.src === sVal && (r.target === 'Remaining Conflict' || r.target === 'remaining_conflict'))
        );
      } else {
        node.properties.comparator_rules = node.properties.comparator_rules.filter(r => 
          !( (r.src === sVal && r.target === tVal) || (r.src === tVal && r.target === sVal) )
        );
      }

      node.properties.comparator_rules.push({ src: sVal, target: tVal, action: aVal });
      window.App.saveCanvas();
      window.App.showToast(`Aturan aksi ${sVal} ↔ ${tVal} ditambahkan dan tersimpan!`, 'success');
      renderComparatorRules();
    };

    selectsRow.append(srcSel, targetSel);
    addRuleForm.append(selectsRow, actionSel, addRuleBtn);
    actionGroup.appendChild(addRuleForm);

    body.appendChild(actionGroup);
    setTimeout(renderComparatorRules, 0);

    // IoU Threshold Slider
    const iouGroup = document.createElement('div');
    iouGroup.className = 'field-group';
    iouGroup.innerHTML = `
      <div style="display:flex; justify-content:space-between;">
        <span class="field-label">IoU Threshold</span>
        <span id="iou-val-${node.id}" style="font-size:0.75rem; color:var(--accent); font-weight:600;">${Math.round(node.properties.iou_threshold*100)}%</span>
      </div>
      <input type="range" min="0" max="100" value="${Math.round(node.properties.iou_threshold*100)}" style="accent-color:var(--accent); cursor:pointer;" />
    `;
    const iouSlider = iouGroup.querySelector('input');
    iouSlider.oninput = () => {
      document.getElementById(`iou-val-${node.id}`).textContent = iouSlider.value + '%';
      node.properties.iou_threshold = parseFloat(iouSlider.value) / 100;
      window.App.saveCanvas();
    };
    body.appendChild(iouGroup);

    // Resizable Preview frame
    const previewContainer = document.createElement('div');
    previewContainer.className = 'preview-container resizable-box';
    previewContainer.id = `preview-container-${node.id}`;
    previewContainer.style.cssText = 'overflow-y: auto; display: flex; flex-direction: column; gap: 4px; padding: 6px; align-items: stretch; justify-content: flex-start;';
    if (node.properties.preview_width) {
      previewContainer.style.width = node.properties.preview_width + 'px';
      previewContainer.style.height = node.properties.preview_height + 'px';
    }
    previewContainer.onmouseup = () => {
      node.properties.preview_width = previewContainer.clientWidth;
      node.properties.preview_height = previewContainer.clientHeight;
      window.App.saveCanvas();
    };
    body.appendChild(previewContainer);
    setTimeout(() => window.App.renderPreviewContent(node.id, node.properties.last_preview), 0);

    // Comparison Logs Console
    const logsGroup = document.createElement('div');
    logsGroup.className = 'field-group';
    logsGroup.style.cssText = 'margin-top: 8px;';
    logsGroup.innerHTML = `
      <span class="field-label">Comparison Logs</span>
      <div class="yolo-logs-container" id="yolo-logs-${node.id}">
        <span style="color:var(--text-muted);">No comparison logs yet. Run flow to compare.</span>
      </div>
    `;
    const logsConsole = logsGroup.querySelector('.yolo-logs-container');
    if (node.properties.last_logs) {
      logsConsole.innerHTML = node.properties.last_logs;
    }
    body.appendChild(logsGroup);
  };
})();
