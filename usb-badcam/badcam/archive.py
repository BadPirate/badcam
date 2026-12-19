"""Keep the rolling dashcam (RecentClips) on the device instead of losing it.

In the detached cycle the settled `TeslaCam/RecentClips/*.mp4` are renamed into
`BadcamArchive/<YYYY-MM-DD_HH>/` on the same filesystem (instant, no copy). The car
ignores folders outside `TeslaCam`. An index (minute range, cameras, bytes and one
small JPEG per hour) lives in state.db and is reported to the website, which can ask
for a full hour to be uploaded. Nothing here transcodes: one ffmpeg frame grab per hour.
"""

from __future__ import annotations

import base64
import os
import re
import shutil
import subprocess
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from . import log
from .scanner import JUNK_BYTES, ScanEvent, ScanFile
from .state import ArchiveHour, State

ARCHIVE_DIR = "BadcamArchive"
HOUR_RE = re.compile(r"^\d{4}-\d{2}-\d{2}_\d{2}$")
CLIP_RE = re.compile(r"^(\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2})-([a-z0-9_]+)\.mp4$")
THUMB_WIDTH = 480
THUMB_TIMEOUT_S = 30
THUMB_SEEK_S = 2
THUMB_MAX_BYTES = 200_000


@dataclass
class ArchivedClip:
    name: str
    path: Path
    size: int
    mtime: int
    minute: str  # YYYY-MM-DD_HH-MM-SS
    camera: str


def archive_root(mount: Path) -> Path:
    return Path(mount) / ARCHIVE_DIR


# -- moving ------------------------------------------------------------------------


def move_recent(mount: Path, min_age_s: float = 0, now: float | None = None) -> list[str]:
    """Rename settled RecentClips clips into BadcamArchive/<hour>/. Returns the hours that got files.

    Junk (under 100 kB) and files the car may still be writing (modified less than `min_age_s` ago; a
    clock that is ahead counts as settled) stay where they are for the car to rotate. A name that already
    exists in the archive is left alone.
    """
    src = Path(mount) / "TeslaCam" / "RecentClips"
    if not src.is_dir():
        return []
    now = time.time() if now is None else now
    touched: list[str] = []
    for name in sorted(os.listdir(src)):
        m = CLIP_RE.match(name)
        f = src / name
        if not m or not f.is_file():
            continue
        try:
            st = f.stat()
        except OSError:
            continue
        if st.st_size < JUNK_BYTES:
            continue
        if min_age_s > 0 and 0 <= now - st.st_mtime < min_age_s:
            continue
        hour = name[:13]
        dest_dir = archive_root(mount) / hour
        dest = dest_dir / name
        if dest.exists():
            continue
        try:
            dest_dir.mkdir(parents=True, exist_ok=True)
            os.rename(f, dest)
        except OSError as exc:
            log.get().warning("archive: cannot move %s: %s", name, exc)
            continue
        if hour not in touched:
            touched.append(hour)
    return touched


def count_recent(mount: Path) -> int:
    """RecentClips clips that `move_recent` would archive (named like a clip, not junk)."""
    src = Path(mount) / "TeslaCam" / "RecentClips"
    n = 0
    try:
        for name in os.listdir(src):
            if CLIP_RE.match(name) and (src / name).is_file() and (src / name).stat().st_size >= JUNK_BYTES:
                n += 1
    except OSError:
        pass
    return n


# -- index -------------------------------------------------------------------------


def scan_archive(mount: Path) -> dict[str, list[ArchivedClip]]:
    """Hours (oldest first) on the image with their clips."""
    root = archive_root(mount)
    out: dict[str, list[ArchivedClip]] = {}
    if not root.is_dir():
        return out
    for hour in sorted(os.listdir(root)):
        d = root / hour
        if not HOUR_RE.match(hour) or not d.is_dir():
            continue
        clips: list[ArchivedClip] = []
        for name in sorted(os.listdir(d)):
            m = CLIP_RE.match(name)
            if not m or name[:13] != hour:
                continue
            try:
                st = (d / name).stat()
            except OSError:
                continue
            if (d / name).is_file():
                clips.append(ArchivedClip(name, d / name, st.st_size, int(st.st_mtime), m.group(1), m.group(2)))
        if clips:
            out[hour] = clips
    return out


def describe(hour: str, clips: list[ArchivedClip]) -> ArchiveHour:
    minutes = sorted(c.minute for c in clips)
    return ArchiveHour(
        hour=hour, first_minute=minutes[0], last_minute=minutes[-1],
        cameras=",".join(sorted({c.camera for c in clips})), clips=len(clips), bytes=sum(c.size for c in clips),
    )


def reconcile(db: State, mount: Path) -> dict[str, list[ArchivedClip]]:
    """Make the index match the image: new hours are added, changed ones updated, vanished ones dropped."""
    found = scan_archive(mount)
    for hour, clips in found.items():
        db.archive_put(describe(hour, clips))
    for row in db.archive_all():
        if row.hour not in found:
            db.archive_remove(row.hour)
    return found


# -- thumbnail ---------------------------------------------------------------------


def grab_thumbnail(
    clip: Path, ffmpeg: str | None = None, timeout_s: float = THUMB_TIMEOUT_S, lowprio: bool = False,
) -> bytes | None:
    """One JPEG (about 480 px wide) from `clip` with a fast seek, or None when ffmpeg is missing or fails."""
    ffmpeg = ffmpeg or shutil.which("ffmpeg")
    if not ffmpeg:
        return None
    fd, tmp = tempfile.mkstemp(prefix="badcam-thumb-", suffix=".jpg")
    os.close(fd)
    out = Path(tmp)
    cmd = [
        ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
        "-ss", str(THUMB_SEEK_S), "-i", str(clip),
        "-frames:v", "1", "-vf", f"scale={THUMB_WIDTH}:-2", "-q:v", "6", str(out),
    ]
    if lowprio:  # the car's writes must always win on a single-core Pi
        prefix: list[str] = []
        if shutil.which("nice"):
            prefix += ["nice", "-n", "19"]
        if shutil.which("ionice"):
            prefix += ["ionice", "-c3"]
        cmd = prefix + cmd
    try:
        res = subprocess.run(cmd, capture_output=True, timeout=timeout_s)
        data = out.read_bytes() if res.returncode == 0 else b""
    except (OSError, subprocess.SubprocessError) as exc:
        log.get().warning("archive: thumbnail failed for %s: %s", clip.name, exc)
        data = b""
    finally:
        try:
            out.unlink()
        except OSError:
            pass
    return data if 0 < len(data) <= THUMB_MAX_BYTES else None


def make_thumbnails(
    db: State, found: dict[str, list[ArchivedClip]], stop: Callable[[], str | None] = lambda: None,
    limit: int | None = None, lowprio: bool = False,
) -> int:
    """One frame per hour that has none yet (front camera, a clip from the middle of the hour); at most `limit`."""
    if not shutil.which("ffmpeg"):
        return 0
    n = 0
    for row in db.archive_all():
        if limit is not None and n >= limit:
            break
        if row.thumb is not None or row.thumb_tried or row.hour not in found or stop():
            continue
        front = [c for c in found[row.hour] if c.camera == "front"]
        if not front:
            db.archive_set_thumb(row.hour, None)
            continue
        db.archive_set_thumb(row.hour, grab_thumbnail(front[len(front) // 2].path, lowprio=lowprio))
        n += 1
    return n


# -- retention ---------------------------------------------------------------------


def delete_hour(mount: Path, db: State, hour: str) -> int:
    """Delete an archived hour (files, folder, index row and the upload records). Returns files removed."""
    d = archive_root(mount) / hour
    n = 0
    if d.is_dir():
        for name in os.listdir(d):
            try:
                os.unlink(d / name)
                n += 1
            except OSError:
                pass
            db.forget(f"RecentClips/{name}")
        try:
            os.rmdir(d)
        except OSError:
            pass
    db.archive_remove(hour)
    return n


def delete_uploaded(mount: Path, db: State) -> int:
    return sum(delete_hour(mount, db, r.hour) for r in db.archive_all() if r.uploaded)


def enforce_cap(mount: Path, db: State, max_bytes: int) -> list[str]:
    """Delete the oldest hours until the archive is within `max_bytes`."""
    rows = db.archive_all()
    total = sum(r.bytes for r in rows)
    gone: list[str] = []
    for r in rows:  # oldest first
        if total <= max_bytes:
            break
        log.get().info("archive over %.1f GB: deleting oldest hour %s", max_bytes / 1024**3, r.hour)
        delete_hour(mount, db, r.hour)
        total -= r.bytes
        gone.append(r.hour)
    return gone


def purge_for_space(mount: Path, db: State, free_bytes: Callable[[], int], floor: int) -> list[str]:
    """Delete the oldest hours until free space reaches `floor`."""
    gone: list[str] = []
    for r in db.archive_all():
        if free_bytes() >= floor:
            break
        log.get().warning("free space low: deleting archived hour %s (never uploaded unless requested)", r.hour)
        delete_hour(mount, db, r.hour)
        gone.append(r.hour)
    return gone


# -- upload of requested hours ---------------------------------------------------------


def requested_events(mount: Path, db: State, keys: list[str]) -> list[ScanEvent]:
    """ScanEvents (contract path RecentClips/<name>) for the requested hours that are on the image."""
    found = scan_archive(mount)
    events: list[ScanEvent] = []
    for key in sorted(keys, reverse=True):
        clips = found.get(key)
        if not clips:
            continue
        ev = ScanEvent("RecentClips", key, [], None, archive=True)
        for c in clips:
            ev.files.append(ScanFile(f"RecentClips/{c.name}", c.path, c.size, c.mtime, archive=True))
        events.append(ev)
    return events


def report_body(db: State, limit: int = 4) -> tuple[dict, list[str]]:
    """The JSON for POST /api/v1/archive: unsynced hours (with thumbnail) and every hour present."""
    rows = db.archive_all()
    hours = []
    for r in [r for r in rows if not r.synced and not r.uploaded][:limit]:
        h: dict = {
            "key": r.hour, "first_minute": r.first_minute, "last_minute": r.last_minute,
            "cameras": r.cameras.split(","), "clips": r.clips, "bytes": r.bytes,
        }
        if r.thumb:
            h["thumbnail"] = base64.b64encode(r.thumb).decode()
        hours.append(h)
    return {"present": [r.hour for r in rows], "hours": hours}, [h["key"] for h in hours]
