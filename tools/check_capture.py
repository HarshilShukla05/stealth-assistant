"""Check a receiving-side recording for the Cuepoint privacy test marker."""

import argparse
import shutil
import subprocess
import sys

WIDTH = 384
HEIGHT = 216


def color(red, green, blue):
    if red >= 140 and blue >= 105 and red - green >= 65 and blue - green >= 45:
        return "M"
    if green >= 130 and green - red >= 65 and blue - red >= 42 and green - blue >= 23:
        return "G"
    return ""


def has_marker(frame):
    rows = 0
    for y in range(0, HEIGHT, 2):
        runs = []
        previous = ""
        start = 0
        row = frame[y * WIDTH * 3:(y + 1) * WIDTH * 3]
        for x in range(WIDTH + 1):
            shade = color(*row[x * 3:x * 3 + 3]) if x < WIDTH else ""
            if shade != previous:
                if previous and x - start >= 3:
                    runs.append((previous, start, x))
                previous, start = shade, x
        for left in range(len(runs) - 3):
            stripes = runs[left:left + 4]
            widths = [end - start for _, start, end in stripes]
            gaps = [stripes[i + 1][1] - stripes[i][2] for i in range(3)]
            if "".join(shade for shade, _, _ in stripes) == "MGMG" and max(widths) <= 2 * min(widths) and max(gaps) <= 5:
                rows += 1
                break
        if rows >= 3:
            return True
    return False


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("recording", help="Recording of the receiving participant’s video.")
    parser.add_argument("--expect-visible", action="store_true", help="Check an unprotected baseline recording.")
    args = parser.parse_args()
    if not shutil.which("ffmpeg"):
        parser.error("Install FFmpeg and add it to your PATH.")
    command = [
        "ffmpeg", "-v", "error", "-i", args.recording, "-map", "0:v:0",
        "-vf", f"scale={WIDTH}:{HEIGHT}:force_original_aspect_ratio=decrease,pad={WIDTH}:{HEIGHT}:(ow-iw)/2:(oh-ih)/2",
        "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
    ]
    with subprocess.Popen(command, stdout=subprocess.PIPE) as video:
        count = 0
        marker_count = 0
        first = None
        frame_size = WIDTH * HEIGHT * 3
        while frame := video.stdout.read(frame_size):
            if len(frame) != frame_size:
                break
            count += 1
            if has_marker(frame):
                marker_count += 1
                if first is None:
                    first = count
        if video.wait() != 0 or not count:
            print("No valid video frames could be decoded.", file=sys.stderr)
            return 2
    print(f"Checked {count:,} decoded frames. Marker matches: {marker_count:,}.")
    if first is not None:
        print(f"First matching frame: {first:,}.")
    return 0 if (first is not None) == args.expect_visible else 1


if __name__ == "__main__":
    sys.exit(main())
