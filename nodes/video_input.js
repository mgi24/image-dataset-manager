(function () {
  window.NodeDefaults.video_input = { video_file: '', video_name: '', video_fps: null, video_mode: 'realtime' };

  window.NodeRenderers.video_input = function (node, body, el) {
    body.appendChild(window.App.createPinsLayout(node, [], [{ name: 'image', label: 'Image' }]));

    const modeGroup = document.createElement('label');
    modeGroup.className = 'field-group';
    const modeLabel = document.createElement('span');
    modeLabel.className = 'field-label';
    modeLabel.textContent = 'Mode Video';
    const mode = document.createElement('select');
    mode.className = 'field-input';
    mode.add(new Option('Real-time', 'realtime'));
    mode.add(new Option('Sequential', 'sequential'));
    mode.value = node.properties.video_mode === 'sequential' ? 'sequential' : 'realtime';
    mode.onchange = () => {
      node.properties.video_mode = mode.value;
      window.App.saveCanvas();
    };
    modeGroup.append(modeLabel, mode);
    body.appendChild(modeGroup);

    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = 'video/*,.mp4,.m4v,.mov,.webm,.mkv,.avi,.mpg,.mpeg';
    fileInput.hidden = true;
    const choose = document.createElement('button');
    choose.type = 'button';
    choose.className = 'btn btn-secondary';
    choose.textContent = 'Pilih Video';
    choose.onclick = () => fileInput.click();

    const filename = document.createElement('div');
    filename.className = 'video-input-filename';
    const status = document.createElement('div');
    status.className = 'tracker-status';
    status.setAttribute('role', 'status');
    const preview = document.createElement('video');
    preview.controls = true;
    preview.muted = true;
    preview.playsInline = true;
    preview.preload = 'metadata';

    function showVideo() {
      const { video_file, video_name, video_fps } = node.properties;
      filename.textContent = video_name || 'Belum ada video';
      filename.title = video_name || '';
      status.textContent = video_fps ? `${Number(video_fps.toFixed(2))} FPS sumber` : '';
      preview.hidden = !video_file;
      if (video_file) preview.src = `/api/video-input/media/${encodeURIComponent(video_file)}`;
    }

    fileInput.onchange = async () => {
      const file = fileInput.files[0];
      if (!file) return;
      choose.disabled = true;
      status.textContent = 'Mengunggah dan membaca video…';
      try {
        const form = new FormData();
        form.append('file', file);
        const response = await fetch('/api/video-input/upload', { method: 'POST', body: form });
        const data = await response.json();
        if (!response.ok) throw new Error(data.detail || 'Unggah video gagal.');
        if (!window.App.getNodes().includes(node)) return;
        Object.assign(node.properties, { video_file: data.file_id, video_name: data.filename, video_fps: data.fps });
        showVideo();
        window.App.saveCanvas();
        window.App.refreshConnectedPointers(node.id);
      } catch (error) {
        status.textContent = error.message;
        window.App.showToast(error.message, 'error');
      } finally {
        choose.disabled = false;
        fileInput.value = '';
      }
    };

    preview.onerror = () => {
      preview.hidden = true;
      status.textContent = 'Preview browser tidak tersedia untuk format video ini.';
    };
    body.append(fileInput, choose, filename, status, preview);
    showVideo();
  };
})();
