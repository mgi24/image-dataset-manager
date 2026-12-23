from fractions import Fraction
import subprocess
from uuid import uuid4


class VideoExport:
    def __init__(self, directory, fps):
        self.fps = fps
        self.path = directory / f"annotated-{uuid4().hex}.mp4"
        self.partial_path = self.path.with_name(f".{self.path.stem}.partial.mp4")
        self.process = None
        self.shape = None
        self.frame_count = 0

    def write(self, frame):
        if self.process is None:
            height, width = frame.shape[:2]
            self.shape = frame.shape
            self.path.parent.mkdir(parents=True, exist_ok=True)
            cmd = [
                "ffmpeg", "-hide_banner", "-loglevel", "error", "-n",
                "-f", "rawvideo", "-pixel_format", "bgr24", "-video_size", f"{width}x{height}",
                "-framerate", str(Fraction(self.fps).limit_denominator(100000)), "-i", "pipe:0",
                "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2", "-an",
                "-c:v", "libx264", "-preset", "fast", "-crf", "18", "-threads:v", "4",
                "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(self.partial_path),
            ]
            self.process = subprocess.Popen(
                cmd, stdin=subprocess.PIPE, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)
            )
        if frame.shape != self.shape:
            raise ValueError("Resolusi frame berubah saat ekspor video.")
        self.process.stdin.write(frame.tobytes())
        self.frame_count += 1

    def finish(self):
        if self.process is None:
            return None
        self.process.stdin.close()
        if self.process.wait(timeout=30) != 0:
            raise RuntimeError("FFmpeg gagal menyelesaikan video.")
        self.process = None
        self.partial_path.replace(self.path)
        return {"file": self.path.name, "fps": self.fps, "frames": self.frame_count}

    def discard(self):
        if self.process is not None:
            proc = self.process
            if proc.poll() is None:
                proc.kill()
            try:
                proc.stdin.close()
            except OSError:
                pass
            proc.wait()
            self.process = None
        self.partial_path.unlink(missing_ok=True)
