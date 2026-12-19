"""Local SQLite state: which files were uploaded, plus small key/value meta."""

from __future__ import annotations

import sqlite3
import time
from dataclasses import dataclass
from pathlib import Path


@dataclass
class ArchiveHour:
    hour: str  # YYYY-MM-DD_HH
    first_minute: str  # YYYY-MM-DD_HH-MM-SS
    last_minute: str
    cameras: str  # comma separated
    clips: int
    bytes: int
    thumb: bytes | None = None
    thumb_tried: bool = False
    synced: bool = False  # the server knows this hour (index + thumbnail)
    uploaded: bool = False  # the server confirmed the full upload; delete in the next rw mount


_ARCHIVE_COLS = "hour,first_minute,last_minute,cameras,clips,bytes,thumb,thumb_tried,synced,uploaded"


@dataclass
class Uploaded:
    path: str
    size: int
    mtime: int
    sha256: str
    valid: bool


class State:
    def __init__(self, path: str | Path) -> None:
        if str(path) != ":memory:":
            Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(str(path), timeout=5.0)
        # Power can vanish at any moment (car USB): WAL + NORMAL never corrupts, at worst the last commit is lost.
        self.db.execute("PRAGMA busy_timeout=5000")
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA synchronous=NORMAL")
        self.db.executescript(
            """
            CREATE TABLE IF NOT EXISTS uploaded(
              path TEXT PRIMARY KEY, size INTEGER NOT NULL, mtime INTEGER NOT NULL,
              sha256 TEXT NOT NULL, valid INTEGER NOT NULL, uploaded_at INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT);
            CREATE TABLE IF NOT EXISTS archive(
              hour TEXT PRIMARY KEY, first_minute TEXT NOT NULL, last_minute TEXT NOT NULL,
              cameras TEXT NOT NULL, clips INTEGER NOT NULL, bytes INTEGER NOT NULL,
              thumb BLOB, thumb_tried INTEGER NOT NULL DEFAULT 0,
              synced INTEGER NOT NULL DEFAULT 0, uploaded INTEGER NOT NULL DEFAULT 0);
            """
        )
        self.db.commit()

    def get(self, path: str) -> Uploaded | None:
        row = self.db.execute(
            "SELECT path,size,mtime,sha256,valid FROM uploaded WHERE path=?", (path,)
        ).fetchone()
        if not row:
            return None
        return Uploaded(row[0], row[1], row[2], row[3], bool(row[4]))

    def record(self, path: str, size: int, mtime: int, sha256: str, valid: bool) -> None:
        self.db.execute(
            "INSERT OR REPLACE INTO uploaded VALUES(?,?,?,?,?,?)",
            (path, size, mtime, sha256, int(valid), int(time.time())),
        )
        self.db.commit()

    def forget(self, path: str) -> None:
        self.db.execute("DELETE FROM uploaded WHERE path=?", (path,))
        self.db.commit()

    def count(self) -> int:
        return self.db.execute("SELECT COUNT(*) FROM uploaded").fetchone()[0]

    def set_meta(self, key: str, value: str) -> None:
        self.db.execute("INSERT OR REPLACE INTO meta VALUES(?,?)", (key, value))
        self.db.commit()

    def get_meta(self, key: str, default: str | None = None) -> str | None:
        row = self.db.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
        return row[0] if row else default

    # -- archive index (RecentClips kept on the device) ---------------------------
    @staticmethod
    def _hour(row: tuple) -> ArchiveHour:
        return ArchiveHour(
            row[0], row[1], row[2], row[3], row[4], row[5],
            bytes(row[6]) if row[6] is not None else None, bool(row[7]), bool(row[8]), bool(row[9]),
        )

    def archive_all(self) -> list[ArchiveHour]:
        rows = self.db.execute(f"SELECT {_ARCHIVE_COLS} FROM archive ORDER BY hour").fetchall()
        return [self._hour(r) for r in rows]

    def archive_get(self, hour: str) -> ArchiveHour | None:
        row = self.db.execute(f"SELECT {_ARCHIVE_COLS} FROM archive WHERE hour=?", (hour,)).fetchone()
        return self._hour(row) if row else None

    def archive_put(self, a: ArchiveHour) -> None:
        """Insert or update the metadata of an hour; a changed hour is reported again."""
        old = self.archive_get(a.hour)
        changed = old is None or (old.first_minute, old.last_minute, old.cameras, old.clips, old.bytes) != (
            a.first_minute, a.last_minute, a.cameras, a.clips, a.bytes)
        keep_thumb = old.thumb if old else None
        self.db.execute(
            f"INSERT OR REPLACE INTO archive({_ARCHIVE_COLS}) VALUES(?,?,?,?,?,?,?,?,?,?)",
            (a.hour, a.first_minute, a.last_minute, a.cameras, a.clips, a.bytes,
             a.thumb if a.thumb is not None else keep_thumb,
             int(a.thumb_tried or (old.thumb_tried if old else False)),
             0 if changed else int(old.synced), int(old.uploaded) if old and not changed else 0),
        )
        self.db.commit()

    def archive_set_thumb(self, hour: str, thumb: bytes | None) -> None:
        self.db.execute(
            "UPDATE archive SET thumb=?, thumb_tried=1, synced=0 WHERE hour=?", (thumb, hour))
        self.db.commit()

    def archive_mark(self, hours: list[str], column: str) -> None:
        assert column in ("synced", "uploaded")
        self.db.executemany(f"UPDATE archive SET {column}=1 WHERE hour=?", [(h,) for h in hours])
        self.db.commit()

    def archive_remove(self, hour: str) -> None:
        self.db.execute("DELETE FROM archive WHERE hour=?", (hour,))
        self.db.commit()

    def close(self) -> None:
        self.db.close()
