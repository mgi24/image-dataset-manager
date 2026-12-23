import argparse
from collections import deque
import os
import subprocess
import threading
import time
import cv2
import numpy as np
import torch
from ultralytics import YOLO

# Hardcoded configuration (disamakan dengan benchmark.py, tanpa tracker/SORT)
# MODEL_PATH = r"f:\CODING\vehicledetect\model\BALL11sSEG.pt"
MODEL_PATH = r"f:\CODING\vehicledetect\model\BALL11sbox.pt"
# MODEL_PATH = r"f:\CODING\vehicledetect\model\BALL11mSEG.pt"
# MODEL_PATH = r"f:\CODING\vehicledetect\model\BALL1mBOX.pt"
# MODEL_PATH = r"f:\CODING\vehicledetect\model\ballx_segment.pt"

RTSP_URL = "rtsp://admin:admin@192.168.1.113:554/live"
RTSP_TRANSPORT = "tcp"  # "tcp" lebih stabil (minim corrupt packet), bisa ganti "udp"
DURATION_SECONDS = 0.0  # 0 = jalan terus sampai Ctrl+C / tekan Q di window OpenCV; >0 = auto-stop setelah N detik
SHOW_PREVIEW = True  # True: tampilkan window OpenCV di loop terpisah (non-blocking terhadap receiving & YOLO)
WINDOW_NAME = "RTSP YOLO Benchmark (Tekan Q / ESC untuk stop)"
DEVICE = "cuda:0" if torch.cuda.is_available() else "cpu"
IMGSZ = 640
CONF = 0.25
WARMUP = 10
MOVING_AVG_WINDOW = 30
CONNECT_TIMEOUT = 15.0


def _read_exact(stream, size: int) -> bytes:
    buf = bytearray()
    while len(buf) < size:
        chunk = stream.read(size - len(buf))
        if not chunk:
            return b""
        buf.extend(chunk)
    return bytes(buf)


class LiveRtspStream:
    """Membaca frame full-res secepat mungkin dari RTSP via FFmpeg pipe tanpa buffering menumpuk.
    Setiap frame yang keluar dari kamera menaikkan frame_id (+1) agar frame skipped terukur akurat,
    dan stop() langsung memutus proses FFmpeg untuk melepas RTSP single-channel seketika.
    """

    def __init__(self, rtsp_url: str, transport: str = "tcp"):
        self.rtsp_url = rtsp_url.strip()
        self.transport = transport
        self._lock = threading.Lock()
        self._cond = threading.Condition(self._lock)
        self._running = False
        self._eof = False
        self._thread = None
        self._proc = None
        self._latest_yuv = None
        self._frame_id = 0
        self._error = ""
        self.width = 0
        self.height = 0
        self.reported_fps = 0.0

    def _spawn_ffmpeg(self) -> subprocess.Popen:
        is_rtsp = self.rtsp_url.lower().startswith(("rtsp://", "rtsps://"))
        cmd = [
            "ffmpeg",
            "-hide_banner",
            "-loglevel", "warning",
        ]
        if is_rtsp:
            cmd += [
                "-rtsp_transport", self.transport,
                "-timeout", "10000000",
                "-fflags", "nobuffer+discardcorrupt",
                "-flags", "low_delay",
                "-analyzeduration", "1000000",
                "-probesize", "1000000",
            ]
        else:
            # Jika path file lokal dipakai untuk testing, baca pada native 1x real-time rate
            cmd += ["-re"]
        cmd += [
            "-i", self.rtsp_url,
            "-an",
            "-fps_mode", "passthrough",
            "-pix_fmt", "yuv420p",
            "-f", "yuv4mpegpipe",
            "pipe:1",
        ]
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        return subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            creationflags=creationflags,
        )

    @staticmethod
    def _kill_proc(proc) -> None:
        if proc is None:
            return
        try:
            if proc.poll() is None:
                proc.kill()
        except Exception:
            pass
        for pipe in (proc.stdout, proc.stderr):
            if pipe is not None:
                try:
                    pipe.close()
                except Exception:
                    pass
        try:
            proc.wait(timeout=2.0)
        except Exception:
            pass

    def _drain_stderr(self, proc: subprocess.Popen) -> None:
        try:
            if not proc.stderr:
                return
            for raw in iter(proc.stderr.readline, b""):
                line = raw.decode("utf-8", errors="ignore").strip()
                if not line:
                    continue
                with self._lock:
                    if not self._running or self._proc is not proc:
                        break
                    if any(k in line for k in ("Error", "failed", "refused", "401", "404", "timed out", "Invalid")):
                        self._error = line
        except Exception:
            pass

    def start(self) -> None:
        with self._lock:
            if self._running:
                return
            self._running = True
            self._eof = False
            self._error = ""
            self._frame_id = 0
            self._latest_yuv = None
            self._thread = threading.Thread(target=self._produce, daemon=True)
            self._thread.start()

    def _parse_y4m_header(self, header_line: bytes) -> tuple[int, int, float]:
        text = header_line.decode("ascii", errors="ignore").strip()
        if not text.startswith("YUV4MPEG2"):
            raise RuntimeError(f"Header YUV4MPEG2 tidak valid dari FFmpeg: {text!r}")
        w = h = 0
        fps = 0.0
        for tok in text.split():
            if tok.startswith("W"):
                w = int(tok[1:])
            elif tok.startswith("H"):
                h = int(tok[1:])
            elif tok.startswith("F") and ":" in tok[1:]:
                num_s, den_s = tok[1:].split(":", 1)
                num, den = float(num_s), float(den_s)
                if den > 0:
                    fps = num / den
        if w <= 0 or h <= 0:
            raise RuntimeError(f"Dimensi stream RTSP tidak valid: {text!r}")
        return w, h, fps

    def _produce(self) -> None:
        proc = None
        try:
            proc = self._spawn_ffmpeg()
            with self._lock:
                if not self._running:
                    self._kill_proc(proc)
                    return
                self._proc = proc

            threading.Thread(target=self._drain_stderr, args=(proc,), daemon=True).start()

            hdr = proc.stdout.readline() if proc.stdout else b""
            if not hdr:
                with self._lock:
                    if not self._error:
                        self._error = "FFmpeg gagal menerima stream (EOF sebelum header)."
                return

            w, h, rep_fps = self._parse_y4m_header(hdr)
            frame_size = w * h * 3 // 2
            with self._lock:
                self.width = w
                self.height = h
                self.reported_fps = rep_fps

            while self._running:
                frame_hdr = proc.stdout.readline()
                if not frame_hdr or not frame_hdr.startswith(b"FRAME"):
                    break
                payload = _read_exact(proc.stdout, frame_size)
                if len(payload) != frame_size:
                    break

                with self._lock:
                    if not self._running:
                        break
                    self._latest_yuv = payload
                    self._frame_id += 1
                    self._cond.notify_all()
        except Exception as e:
            with self._lock:
                if self._running and not self._error:
                    self._error = str(e)
        finally:
            self._kill_proc(proc)
            with self._lock:
                if self._proc is proc:
                    self._proc = None
                self._eof = True
                self._running = False
                self._cond.notify_all()

    def current_frame_id(self) -> int:
        with self._lock:
            return self._frame_id

    def wait_first_frame(self, timeout: float = 15.0):
        return self.get_next_frame(last_seen_id=0, timeout=timeout)

    def get_next_frame(self, last_seen_id: int, timeout: float = 10.0, stop_event: threading.Event | None = None):
        deadline = time.perf_counter() + timeout
        with self._lock:
            while self._frame_id <= last_seen_id:
                if stop_event is not None and stop_event.is_set():
                    return None, self._frame_id
                if self._eof or not self._running:
                    if self._error:
                        raise RuntimeError(f"RTSP error: {self._error}")
                    return None, self._frame_id
                rem = deadline - time.perf_counter()
                if rem <= 0:
                    err = f" ({self._error})" if self._error else ""
                    raise TimeoutError(f"Timeout menunggu frame dari RTSP: {self.rtsp_url}{err}")
                self._cond.wait(timeout=min(0.1, rem))
            yuv_bytes = self._latest_yuv
            fid = self._frame_id
            w, h = self.width, self.height

        yuv = np.frombuffer(yuv_bytes, dtype=np.uint8).reshape((h * 3 // 2, w))
        bgr = cv2.cvtColor(yuv, cv2.COLOR_YUV2BGR_I420)
        return bgr, fid

    def stop(self) -> None:
        with self._lock:
            self._running = False
            proc = self._proc
            self._proc = None
            self._cond.notify_all()
        self._kill_proc(proc)
        if self._thread and self._thread.is_alive() and threading.current_thread() is not self._thread:
            self._thread.join(timeout=2.0)


def sync_device(device: str) -> None:
    if "cuda" in device.lower() and torch.cuda.is_available():
        torch.cuda.synchronize()


class LatestPreviewSlot:
    """Single-slot non-blocking buffer agar loop OpenCV terpisah tidak menghambat loop receiving & YOLO."""

    def __init__(self):
        self._lock = threading.Lock()
        self._seq = 0
        self._payload = None

    def publish(self, frame: np.ndarray, xyxy: np.ndarray | None, confs: np.ndarray | None, clss: np.ndarray | None, stats: dict) -> None:
        with self._lock:
            self._seq += 1
            self._payload = (frame, xyxy, confs, clss, stats)

    def take_if_newer(self, last_seq: int):
        with self._lock:
            if self._seq <= last_seq or self._payload is None:
                return last_seq, None
            return self._seq, self._payload


def _draw_preview(frame: np.ndarray, xyxy: np.ndarray | None, confs: np.ndarray | None, clss: np.ndarray | None, stats: dict, class_names: dict) -> np.ndarray:
    vis = frame.copy()
    h, w = vis.shape[:2]

    if xyxy is not None and len(xyxy) > 0:
        for box, cf, cl in zip(xyxy, confs, clss):
            x1 = max(0, min(w - 1, int(round(float(box[0])))))
            y1 = max(0, min(h - 1, int(round(float(box[1])))))
            x2 = max(0, min(w - 1, int(round(float(box[2])))))
            y2 = max(0, min(h - 1, int(round(float(box[3])))))
            cls_id = int(cl)
            cls_name = class_names.get(cls_id, str(cls_id))
            lbl = f"{cls_name} {float(cf):.2f}"
            cv2.rectangle(vis, (x1, y1), (x2, y2), (0, 255, 120), 2, cv2.LINE_AA)
            (tw, th), baseline = cv2.getTextSize(lbl, cv2.FONT_HERSHEY_SIMPLEX, 0.55, 2)
            ly1 = max(0, y1 - th - baseline - 6)
            cv2.rectangle(vis, (x1, ly1), (min(w, x1 + tw + 10), ly1 + th + baseline + 6), (0, 255, 120), -1)
            cv2.putText(vis, lbl, (x1 + 5, ly1 + th + 3), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (15, 15, 15), 2, cv2.LINE_AA)

    hud_lines = [
        f"Processed: {stats['processed']} | Skipped: {stats['skipped']} ({stats['skip_pct']:.1f}%) | Cam ~{stats['stream_fps']:.1f} FPS",
        f"FPS Avg: {stats['avg_fps']:.2f} | MovingAvg: {stats['ma_fps']:.2f} | Infer: {stats['infer_fps']:.1f} FPS ({stats['avg_infer_ms']:.1f} ms)",
        f"Frame Detections: {0 if xyxy is None else len(xyxy)} | Total BBox: {stats['total_dets']}",
    ]
    hud_w = 720
    hud_h = 20 + len(hud_lines) * 28
    overlay = vis.copy()
    cv2.rectangle(overlay, (14, 14), (14 + hud_w, 14 + hud_h), (15, 15, 20), -1)
    cv2.addWeighted(overlay, 0.72, vis, 0.28, 0, vis)
    cv2.rectangle(vis, (14, 14), (14 + hud_w, 14 + hud_h), (0, 225, 255), 2)
    for i, text in enumerate(hud_lines):
        cv2.putText(vis, text, (26, 40 + i * 28), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (240, 250, 255), 2, cv2.LINE_AA)

    return vis


def _display_loop(preview_slot: LatestPreviewSlot, class_names: dict, stop_event: threading.Event, done_event: threading.Event) -> None:
    """Loop GUI OpenCV terpisah di luar loop RTSP receiver & YOLO agar sama sekali tidak memblokir deteksi."""
    cv2.namedWindow(WINDOW_NAME, cv2.WINDOW_NORMAL)
    cv2.resizeWindow(WINDOW_NAME, 1280, 720)
    last_seq = 0
    try:
        while not stop_event.is_set() and not done_event.is_set():
            seq, payload = preview_slot.take_if_newer(last_seq)
            if payload is not None:
                last_seq = seq
                frame, xyxy, confs, clss, stats = payload
                vis = _draw_preview(frame, xyxy, confs, clss, stats, class_names)
                cv2.imshow(WINDOW_NAME, vis)
                wait_ms = 1
            else:
                wait_ms = 10

            key = cv2.waitKey(wait_ms) & 0xFF
            if key in (ord("q"), ord("Q"), 27):  # Q atau ESC
                stop_event.set()
                break
            if cv2.getWindowProperty(WINDOW_NAME, cv2.WND_PROP_VISIBLE) < 1:
                stop_event.set()
                break
    finally:
        cv2.destroyAllWindows()


def main() -> None:
    parser = argparse.ArgumentParser(description="Benchmark YOLO pada live RTSP stream (ukur FPS & skipped frame).")
    parser.add_argument("--url", default=RTSP_URL, help="RTSP URL sumber kamera")
    parser.add_argument("--seconds", type=float, default=DURATION_SECONDS, help="Durasi benchmark dalam detik (0 = sampai Ctrl+C / Q)")
    parser.add_argument("--transport", default=RTSP_TRANSPORT, choices=["tcp", "udp"], help="Protokol RTSP FFmpeg")
    parser.add_argument("--no-display", action="store_true", help="Nonaktifkan window preview OpenCV")
    args = parser.parse_args()

    if not os.path.exists(MODEL_PATH):
        raise FileNotFoundError(f"Model tidak ditemukan: {MODEL_PATH}")

    show_preview = SHOW_PREVIEW and not args.no_display

    print(f"Loading model : {MODEL_PATH}")
    print(f"RTSP URL      : {args.url} (transport={args.transport})")
    print(f"Device        : {DEVICE}")
    print(f"imgsz / conf  : {IMGSZ} / {CONF}")
    print(f"OpenCV Preview: {'ON (non-blocking loop terpisah)' if show_preview else 'OFF'}")
    print(f"Duration      : {'Unlimited (Ctrl+C / Q to stop)' if args.seconds <= 0 else f'{args.seconds:.1f} s'}")

    model = YOLO(MODEL_PATH)
    model.to(DEVICE)
    class_names = dict(getattr(model, "names", {}) or {})

    stream = LiveRtspStream(args.url, transport=args.transport)
    preview_slot = LatestPreviewSlot()
    stop_event = threading.Event()
    done_event = threading.Event()

    metrics = {
        "processed": 0,
        "skipped": 0,
        "total_dets": 0,
        "start_fid": 0,
        "last_id": 0,
        "avg_fps": 0.0,
        "ma_fps": 0.0,
        "infer_fps": 0.0,
        "stream_fps": 0.0,
        "stop_reason": "Stream Ended",
        "error": None,
    }

    def _inference_worker() -> None:
        loop_window = deque(maxlen=MOVING_AVG_WINDOW)
        infer_window = deque(maxlen=MOVING_AVG_WINDOW)
        processed = 0
        skipped = 0
        total_dets = 0
        start_fid = 0
        last_id = 0
        avg_fps = 0.0
        ma_fps = 0.0
        infer_fps = 0.0
        stream_fps = 0.0

        try:
            print("\nMenghubungkan ke RTSP stream...")
            stream.start()
            first_frame, _ = stream.wait_first_frame(timeout=CONNECT_TIMEOUT)
            if first_frame is None:
                raise RuntimeError("RTSP stream ditutup sebelum mengirim frame pertama.")

            fps_info = f" | Reported {stream.reported_fps:.1f} FPS" if stream.reported_fps > 0 else ""
            print(f"Stream Live   : {stream.width}x{stream.height}{fps_info}")

            with torch.inference_mode():
                print(f"Warmup ({WARMUP} iters)...")
                for _ in range(WARMUP):
                    if stop_event.is_set():
                        break
                    model.predict(first_frame, imgsz=IMGSZ, conf=CONF, device=DEVICE, verbose=False)
                sync_device(DEVICE)

                if stop_event.is_set():
                    metrics["stop_reason"] = "Dihentikan pengguna"
                    return

                # Reset baseline setelah warmup agar waktu compile GPU tidak dihitung sebagai skipped frame
                start_fid = stream.current_frame_id()
                last_id = start_fid
                t_bench_start = time.perf_counter()
                last_tick = t_bench_start

                print(f"Benchmark running (window={MOVING_AVG_WINDOW}, tekan Ctrl+C atau Q untuk stop)...")
                while not stop_event.is_set():
                    if args.seconds > 0 and (time.perf_counter() - t_bench_start) >= args.seconds:
                        metrics["stop_reason"] = f"Selesai ({args.seconds:.1f} s)"
                        break

                    frame, fid = stream.get_next_frame(last_id, timeout=10.0, stop_event=stop_event)
                    if frame is None:
                        metrics["stop_reason"] = "Dihentikan pengguna" if stop_event.is_set() else "RTSP EOF / Terputus"
                        break

                    if fid > last_id + 1:
                        skipped += (fid - last_id - 1)
                    last_id = fid

                    t0 = time.perf_counter()
                    results = model.predict(frame, imgsz=IMGSZ, conf=CONF, device=DEVICE, verbose=False)
                    sync_device(DEVICE)
                    now = time.perf_counter()

                    boxes = results[0].boxes if results else None
                    xyxy = confs = clss = None
                    if boxes is not None and len(boxes) > 0:
                        total_dets += len(boxes)
                        if show_preview:
                            xyxy = boxes.xyxy.cpu().numpy()
                            confs = boxes.conf.cpu().numpy()
                            clss = boxes.cls.cpu().numpy()

                    infer_ms = (now - t0) * 1000.0
                    loop_ms = (now - last_tick) * 1000.0
                    last_tick = now

                    processed += 1
                    loop_window.append(loop_ms)
                    infer_window.append(infer_ms)

                    total_elapsed = now - t_bench_start
                    emitted_since_start = last_id - start_fid
                    avg_fps = processed / total_elapsed if total_elapsed > 0 else 0.0
                    stream_fps = emitted_since_start / total_elapsed if total_elapsed > 0 else 0.0
                    avg_loop_ms = sum(loop_window) / len(loop_window)
                    avg_infer_ms = sum(infer_window) / len(infer_window)
                    ma_fps = 1000.0 / avg_loop_ms if avg_loop_ms > 0 else 0.0
                    infer_fps = 1000.0 / avg_infer_ms if avg_infer_ms > 0 else 0.0
                    skip_pct = (skipped / emitted_since_start * 100.0) if emitted_since_start > 0 else 0.0

                    if show_preview:
                        # Non-blocking: cukup swap pointer ke slot terbaru tanpa menunggu window OpenCV
                        preview_slot.publish(
                            frame,
                            xyxy,
                            confs,
                            clss,
                            {
                                "processed": processed,
                                "skipped": skipped,
                                "skip_pct": skip_pct,
                                "stream_fps": stream_fps,
                                "avg_fps": avg_fps,
                                "ma_fps": ma_fps,
                                "infer_fps": infer_fps,
                                "avg_infer_ms": avg_infer_ms,
                                "total_dets": total_dets,
                            },
                        )

                    print(
                        f"\r[Processed {processed:5d} | Skipped {skipped:4d} | Cam ~{stream_fps:5.1f} FPS] "
                        f"FPS Avg: {avg_fps:5.2f} | MovingAvg: {ma_fps:5.2f} FPS | "
                        f"Model Infer: {infer_fps:6.2f} FPS ({avg_infer_ms:5.2f} ms)",
                        end="",
                        flush=True,
                    )

                emitted_end = stream.current_frame_id()
                if emitted_end > last_id:
                    skipped += (emitted_end - last_id)
                    last_id = emitted_end
        except Exception as exc:
            metrics["error"] = exc
        finally:
            metrics.update({
                "processed": processed,
                "skipped": skipped,
                "total_dets": total_dets,
                "start_fid": start_fid,
                "last_id": last_id,
                "avg_fps": avg_fps,
                "ma_fps": ma_fps,
                "infer_fps": infer_fps,
                "stream_fps": stream_fps,
            })
            done_event.set()
            stream.stop()

    worker = threading.Thread(target=_inference_worker, daemon=True)
    interrupted = False
    try:
        worker.start()
        if show_preview:
            _display_loop(preview_slot, class_names, stop_event, done_event)
        while worker.is_alive():
            worker.join(timeout=0.1)
    except KeyboardInterrupt:
        interrupted = True
        metrics["stop_reason"] = "Ctrl+C"
        stop_event.set()
        stream.stop()
        worker.join(timeout=3.0)
    finally:
        stop_event.set()
        stream.stop()

    if metrics["error"] is not None and not interrupted:
        raise metrics["error"]

    heading = "RTSP BENCHMARK STOPPED (Ctrl+C)" if interrupted else f"RTSP BENCHMARK DONE ({metrics['stop_reason']})"
    print(f"\n\n=== {heading} ===")

    emitted_total = max(0, metrics["last_id"] - metrics["start_fid"])
    skip_pct = (metrics["skipped"] / emitted_total * 100.0) if emitted_total > 0 else 0.0
    print(f"Total Emitted : {emitted_total} frames (Stream ~{metrics['stream_fps']:.2f} FPS)")
    print(f"Processed     : {metrics['processed']} frames ({metrics['total_dets']} deteksi bbox)")
    print(f"Skipped       : {metrics['skipped']} frames ({skip_pct:.2f}%)")
    print(f"FPS Avg       : {metrics['avg_fps']:.2f} FPS (MovingAvg: {metrics['ma_fps']:.2f} FPS | Model Infer: {metrics['infer_fps']:.2f} FPS)")


if __name__ == "__main__":
    main()
