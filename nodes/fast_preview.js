(function() {
  window.NodeDefaults.fast_preview = {};

  window.NodeRenderers.fast_preview = function(node, body, el) {
    const pins = window.App.createPinsLayout(
      node,
      [
        { name: 'image', label: 'Image' },
        { name: 'annotation', label: 'Annotation' },
        { name: 'class', label: 'Class', optional: true }
      ],
      []
    );
    body.appendChild(pins);

    // Compact live stats bar
    const statusBar = document.createElement('div');
    statusBar.id = `fast-preview-status-${node.id}`;
    statusBar.style.cssText = 'display:flex; justify-content:space-between; align-items:center; font-size:0.7rem; color:var(--text-muted); padding:2px 4px; background:rgba(0,0,0,0.22); border-radius:4px;';
    statusBar.textContent = 'Idle (Menunggu flow...)';
    body.appendChild(statusBar);

    // Single annotated image stream container (no crop cards, auto-scales with node resize)
    const previewContainer = document.createElement('div');
    previewContainer.className = 'preview-container fast-preview-box';
    previewContainer.id = `preview-container-${node.id}`;
    previewContainer.style.cssText = 'width:100%; min-height:200px; flex:1; display:flex; align-items:center; justify-content:center; position:relative; overflow:hidden; background:#070b14; border:1px solid var(--border); border-radius:8px; box-sizing:border-box;';

    const previewPlaceholder = document.createElement('span');
    previewPlaceholder.className = 'preview-placeholder';
    previewPlaceholder.textContent = 'Fast Preview siap (hanya gambar hasil anotasi)';

    const previewImg = document.createElement('img');
    previewImg.className = 'preview-img';
    previewImg.id = `fast-preview-img-${node.id}`;
    previewImg.style.cssText = 'width:100%; height:100%; object-fit:contain; display:none;';
    previewImg.draggable = false;

    previewContainer.append(previewPlaceholder, previewImg);
    body.appendChild(previewContainer);
  };
})();
