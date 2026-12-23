from collections import defaultdict, deque
from math import hypot
import os
import threading
import time
import cv2
import numpy as np
import torch
from deep_sort_realtime.deepsort_tracker import DeepSort
from ultralytics import YOLO
from nodes.tracker import CountingLine, track_color

# Hardcoded configuration (disamakan dengan benchmark.py)
#MODEL_PATH = r"f:\CODING\vehicledetect\model\BALL11sSEG.pt"
MODEL_PATH = r"f:\CODING\vehicledetect\model\BALL11sbox.pt"
# MODEL_PATH = r"f:\CODING\vehicledetect\model\BALL11mSEG.pt"
# MODEL_PATH = r"f:\CODING\vehicledetect\model\BALL1mBOX.pt"
# MODEL_PATH = r"f:\CODING\vehicledetect\model\ballx_segment.pt"

SORT_MODEL_PATH = r"f:\CODING\vehicledetect\sort_model\mobilenetv2_bottleneck_wts.pt"
VIDEO_PATH = r"f:\CODING\vehicledetect\video\test_video.mp4"
DET_PATH = r"f:\CODING\vehicledetect\det.txt"
RENDER_TRACK = True  # True: render ulang video lengkap (rainbow track ID, tail, counter line, info frame ke-skip)
RENDER_VIDEO_PATH = r"f:\CODING\vehicledetect\video\deep_sort_tracked.mp4"
TRAIL_MAXLEN = 60
STREAM_FPS = 30.0
DEVICE = "cuda:0" if torch.cuda.is_available() else "cpu"
IMGSZ = 640
CONF = 0.25
WARMUP = 10
MOVING_AVG_WINDOW = 30

# Counting line threshold (sesuai flow /6 di annodes.db)
COUNTING_LINE = CountingLine(
    a=(0.0, 0.6394703774539447),
    b=(1.0, 0.6462323422995331),
    reverse=False,
)


class VirtualRtspStream:
    """Simulates a fixed-FPS RTSP camera stream from a local video file (single pass, drops unread frames)."""

    def __init__(self, video_path: str, target_fps: float = 30.0):
        self.video_path = video_path
        self.target_fps = target_fps
        self.interval = 1.0 / target_fps
        self._lock = threading.Lock()
        self._cond = threading.Condition(self._lock)
        self._running = False
        self._eof = False
        self._thread = None
        self._latest_frame = None
        self._frame_id = 0
        self._cap = None
        self.width = 0
        self.height = 0
        self.total_frames = 0
        self.first_frame = None

    def open(self) -> None:
        cap = cv2.VideoCapture(self.video_path)
        if not cap.isOpened():
            raise RuntimeError(f"Gagal membuka video: {self.video_path}")
        self.width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
        self.height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        self.total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
        ok, frame = cap.read()
        if not ok or frame is None:
            cap.release()
            raise RuntimeError(f"Video kosong atau gagal membaca frame pertama: {self.video_path}")
        self.first_frame = frame
        cap.set(cv2.CAP_PROP_POS_FRAMES, 0)
        self._cap = cap

    def start(self) -> None:
        if self._cap is None:
            self.open()
        self._eof = False
        self._running = True
        self._thread = threading.Thread(target=self._produce, args=(self._cap,), daemon=True)
        self._thread.start()

    def _produce(self, cap: cv2.VideoCapture) -> None:
        try:
            next_t = time.perf_counter()
            while self._running:
                ok, frame = cap.read()
                if not ok or frame is None:
                    break

                with self._lock:
                    self._latest_frame = frame
                    self._frame_id += 1
                    self._cond.notify_all()

                next_t += self.interval
                sleep_s = next_t - time.perf_counter()
                if sleep_s > 0:
                    time.sleep(sleep_s)
                elif sleep_s < -self.interval:
                    next_t = time.perf_counter()
        finally:
            cap.release()
            with self._lock:
                self._eof = True
                self._running = False
                self._cond.notify_all()

    def current_frame_id(self) -> int:
        with self._lock:
            return self._frame_id

    def get_next_frame(self, last_seen_id: int, timeout: float = 5.0):
        deadline = time.perf_counter() + timeout
        with self._lock:
            while self._frame_id <= last_seen_id:
                if self._eof or not self._running:
                    return None, self._frame_id
                rem = deadline - time.perf_counter()
                if rem <= 0:
                    raise TimeoutError("Timeout menunggu frame dari virtual RTSP stream.")
                self._cond.wait(timeout=min(0.1, rem))
            return self._latest_frame.copy(), self._frame_id

    def stop(self) -> None:
        with self._lock:
            self._running = False
            self._cond.notify_all()
        if self._thread and self._thread.is_alive():
            self._thread.join(timeout=2.0)


class LineCrossingCounter:
    """Line-crossing counter matching TrackerState._check_crossings in nodes/tracker.py."""

    def __init__(self, line: CountingLine):
        self.line = line
        self.observations: dict[str, tuple[float, float, float, bool]] = {}
        self.counts: dict[int, int] = {}

    def check(self, track_id: str, class_id: int, x: float, y: float) -> None:
        ax, ay = self.line.a
        dx, dy = self.line.b[0] - ax, self.line.b[1] - ay
        direction = -1 if self.line.reverse else 1
        distance = direction * (dx * (y - ay) - dy * (x - ax)) / hypot(dx, dy)
        if abs(distance) < 0.002:
            return
        old_x, old_y, old_distance, counted = self.observations.get(track_id, (x, y, distance, False))
        if not counted and old_distance < 0 < distance:
            t = -old_distance / (distance - old_distance)
            cross_x = old_x + t * (x - old_x)
            cross_y = old_y + t * (y - old_y)
            projection = ((cross_x - ax) * dx + (cross_y - ay) * dy) / (dx * dx + dy * dy)
            if 0 <= projection <= 1:
                self.counts[class_id] = self.counts.get(class_id, 0) + 1
                counted = True
        self.observations[track_id] = (x, y, distance, counted)

    def prune(self, live_ids: set[str]) -> None:
        self.observations = {k: v for k, v in self.observations.items() if k in live_ids}


def sync_device(device: str) -> None:
    if "cuda" in device.lower() and torch.cuda.is_available():
        torch.cuda.synchronize()


def _to_deepsort_ltwh(x1n: float, y1n: float, x2n: float, y2n: float, width: int, height: int):
    x1 = max(0.0, min(float(width), x1n * width))
    y1 = max(0.0, min(float(height), y1n * height))
    x2 = max(0.0, min(float(width), x2n * width))
    y2 = max(0.0, min(float(height), y2n * height))
    w = x2 - x1
    h = y2 - y1
    if w <= 0.0 or h <= 0.0:
        return None
    # Pastikan slicing crop_bb pada deep_sort_realtime (memakai int()) tidak menghasilkan crop kosong
    crop_l = max(0, int(x1))
    crop_t = max(0, int(y1))
    crop_r = min(width, int(x1) + int(w))
    crop_b = min(height, int(y1) + int(h))
    if crop_r <= crop_l or crop_b <= crop_t:
        return None
    return [x1, y1, w, h]


def _track_id_color(track_id: str) -> tuple[int, int, int]:
    try:
        tid_num = int(track_id)
    except (TypeError, ValueError):
        tid_num = abs(hash(track_id))
    return track_color(tid_num)


def _draw_counter_line(vis: np.ndarray, line: CountingLine, width: int, height: int) -> None:
    ax, ay = line.a
    bx, by = line.b
    p1 = (int(round(ax * (width - 1))), int(round(ay * (height - 1))))
    p2 = (int(round(bx * (width - 1))), int(round(by * (height - 1))))
    cyan = (255, 225, 0)  # BGR cyan seperti UI tracker
    cv2.line(vis, p1, p2, (18, 18, 18), 6, cv2.LINE_AA)
    cv2.line(vis, p1, p2, cyan, 3, cv2.LINE_AA)
    cv2.circle(vis, p1, 7, (18, 18, 18), -1, cv2.LINE_AA)
    cv2.circle(vis, p1, 5, cyan, -1, cv2.LINE_AA)
    cv2.circle(vis, p2, 7, (18, 18, 18), -1, cv2.LINE_AA)
    cv2.circle(vis, p2, 5, cyan, -1, cv2.LINE_AA)

    # Panah arah crossing di titik tengah garis
    dx_px, dy_px = float(p2[0] - p1[0]), float(p2[1] - p1[1])
    norm = hypot(dx_px, dy_px)
    if norm > 1e-6:
        direction = -1.0 if line.reverse else 1.0
        nx = direction * (-dy_px / norm)
        ny = direction * (dx_px / norm)
        mid = ((p1[0] + p2[0]) * 0.5, (p1[1] + p2[1]) * 0.5)
        arrow_start = (int(round(mid[0] - nx * 16)), int(round(mid[1] - ny * 16)))
        arrow_end = (int(round(mid[0] + nx * 24)), int(round(mid[1] + ny * 24)))
        cv2.arrowedLine(vis, arrow_start, arrow_end, (18, 18, 18), 5, cv2.LINE_AA, tipLength=0.45)
        cv2.arrowedLine(vis, arrow_start, arrow_end, cyan, 2, cv2.LINE_AA, tipLength=0.45)


def _render_tracking_frame(
    frame: np.ndarray,
    video_fid: int,
    total_frames: int,
    is_skipped: bool,
    observed_items: list[tuple[str, int, float | None, tuple[float, float, float, float]]],
    trails: dict[str, deque],
    line: CountingLine,
    counts: dict[int, int],
    class_names: dict,
    skipped_so_far: list[int],
) -> np.ndarray:
    height, width = frame.shape[:2]
    vis = frame.copy()

    if observed_items:
        overlay = vis.copy()
        draw_cmds = []
        for tid, cls_id, conf, ltrb in observed_items:
            bgr = _track_id_color(tid)
            x1 = max(0, min(width - 1, int(round(ltrb[0]))))
            y1 = max(0, min(height - 1, int(round(ltrb[1]))))
            x2 = max(0, min(width - 1, int(round(ltrb[2]))))
            y2 = max(0, min(height - 1, int(round(ltrb[3]))))
            cv2.rectangle(overlay, (x1, y1), (x2, y2), bgr, -1)
            draw_cmds.append((tid, cls_id, conf, (x1, y1, x2, y2), bgr))
        cv2.addWeighted(overlay, 0.22, vis, 0.78, 0, vis)

        # Render tail (jejak) rainbow per track ID
        for tid, _, _, _, bgr in draw_cmds:
            trail = trails.get(tid)
            if trail:
                pts = np.rint(np.asarray(trail) * (width - 1, height - 1)).astype(np.int32)
                if len(pts) > 1:
                    cv2.polylines(vis, [pts], False, (18, 18, 18), 5, cv2.LINE_AA)
                    cv2.polylines(vis, [pts], False, bgr, 2, cv2.LINE_AA)
                cv2.circle(vis, tuple(pts[-1]), 4, bgr, -1, cv2.LINE_AA)

        # Render bounding box & label rainbow Track ID
        for tid, cls_id, conf, (x1, y1, x2, y2), bgr in draw_cmds:
            cv2.rectangle(vis, (x1, y1), (x2, y2), bgr, 2, cv2.LINE_AA)
            cls_name = class_names.get(cls_id, str(cls_id))
            lbl = f"ID {tid} | {cls_name}" if conf is None else f"ID {tid} | {cls_name} {conf:.2f}"
            (tw, th), baseline = cv2.getTextSize(lbl, cv2.FONT_HERSHEY_SIMPLEX, 0.55, 2)
            ly1 = max(0, y1 - th - baseline - 6)
            ly2 = ly1 + th + baseline + 6
            lx2 = min(width, x1 + tw + 10)
            cv2.rectangle(vis, (x1, ly1), (lx2, ly2), bgr, -1)
            lum = 0.299 * bgr[2] + 0.587 * bgr[1] + 0.114 * bgr[0]
            txt_col = (15, 15, 15) if lum > 150 else (245, 245, 245)
            cv2.putText(vis, lbl, (x1 + 5, ly2 - baseline - 3), cv2.FONT_HERSHEY_SIMPLEX, 0.55, txt_col, 2, cv2.LINE_AA)

    _draw_counter_line(vis, line, width, height)

    # HUD info frame, counter, dan status skip (det.txt missed frame)
    total_crossed = sum(counts.values())
    status_txt = f"SKIPPED / MISSED IN det.txt (#{video_fid})" if is_skipped else f"PROCESSED (#{video_fid})"
    recent_skips = ", ".join(str(x) for x in skipped_so_far[-8:]) if skipped_so_far else "-"
    if len(skipped_so_far) > 8:
        recent_skips = "..., " + recent_skips

    hud_lines = [
        (f"Frame {video_fid}/{total_frames} | {status_txt}", (0, 120, 255) if is_skipped else (120, 255, 150)),
        (f"DeepSORT Objects Crossed: {total_crossed}", (255, 255, 255)),
        (f"Skipped Frames ({len(skipped_so_far)}): [{recent_skips}]", (180, 210, 255)),
    ]
    hud_w = 560
    hud_h = 22 + len(hud_lines) * 28
    hud_overlay = vis.copy()
    cv2.rectangle(hud_overlay, (14, 14), (14 + hud_w, 14 + hud_h), (15, 15, 20), -1)
    cv2.addWeighted(hud_overlay, 0.72, vis, 0.28, 0, vis)
    cv2.rectangle(vis, (14, 14), (14 + hud_w, 14 + hud_h), (0, 90, 255) if is_skipped else (255, 225, 0), 2)

    for idx, (text, col) in enumerate(hud_lines):
        cv2.putText(vis, text, (26, 42 + idx * 28), cv2.FONT_HERSHEY_SIMPLEX, 0.62, col, 2, cv2.LINE_AA)

    if is_skipped:
        banner = f"FRAME #{video_fid} SKIPPED (MISSED IN det.txt)"
        (bw, bh), _ = cv2.getTextSize(banner, cv2.FONT_HERSHEY_SIMPLEX, 0.85, 2)
        bx = max(14, (width - bw) // 2)
        cv2.rectangle(vis, (bx - 14, 16), (bx + bw + 14, 28 + bh + 12), (0, 0, 190), -1)
        cv2.putText(vis, banner, (bx, 24 + bh), cv2.FONT_HERSHEY_SIMPLEX, 0.85, (255, 255, 255), 2, cv2.LINE_AA)

    return vis


def run_post_deep_sort_tracker(det_path: str, video_path: str, width: int, height: int, class_names: dict) -> None:
    use_gpu = "cuda" in DEVICE.lower() and torch.cuda.is_available()
    mode_label = f"GPU ({DEVICE}, FP16)" if use_gpu else "CPU"
    print(f"\n=== POST-DETECTION DEEPSORT TRACKER ({mode_label}) ===")
    print(f"Membaca deteksi dari : {det_path}")
    print(f"Membaca frame dari   : {video_path}")
    print(f"Re-ID Model          : {SORT_MODEL_PATH}")
    print(f"Render Track Video   : {RENDER_TRACK}" + (f" -> {RENDER_VIDEO_PATH}" if RENDER_TRACK else ""))

    if not os.path.exists(SORT_MODEL_PATH):
        raise FileNotFoundError(f"Model DeepSORT Re-ID tidak ditemukan: {SORT_MODEL_PATH}")

    detections_by_frame = defaultdict(list)
    skipped_from_det = set()
    total_det_rows = 0

    with open(det_path, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            if line.startswith("#"):
                if line.startswith("# skipped_frame,"):
                    skipped_from_det.add(int(line.split(",")[1]))
                continue
            parts = line.split(",")
            fid = int(parts[0])
            cls_id = int(parts[1])
            conf = float(parts[2])
            x1n, y1n, x2n, y2n = map(float, parts[3:7])
            detections_by_frame.setdefault(fid, [])
            if cls_id >= 0:
                ltwh = _to_deepsort_ltwh(x1n, y1n, x2n, y2n, width, height)
                if ltwh is not None:
                    detections_by_frame[fid].append((ltwh, conf, cls_id))
                    total_det_rows += 1

    recorded_frames = sorted(detections_by_frame.keys())
    if not recorded_frames:
        print("Tidak ada frame deteksi untuk diproses tracker.")
        return

    tracker = DeepSort(
        max_age=12,  # Samakan dengan KalmanTracker.max_missed=12 agar track cepat dihapus setelah keluar layar
        n_init=2,  # Jumlah deteksi beruntun minimal agar track baru berstatus confirmed
        # Bola bergerak cepat sehingga IoU antar-frame kecil (<0.3) & dimensi bbox fluktuatif
        max_iou_distance=0.95,  # Batas jarak IoU (1 - IoU) untuk mencocokkan track yang belum confirmed / baru miss
        max_cosine_distance=0.3,  # Batas jarak cosine fitur visual Re-ID; makin kecil makin ketat kemiripannya
        gating_only_position=True,  # Gating Kalman hanya cek posisi (x, y), abaikan perubahan ukuran/rasio bbox
        nn_budget=100,  # Maksimal jumlah vektor fitur Re-ID yang disimpan per track untuk pencocokan
        embedder="mobilenet",  # Backbone CNN untuk ekstraksi fitur visual (appearance embedding) dari crop bbox
        half=use_gpu,  # Pakai FP16 (half precision) di GPU agar inferensi Re-ID lebih cepat & hemat VRAM
        bgr=True,  # Format frame input dari OpenCV adalah BGR (bukan RGB)
        embedder_gpu=use_gpu,  # Jalankan ekstraksi fitur Re-ID di GPU (CUDA) jika tersedia, fallback ke CPU jika False
        embedder_wts=SORT_MODEL_PATH,  # Path file bobot model Re-ID lokal di folder sort_model
    )
    counter = LineCrossingCounter(COUNTING_LINE)
    trails: dict[str, deque] = {}

    cap = cv2.VideoCapture(video_path)
    if not cap.isOpened():
        raise RuntimeError(f"Gagal membuka video untuk DeepSORT: {video_path}")

    total_video_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT)) or max(recorded_frames)
    src_fps = cap.get(cv2.CAP_PROP_FPS)
    out_fps = float(src_fps) if src_fps and src_fps > 0 else STREAM_FPS
    writer = None
    if RENDER_TRACK:
        os.makedirs(os.path.dirname(RENDER_VIDEO_PATH), exist_ok=True)
        writer = cv2.VideoWriter(RENDER_VIDEO_PATH, cv2.VideoWriter_fourcc(*"mp4v"), out_fps, (width, height))
        if not writer.isOpened():
            cap.release()
            raise RuntimeError(f"Gagal membuat VideoWriter: {RENDER_VIDEO_PATH}")

    sync_device(DEVICE)
    track_elapsed = 0.0
    decode_elapsed = 0.0
    render_elapsed = 0.0
    rendered_frames_count = 0
    missed_frames_seen: list[int] = []
    t_total_start = time.perf_counter()

    try:
        video_fid = 0
        with torch.inference_mode():
            if RENDER_TRACK:
                while True:
                    t_dec0 = time.perf_counter()
                    ok, frame = cap.read()
                    decode_elapsed += time.perf_counter() - t_dec0
                    if not ok or frame is None:
                        break
                    video_fid += 1

                    observed_items = []
                    is_skipped = video_fid not in detections_by_frame
                    if is_skipped:
                        missed_frames_seen.append(video_fid)
                    else:
                        raw_dets = detections_by_frame[video_fid]
                        t_trk0 = time.perf_counter()
                        tracks = tracker.update_tracks(raw_dets, frame=frame)
                        live_ids = set()
                        for track in tracks:
                            tid = str(track.track_id)
                            live_ids.add(tid)
                            if track.time_since_update != 0:
                                continue
                            ltrb = track.to_ltrb(orig=True)
                            if ltrb is None:
                                continue
                            cls_val = track.get_det_class()
                            cls_id = int(cls_val) if cls_val is not None else 0
                            cx = float((ltrb[0] + ltrb[2]) / (2.0 * width))
                            cy = float((ltrb[1] + ltrb[3]) / (2.0 * height))
                            counter.check(tid, cls_id, cx, cy)
                            trail = trails.setdefault(tid, deque(maxlen=TRAIL_MAXLEN))
                            trail.append((cx, cy))
                            observed_items.append((tid, cls_id, track.get_det_conf(), (float(ltrb[0]), float(ltrb[1]), float(ltrb[2]), float(ltrb[3]))))
                        counter.prune(live_ids)
                        trails = {k: v for k, v in trails.items() if k in live_ids}
                        sync_device(DEVICE)
                        track_elapsed += time.perf_counter() - t_trk0

                    t_ren0 = time.perf_counter()
                    vis = _render_tracking_frame(
                        frame=frame,
                        video_fid=video_fid,
                        total_frames=total_video_frames,
                        is_skipped=is_skipped,
                        observed_items=observed_items,
                        trails=trails,
                        line=COUNTING_LINE,
                        counts=counter.counts,
                        class_names=class_names,
                        skipped_so_far=missed_frames_seen,
                    )
                    writer.write(vis)
                    render_elapsed += time.perf_counter() - t_ren0
                    rendered_frames_count += 1
            else:
                for fid in recorded_frames:
                    t_dec0 = time.perf_counter()
                    while video_fid < fid - 1:
                        if not cap.grab():
                            raise RuntimeError(f"Video berakhir sebelum mencapai frame {fid}.")
                        video_fid += 1
                        missed_frames_seen.append(video_fid)
                    ok, frame = cap.read()
                    if not ok or frame is None:
                        raise RuntimeError(f"Gagal membaca frame {fid} dari video: {video_path}")
                    video_fid += 1
                    decode_elapsed += time.perf_counter() - t_dec0

                    raw_dets = detections_by_frame[fid]
                    t_trk0 = time.perf_counter()
                    tracks = tracker.update_tracks(raw_dets, frame=frame)
                    live_ids = set()
                    for track in tracks:
                        tid = str(track.track_id)
                        live_ids.add(tid)
                        if track.time_since_update != 0:
                            continue
                        ltrb = track.to_ltrb(orig=True)
                        if ltrb is None:
                            continue
                        cls_val = track.get_det_class()
                        cls_id = int(cls_val) if cls_val is not None else 0
                        cx = float((ltrb[0] + ltrb[2]) / (2.0 * width))
                        cy = float((ltrb[1] + ltrb[3]) / (2.0 * height))
                        counter.check(tid, cls_id, cx, cy)
                    counter.prune(live_ids)
                    sync_device(DEVICE)
                    track_elapsed += time.perf_counter() - t_trk0
                missed_frames_seen = sorted(set(missed_frames_seen) | skipped_from_det)
    finally:
        cap.release()
        if writer is not None:
            writer.release()

    total_elapsed = time.perf_counter() - t_total_start
    n_frames = len(recorded_frames)
    tracker_fps = n_frames / track_elapsed if track_elapsed > 0 else 0.0
    end_to_end_fps = n_frames / total_elapsed if total_elapsed > 0 else 0.0
    seen_classes = sorted(set(class_names.keys()) | set(counter.counts.keys()))
    total_crossed = sum(counter.counts.values())
    total_track_ids = max(0, tracker.tracker._next_id - 1)
    all_skipped = sorted(set(missed_frames_seen) | skipped_from_det)

    print(f"Frames Tracked : {n_frames} frames ({total_det_rows} deteksi bbox | {total_track_ids} Track IDs)")
    print(f"Missed/Skipped : {len(all_skipped)} frames {all_skipped if all_skipped else '[]'}")
    print(f"DeepSORT Time  : {track_elapsed * 1000:.2f} ms (Re-ID + SORT saja)")
    print(f"DeepSORT FPS   : {tracker_fps:.2f} FPS (Re-ID + SORT saja)")
    if RENDER_TRACK:
        print(f"Render Video   : {RENDER_VIDEO_PATH} ({rendered_frames_count} frames @ {out_fps:.2f} FPS | {render_elapsed * 1000:.2f} ms)")
    print(f"Decode Video   : {decode_elapsed * 1000:.2f} ms | Total Post-Proc: {total_elapsed * 1000:.2f} ms ({end_to_end_fps:.2f} FPS)")
    print(f"Line Threshold : a={COUNTING_LINE.a}, b={COUNTING_LINE.b}, reverse={COUNTING_LINE.reverse}")
    print(f"Objek Lewat    : {total_crossed} total")
    for cls_id in seen_classes:
        cls_name = class_names.get(cls_id, str(cls_id))
        print(f"  - Kelas {cls_name} (id={cls_id}): {counter.counts.get(cls_id, 0)}")


def main() -> None:
    if not os.path.exists(MODEL_PATH):
        raise FileNotFoundError(f"Model tidak ditemukan: {MODEL_PATH}")
    if not os.path.exists(VIDEO_PATH):
        raise FileNotFoundError(f"Video tidak ditemukan: {VIDEO_PATH}")
    if not os.path.exists(SORT_MODEL_PATH):
        raise FileNotFoundError(f"Model DeepSORT Re-ID tidak ditemukan: {SORT_MODEL_PATH}")

    stream = VirtualRtspStream(VIDEO_PATH, target_fps=STREAM_FPS)
    stream.open()

    print(f"Loading model : {MODEL_PATH}")
    print(f"Virtual RTSP  : {VIDEO_PATH} ({stream.width}x{stream.height}, {stream.total_frames} frames @ {STREAM_FPS:.0f} FPS fixed)")
    print(f"Device        : {DEVICE}")
    print(f"imgsz / conf  : {IMGSZ} / {CONF}")
    print(f"Detection Log : {DET_PATH}")
    print(f"DeepSORT Wts  : {SORT_MODEL_PATH}")

    model = YOLO(MODEL_PATH)
    model.to(DEVICE)
    class_names = dict(getattr(model, "names", {}) or {})

    loop_window = deque(maxlen=MOVING_AVG_WINDOW)
    infer_window = deque(maxlen=MOVING_AVG_WINDOW)
    processed = 0
    skipped = 0
    last_id = 0
    avg_fps = 0.0
    ma_fps = 0.0
    infer_fps = 0.0

    # Buka det.txt saat start benchmark, write tiap frame, dan close hanya setelah video selesai
    det_file = open(DET_PATH, "w", encoding="utf-8", buffering=65536)
    det_file.write("# frame_id,class_id,conf,x1n,y1n,x2n,y2n\n")

    try:
        with torch.inference_mode():
            print(f"\nWarmup ({WARMUP} iters)...")
            for _ in range(WARMUP):
                model.predict(stream.first_frame, imgsz=IMGSZ, conf=CONF, device=DEVICE, verbose=False)
            sync_device(DEVICE)

            stream.start()
            t_bench_start = time.perf_counter()
            last_tick = t_bench_start

            print(f"Benchmark running (window={MOVING_AVG_WINDOW}, selesai otomatis saat video habis)...")
            while True:
                frame, fid = stream.get_next_frame(last_id)
                if frame is None:
                    break
                if fid > last_id + 1:
                    for missed_fid in range(last_id + 1, fid):
                        det_file.write(f"# skipped_frame,{missed_fid}\n")
                    skipped += (fid - last_id - 1)
                last_id = fid

                t0 = time.perf_counter()
                results = model.predict(frame, imgsz=IMGSZ, conf=CONF, device=DEVICE, verbose=False)
                sync_device(DEVICE)
                now = time.perf_counter()

                # Write bounding boxes frame ini ke det.txt tanpa menutup file
                boxes = results[0].boxes if results else None
                if boxes is not None and len(boxes) > 0:
                    xyxyn = boxes.xyxyn.cpu().numpy()
                    confs = boxes.conf.cpu().numpy()
                    clss = boxes.cls.cpu().numpy()
                    for b, cf, cl in zip(xyxyn, confs, clss):
                        det_file.write(f"{fid},{int(cl)},{float(cf):.4f},{float(b[0]):.6f},{float(b[1]):.6f},{float(b[2]):.6f},{float(b[3]):.6f}\n")
                else:
                    # Tandai frame yang diproses walau 0 deteksi agar tracker tahu frame ini tetap dievaluasi
                    det_file.write(f"{fid},-1,0,0,0,0,0\n")

                infer_ms = (now - t0) * 1000.0
                loop_ms = (now - last_tick) * 1000.0
                last_tick = now

                processed += 1
                loop_window.append(loop_ms)
                infer_window.append(infer_ms)

                total_elapsed = now - t_bench_start
                avg_fps = processed / total_elapsed if total_elapsed > 0 else 0.0
                avg_loop_ms = sum(loop_window) / len(loop_window)
                avg_infer_ms = sum(infer_window) / len(infer_window)
                ma_fps = 1000.0 / avg_loop_ms if avg_loop_ms > 0 else 0.0
                infer_fps = 1000.0 / avg_infer_ms if avg_infer_ms > 0 else 0.0

                print(
                    f"\r[Processed {processed:4d}/{stream.total_frames} | Skipped {skipped:4d}] "
                    f"FPS Avg: {avg_fps:5.2f} | MovingAvg: {ma_fps:5.2f} FPS | "
                    f"Model Infer: {infer_fps:6.2f} FPS ({avg_infer_ms:5.2f} ms)",
                    end="",
                    flush=True,
                )

            emitted = stream.current_frame_id()
            if emitted > last_id:
                for missed_fid in range(last_id + 1, emitted + 1):
                    det_file.write(f"# skipped_frame,{missed_fid}\n")
                skipped += (emitted - last_id)

        print("\n\n=== BENCHMARK DONE ===")
    except KeyboardInterrupt:
        print("\n\n=== BENCHMARK STOPPED (Ctrl+C) ===")
    finally:
        det_file.close()
        stream.stop()

    print(f"Total Emitted : {stream.current_frame_id()} / {stream.total_frames} frames")
    print(f"Processed     : {processed} frames")
    print(f"Skipped       : {skipped} frames")
    print(f"FPS Avg       : {avg_fps:.2f} FPS (MovingAvg: {ma_fps:.2f} FPS | Model Infer: {infer_fps:.2f} FPS)")

    # Setelah det.txt di-close, baru dibaca bersama frame video untuk post-detection DeepSORT
    run_post_deep_sort_tracker(DET_PATH, VIDEO_PATH, stream.width, stream.height, class_names)


if __name__ == "__main__":
    main()
