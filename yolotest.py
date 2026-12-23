import os
import glob
import cv2
import numpy as np
from ultralytics import YOLO

def main():
    script_dir = os.path.dirname(os.path.abspath(__file__))
    model_path = os.path.join(script_dir, "model", "train_remote", "weights", "best.pt")

    # Pilih GPU: GPU 1 saat ini IDLE (~10.7 GB VRAM bebas). 
    # (GPU 0 sedang aktif menjalankan proses training lokal PID 2432).
    device = 1

    dataset_dir = os.path.join(script_dir, "dataset", "Mobil")
    # Jika folder dataset/Mobil kosong, gunakan dataset/mobilv1/images sebagai fallback
    if os.path.exists(dataset_dir) and len([f for _, _, files in os.walk(dataset_dir) for f in files]) == 0:
        fallback_dir = os.path.join(script_dir, "dataset", "mobilv1", "images")
        if os.path.exists(fallback_dir):
            print(f"Info: Folder {dataset_dir} kosong, menggunakan fallback: {fallback_dir}")
            dataset_dir = fallback_dir

    # Validasi model
    if not os.path.exists(model_path):
        print(f"Error: Model tidak ditemukan di: {model_path}")
        return

    # Validasi direktori dataset
    if not os.path.exists(dataset_dir):
        print(f"Error: Folder dataset tidak ditemukan di: {dataset_dir}")
        return

    # Ambil semua file gambar di dataset (mendukung direct file atau subfolder images)
    valid_exts = {".jpg", ".jpeg", ".png", ".bmp", ".webp"}
    image_files = []
    for root, _, files in os.walk(dataset_dir):
        for f in sorted(files):
            if os.path.splitext(f)[1].lower() in valid_exts:
                image_files.append(os.path.join(root, f))
    image_files = sorted(list(set(image_files)))

    if not image_files:
        print(f"Error: Tidak ada gambar ditemukan di {dataset_dir}")
        return

    print(f"Memuat model YOLO: {model_path}...")
    print(f"Menggunakan perangkat: GPU {device} (RTX 3060 - IDLE, VRAM bebas ~10.7 GB)")
    model = YOLO(model_path)
    print(f"Kelas terdaftar ({len(model.names)}): {model.names}")
    print(f"Total gambar ditemukan: {len(image_files)}")

    window_name = "YOLO Segment Preview - best.pt"
    cv2.namedWindow(window_name, cv2.WINDOW_AUTOSIZE)

    # State variables
    state = {
        "current_idx": 0,
        "conf": 25,  # 0.25
        "iou": 45,   # 0.45
        "dirty": True,
        "btn_prev": (10, 8, 130, 38),   # x1, y1, x2, y2
        "btn_next": (140, 8, 260, 38)
    }

    # Callback slider
    def on_conf_change(val):
        val = max(1, val)
        if val != state["conf"]:
            state["conf"] = val
            state["dirty"] = True

    def on_iou_change(val):
        val = max(1, val)
        if val != state["iou"]:
            state["iou"] = val
            state["dirty"] = True

    def on_img_change(val):
        if 0 <= val < len(image_files) and val != state["current_idx"]:
            state["current_idx"] = val
            state["dirty"] = True

    # Mouse click untuk tombol visual [< Prev] dan [Next >]
    def on_mouse(event, x, y, flags, param):
        if event == cv2.EVENT_LBUTTONDOWN:
            p = state["btn_prev"]
            n = state["btn_next"]
            if p[0] <= x <= p[2] and p[1] <= y <= p[3]:
                if state["current_idx"] > 0:
                    state["current_idx"] -= 1
                    cv2.setTrackbarPos("Image", window_name, state["current_idx"])
                    state["dirty"] = True
            elif n[0] <= x <= n[2] and n[1] <= y <= n[3]:
                if state["current_idx"] < len(image_files) - 1:
                    state["current_idx"] += 1
                    cv2.setTrackbarPos("Image", window_name, state["current_idx"])
                    state["dirty"] = True

    # Pasang sliders (Trackbars)
    cv2.createTrackbar("Conf (%)", window_name, state["conf"], 100, on_conf_change)
    cv2.createTrackbar("IoU (%)", window_name, state["iou"], 100, on_iou_change)
    cv2.createTrackbar("Image", window_name, state["current_idx"], len(image_files) - 1, on_img_change)
    cv2.setMouseCallback(window_name, on_mouse)

    print("\n--- KONTROL PREVIEW ---")
    print(" - Tombol [A] atau [Left Arrow] : Gambar sebelumnya")
    print(" - Tombol [D] atau [Right Arrow] : Gambar berikutnya")
    print(" - Klik mouse pada tombol [< PREV] / [NEXT >] di layar")
    print(" - Geser slider 'Conf (%)' / 'IoU (%)' untuk langsung re-detect")
    print(" - Geser slider 'Image' untuk lompat ke gambar mana saja")
    print(" - Tekan [Q] atau [ESC] untuk keluar\n")

    while True:
        if state["dirty"]:
            img_path = image_files[state["current_idx"]]
            conf_val = state["conf"] / 100.0
            iou_val = state["iou"] / 100.0
            filename = os.path.basename(img_path)

            print(f"[{state['current_idx'] + 1}/{len(image_files)}] Deteksi {filename} (conf={conf_val:.2f}, iou={iou_val:.2f})...")
            
            # Prediksi segmentasi dengan YOLO
            results = model.predict(
                img_path,
                conf=conf_val,
                iou=iou_val,
                imgsz=1024,
                device=device,
                verbose=False
            )

            # Standard Ultralytics plot: bbox, mask, conf, class name (warna konsisten per class)
            annotated_img = results[0].plot(
                conf=True,
                labels=True,
                boxes=True,
                masks=True
            )

            # Hitung deteksi per class
            det_counts = {}
            if results[0].boxes is not None and len(results[0].boxes) > 0:
                classes = results[0].boxes.cls.cpu().numpy().astype(int)
                for c in classes:
                    cname = model.names.get(c, str(c))
                    det_counts[cname] = det_counts.get(cname, 0) + 1

            # Resize keeping aspect ratio agar nyaman di layar (max 1280x720)
            orig_h, orig_w = annotated_img.shape[:2]
            max_w, max_h = 1280, 720
            scale = min(max_w / orig_w, max_h / orig_h, 1.0)
            disp_w = int(orig_w * scale)
            disp_h = int(orig_h * scale)
            resized_view = cv2.resize(annotated_img, (disp_w, disp_h))

            # Tambahkan bar kontrol & status di bagian atas
            bar_h = 46
            canvas = np.zeros((disp_h + bar_h, disp_w, 3), dtype=np.uint8)
            canvas[:bar_h, :] = (40, 40, 40)
            canvas[bar_h:, :] = resized_view

            # Tombol PREV [< PREV]
            p = state["btn_prev"]
            prev_color = (70, 70, 70) if state["current_idx"] > 0 else (50, 50, 50)
            cv2.rectangle(canvas, (p[0], p[1]), (p[2], p[3]), prev_color, -1)
            cv2.rectangle(canvas, (p[0], p[1]), (p[2], p[3]), (120, 120, 120), 1)
            cv2.putText(canvas, "< PREV (A)", (p[0] + 12, p[1] + 20), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 255), 1, cv2.LINE_AA)

            # Tombol NEXT [NEXT >]
            n = state["btn_next"]
            next_color = (70, 70, 70) if state["current_idx"] < len(image_files) - 1 else (50, 50, 50)
            cv2.rectangle(canvas, (n[0], n[1]), (n[2], n[3]), next_color, -1)
            cv2.rectangle(canvas, (n[0], n[1]), (n[2], n[3]), (120, 120, 120), 1)
            cv2.putText(canvas, "NEXT (D) >", (n[0] + 12, n[1] + 20), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 255), 1, cv2.LINE_AA)

            # Info teks (posisi gambar & ringkasan objek terdeteksi)
            info_text = f"[{state['current_idx'] + 1}/{len(image_files)}] {filename} | "
            if det_counts:
                info_text += "Deteksi: " + ", ".join([f"{k}:{v}" for k, v in det_counts.items()])
            else:
                info_text += "Deteksi: 0 objek"
            
            cv2.putText(canvas, info_text, (280, 26), cv2.FONT_HERSHEY_SIMPLEX, 0.52, (200, 240, 255), 1, cv2.LINE_AA)

            cv2.imshow(window_name, canvas)
            state["dirty"] = False

        # Tangkap keypress (gunakan waitKeyEx untuk mendeteksi tanda panah di Windows)
        key = cv2.waitKeyEx(25)
        if key != -1:
            k8 = key & 0xFF
            # Left arrow (Windows: 2424832 / 37) atau 'a' / 'A'
            if key in (2424832, 2424832 & 0xFFFF, 37) or k8 in (ord('a'), ord('A'), ord('['), ord('p'), ord('P')):
                if state["current_idx"] > 0:
                    state["current_idx"] -= 1
                    cv2.setTrackbarPos("Image", window_name, state["current_idx"])
                    state["dirty"] = True
            # Right arrow (Windows: 2555904 / 39) atau 'd' / 'D'
            elif key in (2555904, 2555904 & 0xFFFF, 39) or k8 in (ord('d'), ord('D'), ord(']'), ord('n'), ord('N')):
                if state["current_idx"] < len(image_files) - 1:
                    state["current_idx"] += 1
                    cv2.setTrackbarPos("Image", window_name, state["current_idx"])
                    state["dirty"] = True
            # Refresh / re-detect 'r' / 'R'
            elif k8 in (ord('r'), ord('R')):
                state["dirty"] = True
            # Keluar 'q' / 'Q' / ESC
            elif k8 in (27, ord('q'), ord('Q')):
                break

        # Cek jika window telah ditutup user dengan tombol [X]
        if cv2.getWindowProperty(window_name, cv2.WND_PROP_VISIBLE) < 1:
            break

    cv2.destroyAllWindows()
    print("Selesai.")

if __name__ == "__main__":
    main()
