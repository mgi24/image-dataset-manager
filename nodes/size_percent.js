(function() {
  window.NodeDefaults.size_percent = {
    image_path: '',
    scale_mode: '1-100',
    size_pct: 10,
    rect_x: 0.5,
    rect_y: 0.5,
    rect_ratio: 1.0,
    preview_width: 320,
    preview_height: 220
  };

  window.NodeRenderers.size_percent = function(node, body, el) {
    if (!node.properties.scale_mode) node.properties.scale_mode = '1-100';
    // No pins - standalone tool node

    // 1. Image select / upload
    const imgGroup = document.createElement('div');
    imgGroup.className = 'field-group';
    imgGroup.innerHTML = `<span class="field-label">Image</span>`;

    const imgRow = document.createElement('div');
    imgRow.style.cssText = 'display:flex; gap:6px; align-items:center;';

    const imgInput = document.createElement('input');
    imgInput.type = 'text';
    imgInput.className = 'field-input';
    imgInput.placeholder = 'Path or drop image...';
    imgInput.value = node.properties.image_path || '';
    imgInput.style.cssText = 'flex:1; font-size:0.72rem; padding:4px 8px;';
    imgInput.onchange = () => {
      node.properties.image_path = imgInput.value;
      window.App.saveCanvas();
      loadPreviewImage();
    };

    const browseBtn = document.createElement('button');
    browseBtn.className = 'btn-add-class';
    browseBtn.textContent = 'Upload';
    browseBtn.style.cssText = 'padding:4px 8px; font-size:0.68rem; margin:0; white-space:nowrap; cursor:pointer;';
    browseBtn.onclick = () => {
      const fileInp = document.createElement('input');
      fileInp.type = 'file';
      fileInp.accept = 'image/*';
      fileInp.onchange = async () => {
        if (!fileInp.files[0]) return;
        const formData = new FormData();
        formData.append('file', fileInp.files[0]);
        try {
          const res = await fetch('/api/upload-image', { method: 'POST', body: formData });
          const data = await res.json();
          if (data.success) {
            node.properties.image_path = data.path;
            imgInput.value = data.path;
            window.App.saveCanvas();
            loadPreviewImage();
          }
        } catch (e) {
          console.error('Upload error:', e);
        }
      };
      fileInp.click();
    };

    imgRow.append(imgInput, browseBtn);
    imgGroup.appendChild(imgRow);

    // Drag & drop support
    body.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); el.classList.add('drag-over'); });
    body.addEventListener('dragleave', (e) => { e.preventDefault(); e.stopPropagation(); el.classList.remove('drag-over'); });
    body.addEventListener('drop', async (e) => {
      e.preventDefault(); e.stopPropagation(); el.classList.remove('drag-over');
      if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        const file = e.dataTransfer.files[0];
        if (!file.type.startsWith('image/')) return;
        const formData = new FormData();
        formData.append('file', file);
        try {
          const res = await fetch('/api/upload-image', { method: 'POST', body: formData });
          const data = await res.json();
          if (data.success) {
            node.properties.image_path = data.path;
            imgInput.value = data.path;
            window.App.saveCanvas();
            loadPreviewImage();
          }
        } catch (e) {
          console.error('Upload error:', e);
        }
      }
    });

    // 2. Size % slider, Scale mode dropdown (1-100 / 0-1), & number input field
    const isMicro = node.properties.scale_mode === '0-1';
    const sliderGroup = document.createElement('div');
    sliderGroup.className = 'field-group';
    sliderGroup.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px; gap:6px;">
        <div style="display:flex; align-items:center; gap:6px;">
          <span class="field-label" style="margin:0;">Scale:</span>
          <select id="scale-mode-${node.id}" class="binding-select" style="font-size:0.7rem; padding:2px 6px; min-width:85px; cursor:pointer;">
            <option value="1-100" ${!isMicro ? 'selected' : ''}>1 - 100%</option>
            <option value="0-1" ${isMicro ? 'selected' : ''}>0 - 1% (Fine)</option>
          </select>
        </div>
        <div style="display:flex; align-items:center; gap:3px;">
          <input type="number" id="size-pct-input-${node.id}" min="${isMicro ? '0.001' : '0.01'}" max="${isMicro ? '1.0' : '100'}" step="${isMicro ? '0.001' : '0.01'}" value="${node.properties.size_pct !== undefined ? node.properties.size_pct : (isMicro ? 0.5 : 10)}" class="field-input" style="width:68px; font-size:0.75rem; padding:2px 6px; text-align:right; font-weight:700; color:var(--accent); border:1px solid rgba(255,255,255,0.15); border-radius:4px; background:rgba(255,255,255,0.06);" />
          <span style="font-size:0.75rem; color:var(--accent); font-weight:700;">%</span>
        </div>
      </div>
      <input type="range" id="size-pct-slider-${node.id}" min="${isMicro ? '0.001' : '0.1'}" max="${isMicro ? '1.0' : '100'}" step="${isMicro ? '0.001' : '0.1'}" value="${node.properties.size_pct !== undefined ? node.properties.size_pct : (isMicro ? 0.5 : 10)}" style="width:100%; accent-color:var(--accent); cursor:pointer;" />
    `;
    const scaleSel = sliderGroup.querySelector(`#scale-mode-${node.id}`);
    const numInp = sliderGroup.querySelector(`#size-pct-input-${node.id}`);
    const slider = sliderGroup.querySelector(`#size-pct-slider-${node.id}`);

    const syncSizePct = (newVal, source) => {
      let val = parseFloat(newVal);
      if (isNaN(val)) val = node.properties.scale_mode === '0-1' ? 0.1 : 1;
      const maxLimit = node.properties.scale_mode === '0-1' ? 1.0 : 100;
      val = Math.max(0.0001, Math.min(maxLimit, val));
      node.properties.size_pct = val;
      if (source !== 'input') numInp.value = val;
      if (source !== 'slider') slider.value = val;
      drawCanvas();
      window.App.saveCanvas();
    };

    scaleSel.onchange = () => {
      node.properties.scale_mode = scaleSel.value;
      const micro = node.properties.scale_mode === '0-1';
      if (micro) {
        slider.min = '0.001';
        slider.max = '1.0';
        slider.step = '0.001';
        numInp.min = '0.001';
        numInp.max = '1.0';
        numInp.step = '0.001';
        if (node.properties.size_pct > 1.0) {
          node.properties.size_pct = 0.5;
        }
      } else {
        slider.min = '0.1';
        slider.max = '100';
        slider.step = '0.1';
        numInp.min = '0.01';
        numInp.max = '100';
        numInp.step = '0.01';
      }
      numInp.value = node.properties.size_pct;
      slider.value = node.properties.size_pct;
      drawCanvas();
      window.App.saveCanvas();
    };

    slider.oninput = () => syncSizePct(slider.value, 'slider');
    numInp.oninput = () => syncSizePct(numInp.value, 'input');
    numInp.onchange = () => syncSizePct(numInp.value, 'input');

    // 3. Canvas preview container with interactive rectangle
    const canvasContainer = document.createElement('div');
    canvasContainer.className = 'preview-container resizable-box';
    canvasContainer.id = `sizepct-container-${node.id}`;
    canvasContainer.style.cssText = 'min-width:280px; min-height:140px; position:relative; background:#0b0f19; border-radius:6px; overflow:hidden; display:flex; align-items:center; justify-content:center;';
    if (node.properties.preview_width) {
      canvasContainer.style.width = node.properties.preview_width + 'px';
    }
    if (node.properties.preview_height) {
      canvasContainer.style.height = node.properties.preview_height + 'px';
    }

    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'width:100%; height:100%; display:block; position:absolute; left:0; top:0;';
    canvas.id = `sizepct-canvas-${node.id}`;

    const placeholder = document.createElement('span');
    placeholder.className = 'preview-placeholder';
    placeholder.textContent = 'No Image - Upload or drop one';
    placeholder.id = `sizepct-placeholder-${node.id}`;
    placeholder.style.cssText = 'font-size:0.75rem; color:var(--text-muted); pointer-events:none; z-index:2;';

    canvasContainer.append(placeholder, canvas);

    // Save container size on resize
    canvasContainer.onmouseup = () => {
      node.properties.preview_width = canvasContainer.clientWidth;
      node.properties.preview_height = canvasContainer.clientHeight;
      window.App.saveCanvas();
      drawCanvas();
    };

    // Observe resizing in real-time
    if (window.ResizeObserver) {
      const ro = new ResizeObserver(() => {
        if (canvasContainer.clientWidth > 0 && canvasContainer.clientHeight > 0) {
          drawCanvas();
        }
      });
      ro.observe(canvasContainer);
    }

    // Info label showing computed pixel dimensions
    const infoLabel = document.createElement('div');
    infoLabel.id = `sizepct-info-${node.id}`;
    infoLabel.style.cssText = 'font-size:0.68rem; color:var(--text-muted); text-align:center; padding:4px 0 0 0; font-family:"JetBrains Mono", Consolas, monospace;';
    infoLabel.textContent = '';

    body.append(imgGroup, sliderGroup, canvasContainer, infoLabel);

    // --- Canvas drawing and interaction logic ---
    let bgImg = null;
    let imgW = 0, imgH = 0;
    let dragMode = null; // 'move' | 'corner-tl' | 'corner-tr' | 'corner-bl' | 'corner-br'
    let dragStart = { mx: 0, my: 0, startCx: 0, startCy: 0, ratio: 1 };

    function loadPreviewImage() {
      const path = node.properties.image_path;
      if (!path) {
        bgImg = null;
        placeholder.style.display = '';
        canvas.style.display = 'none';
        infoLabel.textContent = '';
        return;
      }
      const img = new Image();
      img.onload = () => {
        bgImg = img;
        imgW = img.naturalWidth;
        imgH = img.naturalHeight;
        placeholder.style.display = 'none';
        canvas.style.display = 'block';
        drawCanvas();
      };
      img.onerror = () => {
        bgImg = null;
        placeholder.style.display = '';
        placeholder.textContent = 'Failed to load image';
        canvas.style.display = 'none';
        infoLabel.textContent = '';
      };
      const cleanPath = path.replace(/\\/g, '/').replace(/^\/+/, '');
      img.src = '/' + cleanPath;
    }

    function getRect() {
      if (!imgW || !imgH) return { x: 0, y: 0, w: 0, h: 0, cx: 0, cy: 0 };
      const pct = (node.properties.size_pct || 10) / 100;
      const totalArea = imgW * imgH;
      const rectArea = totalArea * pct;
      const ratio = Math.max(0.02, Math.min(50, node.properties.rect_ratio || 1.0));

      let rh = Math.sqrt(rectArea / ratio);
      let rw = ratio * rh;

      // Clamp to image bounds while preserving area if possible
      if (rw > imgW) {
        rw = imgW;
        rh = Math.min(imgH, rectArea / rw);
      }
      if (rh > imgH) {
        rh = imgH;
        rw = Math.min(imgW, rectArea / rh);
      }

      // Position (center)
      let cx = (node.properties.rect_x !== undefined ? node.properties.rect_x : 0.5) * imgW;
      let cy = (node.properties.rect_y !== undefined ? node.properties.rect_y : 0.5) * imgH;

      // Clamp center so rect stays within image
      const halfW = rw / 2;
      const halfH = rh / 2;
      cx = Math.max(halfW, Math.min(imgW - halfW, cx));
      cy = Math.max(halfH, Math.min(imgH - halfH, cy));

      return { x: cx - halfW, y: cy - halfH, w: rw, h: rh, cx, cy };
    }

    function drawCanvas() {
      if (!bgImg || !imgW || !imgH) return;
      const cw = canvasContainer.clientWidth;
      const ch = canvasContainer.clientHeight;
      if (!cw || !ch) return;

      canvas.width = cw;
      canvas.height = ch;

      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, cw, ch);

      // Draw image scaled to fit inside container
      const scale = Math.min(cw / imgW, ch / imgH);
      const drawW = imgW * scale;
      const drawH = imgH * scale;
      const offsetX = (cw - drawW) / 2;
      const offsetY = (ch - drawH) / 2;

      // Fill background
      ctx.fillStyle = '#0b0f19';
      ctx.fillRect(0, 0, cw, ch);

      // Draw image
      ctx.drawImage(bgImg, offsetX, offsetY, drawW, drawH);

      // Draw rectangle overlay
      const rect = getRect();
      const rx = offsetX + rect.x * scale;
      const ry = offsetY + rect.y * scale;
      const rw = rect.w * scale;
      const rh = rect.h * scale;

      // Semi-transparent fill
      ctx.fillStyle = 'rgba(56, 189, 248, 0.22)';
      ctx.fillRect(rx, ry, rw, rh);

      // Dark shadow outline for contrast
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.7)';
      ctx.lineWidth = 3;
      ctx.setLineDash([]);
      ctx.strokeRect(rx, ry, rw, rh);

      // Main border
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2;
      ctx.strokeRect(rx, ry, rw, rh);

      // Center crosshair
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.6)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      const rcx = rx + rw / 2;
      const rcy = ry + rh / 2;
      ctx.beginPath();
      ctx.moveTo(rcx, ry); ctx.lineTo(rcx, ry + rh);
      ctx.moveTo(rx, rcy); ctx.lineTo(rx + rw, rcy);
      ctx.stroke();
      ctx.setLineDash([]);

      // 4 Corner handles (10x10px square with dark border)
      const handleSize = 10;
      const corners = [
        [rx, ry], [rx + rw, ry],
        [rx, ry + rh], [rx + rw, ry + rh]
      ];
      corners.forEach(([hx, hy]) => {
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(hx - handleSize/2 - 1, hy - handleSize/2 - 1, handleSize + 2, handleSize + 2);
        ctx.fillStyle = '#38bdf8';
        ctx.fillRect(hx - handleSize/2, hy - handleSize/2, handleSize, handleSize);
      });

      // Update info label
      const info = document.getElementById(`sizepct-info-${node.id}`);
      if (info) {
        const pctDisplay = typeof node.properties.size_pct === 'number' ? (+node.properties.size_pct.toFixed(4)) : node.properties.size_pct;
        info.textContent = `Img: ${imgW}×${imgH} | Rect: ${Math.round(rect.w)}×${Math.round(rect.h)}px (${pctDisplay}% area, ratio ${ratioStr})`;
      }
    }

    // Coordinate conversion from screen viewport to canvas internal pixels & image pixels
    function canvasToImage(clientX, clientY) {
      const canvasRect = canvas.getBoundingClientRect();
      if (!canvasRect.width || !canvasRect.height || !imgW || !imgH) {
        return { ix: 0, iy: 0, cx: 0, cy: 0, scale: 1, offsetX: 0, offsetY: 0 };
      }
      // Accurately map client screen pixels to canvas internal coordinate space (handles any zoom/transform)
      const cx = (clientX - canvasRect.left) * (canvas.width / canvasRect.width);
      const cy = (clientY - canvasRect.top) * (canvas.height / canvasRect.height);

      const cw = canvas.width;
      const ch = canvas.height;
      const scale = Math.min(cw / imgW, ch / imgH);
      const drawW = imgW * scale;
      const drawH = imgH * scale;
      const offsetX = (cw - drawW) / 2;
      const offsetY = (ch - drawH) / 2;

      return {
        ix: (cx - offsetX) / scale,
        iy: (cy - offsetY) / scale,
        cx,
        cy,
        scale,
        offsetX,
        offsetY
      };
    }

    function hitTest(clientX, clientY) {
      if (!bgImg || !imgW || !imgH) return null;
      const { ix, iy, cx, cy, scale, offsetX, offsetY } = canvasToImage(clientX, clientY);
      const rect = getRect();

      const rx = offsetX + rect.x * scale;
      const ry = offsetY + rect.y * scale;
      const rw = rect.w * scale;
      const rh = rect.h * scale;

      // Generous 16px corner hit detection in canvas screen space
      const cornerRadius = 16;
      const corners = [
        { name: 'corner-tl', hx: rx, hy: ry },
        { name: 'corner-tr', hx: rx + rw, hy: ry },
        { name: 'corner-bl', hx: rx, hy: ry + rh },
        { name: 'corner-br', hx: rx + rw, hy: ry + rh }
      ];
      for (const c of corners) {
        if (Math.hypot(cx - c.hx, cy - c.hy) <= cornerRadius) {
          return c.name;
        }
      }

      // Check if inside rectangle bounds for moving
      if (cx >= rx && cx <= rx + rw && cy >= ry && cy <= ry + rh) {
        return 'move';
      }

      // If clicked on the image outside rect, allow jump-moving
      if (ix >= 0 && ix <= imgW && iy >= 0 && iy <= imgH) {
        return 'jump-move';
      }

      return null;
    }

    canvas.onmousedown = (e) => {
      if (!bgImg || !imgW || !imgH) return;
      const mode = hitTest(e.clientX, e.clientY);
      if (!mode) return;

      e.preventDefault();
      e.stopPropagation();

      const { ix, iy } = canvasToImage(e.clientX, e.clientY);

      if (mode === 'jump-move') {
        node.properties.rect_x = Math.max(0, Math.min(1, ix / imgW));
        node.properties.rect_y = Math.max(0, Math.min(1, iy / imgH));
        dragMode = 'move';
        drawCanvas();
        window.App.saveCanvas();
      } else {
        dragMode = mode;
      }

      const startRect = getRect();
      dragStart = {
        mx: ix,
        my: iy,
        startCx: startRect.cx,
        startCy: startRect.cy,
        ratio: node.properties.rect_ratio || 1.0
      };

      const onMove = (ev) => {
        if (!dragMode) return;
        const { ix: curIx, iy: curIy } = canvasToImage(ev.clientX, ev.clientY);

        if (dragMode === 'move') {
          const dx = curIx - dragStart.mx;
          const dy = curIy - dragStart.my;
          const newCx = dragStart.startCx + dx;
          const newCy = dragStart.startCy + dy;
          node.properties.rect_x = Math.max(0, Math.min(1, newCx / imgW));
          node.properties.rect_y = Math.max(0, Math.min(1, newCy / imgH));
        } else if (dragMode.startsWith('corner-')) {
          // Corner drag: adjust aspect ratio while strictly preserving total area
          const currentRect = getRect();
          const centerX = currentRect.cx;
          const centerY = currentRect.cy;

          const dx = Math.max(5, Math.abs(curIx - centerX));
          const dy = Math.max(5, Math.abs(curIy - centerY));

          const newRatio = dx / dy;
          node.properties.rect_ratio = Math.max(0.02, Math.min(50, newRatio));
        }

        window.App.saveCanvas();
        drawCanvas();
      };

      const onUp = () => {
        dragMode = null;
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    };

    // Update cursor dynamically on hover
    canvas.onmousemove = (e) => {
      if (dragMode) return;
      const mode = hitTest(e.clientX, e.clientY);
      if (!mode) {
        canvas.style.cursor = 'default';
      } else if (mode === 'move') {
        canvas.style.cursor = 'grab';
      } else if (mode === 'jump-move') {
        canvas.style.cursor = 'crosshair';
      } else if (mode === 'corner-tl' || mode === 'corner-br') {
        canvas.style.cursor = 'nwse-resize';
      } else if (mode === 'corner-tr' || mode === 'corner-bl') {
        canvas.style.cursor = 'nesw-resize';
      }
    };

    // Initial load
    setTimeout(() => {
      loadPreviewImage();
    }, 0);
  };
})();
