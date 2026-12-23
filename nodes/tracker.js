(function () {
  const defaultLine = { a: [0.5, 0.1], b: [0.5, 0.9], reverse: false };
  const svgNS = 'http://www.w3.org/2000/svg';

  window.NodeDefaults.tracker = { line: defaultLine };
  window.NodeDefaults.kalman_tracker = { line: defaultLine };
  window.App.updateTrackerPreview = (event) => {
    document.getElementById(event.node_id)?.dispatchEvent(new CustomEvent('tracker-tick', { detail: event }));
  };

  window.NodeRenderers.tracker = function (node, body, el, headerControls) {
    const line = node.properties.line ??= node.properties.lines?.left ?? structuredClone(defaultLine);
    delete node.properties.lines;
    const pins = [
      { name: 'image', label: 'Image' },
      { name: 'annotation', label: 'Annotation' },
      { name: 'class', label: 'Class', optional: true }
    ];
    body.appendChild(window.App.createPinsLayout(node, pins, pins));

    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'tracker-button';
    reset.textContent = 'Reset Counter';
    reset.title = 'Nolkan hitungan semua kelas';
    headerControls.prepend(reset);

    const counters = document.createElement('div');
    counters.className = 'tracker-counters';
    const table = document.createElement('table');
    const heading = table.createTHead().insertRow();
    const classHeading = document.createElement('th');
    classHeading.scope = 'col';
    classHeading.textContent = 'Kelas';
    heading.appendChild(classHeading);
    const rows = table.createTBody();
    counters.appendChild(table);

    const status = document.createElement('div');
    status.className = 'tracker-status';
    status.textContent = 'Menunggu frame';

    const stage = document.createElement('div');
    stage.className = 'tracker-stage';
    const viewport = document.createElement('div');
    viewport.className = 'tracker-viewport';
    const trackerName = node.type === 'kalman_tracker' ? 'Kalman Tracker' : 'ByteTrack';
    const image = document.createElement('img');
    image.alt = `Preview hasil ${trackerName}`;
    image.draggable = false;
    image.hidden = true;
    const overlay = document.createElementNS(svgNS, 'svg');
    overlay.setAttribute('aria-label', `Garis hitung ${trackerName}`);
    viewport.append(image, overlay);
    stage.appendChild(viewport);
    body.append(counters, status, stage);

    const api = `/api/tracker/${encodeURIComponent(node.id)}`;
    let lastVersion = -1;
    let frameWidth = 0;
    let frameHeight = 0;
    let latestFrame = 0;
    let requestedFrame = 0;
    let loadingFrame = false;
    let counterSignature = '';
    let drag = null;
    let saveLine = Promise.resolve();
    const parts = {};

    function renderCounters(counts) {
      const signature = JSON.stringify(counts);
      if (signature === counterSignature) return;
      counterSignature = signature;
      rows.replaceChildren();
      if (counts.length === 0) {
        const empty = rows.insertRow().insertCell();
        empty.colSpan = 2;
        empty.textContent = 'Menunggu kelas terdeteksi';
        return;
      }
      for (const item of counts) {
        const row = rows.insertRow();
        row.insertCell().textContent = item.name;
        row.insertCell().textContent = item.count;
      }
    }

    function renderGeometry() {
      const stageWidth = stage.clientWidth;
      const stageHeight = stage.clientHeight;
      const scale = frameWidth ? Math.min(stageWidth / frameWidth, stageHeight / frameHeight) : 1;
      const w = frameWidth ? frameWidth * scale : stageWidth;
      const h = frameHeight ? frameHeight * scale : stageHeight;
      if (!w || !h) return;
      viewport.style.width = `${w}px`;
      viewport.style.height = `${h}px`;
      overlay.setAttribute('viewBox', `0 0 ${w} ${h}`);

      const { a, b, reverse } = line;
      const { hit, start, end, arrow } = parts;
      const [x1, y1, x2, y2] = [a[0] * w, a[1] * h, b[0] * w, b[1] * h];
      for (const seg of [parts.line, hit]) {
        for (const [key, value] of Object.entries({ x1, y1, x2, y2 })) seg.setAttribute(key, value);
      }
      start.setAttribute('cx', x1);
      start.setAttribute('cy', y1);
      end.setAttribute('cx', x2);
      end.setAttribute('cy', y2);

      const length = Math.hypot(x2 - x1, y2 - y1);
      const direction = reverse ? -1 : 1;
      const nx = direction * (y1 - y2) / length;
      const ny = direction * (x2 - x1) / length;
      const mx = Math.max(14, Math.min(w - 14, (x1 + x2) / 2));
      const my = Math.max(14, Math.min(h - 14, (y1 + y2) / 2));
      const tipX = mx + nx * 13;
      const tipY = my + ny * 13;
      arrow.setAttribute('d', `M ${mx - nx * 13} ${my - ny * 13} L ${tipX} ${tipY}
        M ${tipX - nx * 7 + ny * 5} ${tipY - ny * 7 - nx * 5} L ${tipX} ${tipY}
        L ${tipX - nx * 7 - ny * 5} ${tipY - ny * 7 + nx * 5}`);
    }

    function requestFrame() {
      if (loadingFrame || requestedFrame === latestFrame || !el.isConnected) return;
      requestedFrame = latestFrame;
      loadingFrame = true;
      image.src = `${api}/frame?seq=${requestedFrame}`;
    }

    image.onload = () => {
      image.hidden = false;
      loadingFrame = false;
      requestFrame();
    };
    image.onerror = () => {
      loadingFrame = false;
      requestFrame();
    };

    function applyStatus(data) {
      if (!data || data.version <= lastVersion) return;
      lastVersion = data.version;
      renderCounters(data.counts);
      if (!data.seq) return;
      if (frameWidth !== data.width || frameHeight !== data.height) {
        frameWidth = data.width;
        frameHeight = data.height;
        renderGeometry();
      }
      latestFrame = data.seq;
      requestFrame();
      status.textContent = `${data.fps} fps · ${data.det_count} objek · ${data.track_count} ID`;
    }

    function commitLine() {
      window.App.saveCanvas();
      const config = JSON.stringify(line);
      saveLine = saveLine.then(async () => {
        const response = await fetch(`${api}/lines`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: config
        });
        if (!response.ok) throw new Error();
      }).catch(() => window.App.showToast('Garis Tracker gagal diperbarui.', 'error'));
    }

    function dragPoint(event) {
      const bounds = overlay.getBoundingClientRect();
      return [(event.clientX - bounds.left) / bounds.width, (event.clientY - bounds.top) / bounds.height];
    }

    function wireDrag(handle, endpoint) {
      handle.addEventListener('pointerdown', (event) => {
        if (event.button !== 0 || drag) return;
        event.preventDefault();
        event.stopPropagation();
        drag = { id: event.pointerId, origin: dragPoint(event), line: structuredClone(line) };
        handle.setPointerCapture(event.pointerId);
      });
      handle.addEventListener('pointermove', (event) => {
        if (drag?.id !== event.pointerId || !handle.hasPointerCapture(event.pointerId)) return;
        const [x, y] = dragPoint(event);
        const dx = x - drag.origin[0];
        const dy = y - drag.origin[1];
        const base = drag.line;
        const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
        if (endpoint) {
          const [ax, ay] = base[endpoint];
          const next = [clamp(ax + dx, 0, 1), clamp(ay + dy, 0, 1)];
          const other = line[endpoint === 'a' ? 'b' : 'a'];
          if (Math.hypot(next[0] - other[0], next[1] - other[1]) < 0.01) return;
          line[endpoint] = next;
        } else {
          const shiftX = clamp(dx, -Math.min(base.a[0], base.b[0]), 1 - Math.max(base.a[0], base.b[0]));
          const shiftY = clamp(dy, -Math.min(base.a[1], base.b[1]), 1 - Math.max(base.a[1], base.b[1]));
          line.a = [base.a[0] + shiftX, base.a[1] + shiftY];
          line.b = [base.b[0] + shiftX, base.b[1] + shiftY];
        }
        renderGeometry();
      });
      handle.addEventListener('pointerup', (event) => {
        if (drag?.id !== event.pointerId) return;
        drag = null;
        commitLine();
      });
      handle.addEventListener('lostpointercapture', () => {
        if (!drag) return;
        Object.assign(line, drag.line);
        drag = null;
        renderGeometry();
      });
    }

    const countHeading = document.createElement('th');
    countHeading.scope = 'col';
    countHeading.append('Jumlah');
    const flip = document.createElement('button');
    flip.type = 'button';
    flip.className = 'tracker-button tracker-flip';
    flip.textContent = '⇄';
    flip.title = 'Balik arah hitung garis';
    flip.setAttribute('aria-label', flip.title);
    flip.onclick = (event) => {
      event.stopPropagation();
      line.reverse = !line.reverse;
      renderGeometry();
      commitLine();
    };
    countHeading.appendChild(flip);
    heading.appendChild(countHeading);

    for (const [name, tag] of [['line', 'line'], ['arrow', 'path'], ['hit', 'line'], ['start', 'circle'], ['end', 'circle']]) {
      const part = document.createElementNS(svgNS, tag);
      part.classList.add(`tracker-${name}`);
      overlay.appendChild(part);
      parts[name] = part;
    }
    const { hit, start, end } = parts;
    for (const handle of [start, end]) handle.setAttribute('r', '6');
    wireDrag(hit, null);
    wireDrag(start, 'a');
    wireDrag(end, 'b');

    reset.onclick = async (event) => {
      event.stopPropagation();
      reset.disabled = true;
      try {
        const response = await fetch(`${api}/reset`, { method: 'POST' });
        if (!response.ok) throw new Error();
        applyStatus(await response.json());
      } catch {
        window.App.showToast('Counter Tracker gagal direset.', 'error');
      } finally {
        reset.disabled = false;
      }
    };

    el.addEventListener('tracker-tick', (event) => applyStatus(event.detail));
    new ResizeObserver(renderGeometry).observe(stage);
    renderCounters([]);
    fetch(api).then((response) => response.ok && response.json()).then(applyStatus).catch(() => {});
  };
  window.NodeRenderers.kalman_tracker = window.NodeRenderers.tracker;
})();
