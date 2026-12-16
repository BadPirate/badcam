"""RecentClips archive: move, index, thumbnails, retention, upload on request."""

import os
import subprocess

import pytest

from badcam import archive
from badcam.config import parse

HOUR_A, HOUR_B = "2026-11-20_18", "2026-11-20_19"


def recent(env, hour=HOUR_A, minutes=(0, 1), cams=("front", "back"), size=150_000):
    d = env.root / "TeslaCam/RecentClips"
    d.mkdir(parents=True, exist_ok=True)
    made = []
    for m in minutes:
        for cam in cams:
            f = d / f"{hour}-{m:02d}-00-{cam}.mp4"
            f.write_bytes(os.urandom(8) * (size // 8))
            made.append(f)
    return made


def archived(env, hour):
    d = env.root / "BadcamArchive" / hour
    return sorted(p.name for p in d.iterdir()) if d.is_dir() else []


@pytest.fixture
def fake_ffmpeg(monkeypatch):
    """ffmpeg present; every frame grab writes a tiny JPEG-looking file."""
    calls = []
    monkeypatch.setattr(archive.shutil, "which", lambda name: "/usr/bin/ffmpeg")

    def run(cmd, **kw):
        calls.append((cmd, kw))
        open(cmd[-1], "wb").write(b"\xff\xd8\xff\xe0fakejpeg")
        return subprocess.CompletedProcess(cmd, 0, b"", b"")

    monkeypatch.setattr(archive.subprocess, "run", run)
    return calls


@pytest.fixture
def no_ffmpeg(monkeypatch):
    monkeypatch.setattr(archive.shutil, "which", lambda name: None)


def test_move_recent_groups_by_hour_and_keeps_junk_and_fresh_files(env):
    recent(env, HOUR_A)
    recent(env, HOUR_B, minutes=(5,), cams=("front",))
    junk = env.root / "TeslaCam/RecentClips" / f"{HOUR_B}-06-00-front.mp4"
    junk.write_bytes(b"x" * 500)
    moved = archive.move_recent(env.root)
    assert moved == [HOUR_A, HOUR_B]
    assert archived(env, HOUR_A) == [f"{HOUR_A}-00-00-back.mp4", f"{HOUR_A}-00-00-front.mp4",
                                     f"{HOUR_A}-01-00-back.mp4", f"{HOUR_A}-01-00-front.mp4"]
    assert archived(env, HOUR_B) == [f"{HOUR_B}-05-00-front.mp4"]
    assert junk.exists()  # junk stays for the car to rotate
    assert [p.name for p in (env.root / "TeslaCam/RecentClips").iterdir()] == [junk.name]


def test_move_recent_fresh_file_waits(env):
    (f,) = recent(env, minutes=(0,), cams=("front",))
    os.utime(f, (1990, 1990))
    assert archive.move_recent(env.root, min_age_s=120, now=2000) == []
    assert f.exists()
    assert archive.move_recent(env.root, min_age_s=120, now=2200) == [HOUR_A]
    # a clock that is ahead of ours counts as settled
    (g,) = recent(env, hour=HOUR_B, minutes=(0,), cams=("front",))
    os.utime(g, (5000, 5000))
    assert archive.move_recent(env.root, min_age_s=120, now=2200) == [HOUR_B]


def test_detached_cycle_archives_indexes_and_reports(env, fake_ffmpeg):
    recent(env, HOUR_A)
    recent(env, HOUR_B, minutes=(3,), cams=("front",))
    env.daemon.startup()
    env.daemon.detached_cycle()
    assert not any("RecentClips" in str(p) for p in env.files_left())
    assert archived(env, HOUR_A) and archived(env, HOUR_B)
    assert env.mock.index == {}  # nothing uploaded without a request
    rows = {r.hour: r for r in env.state.archive_all()}
    assert set(rows) == {HOUR_A, HOUR_B}
    assert rows[HOUR_A].clips == 4 and rows[HOUR_A].cameras == "back,front"
    assert rows[HOUR_A].first_minute == f"{HOUR_A}-00-00" and rows[HOUR_A].last_minute == f"{HOUR_A}-01-00"
    assert rows[HOUR_A].thumb and rows[HOUR_A].synced
    # the server got the index with thumbnails and the hours present
    assert set(env.mock.archive_hours) == {HOUR_A, HOUR_B}
    assert env.mock.archive_hours[HOUR_A]["thumbnail_bytes"] > 0
    assert env.mock.archive_hours[HOUR_A]["bytes"] == rows[HOUR_A].bytes
    assert env.mock.archive_present == [HOUR_A, HOUR_B]
    # exactly one bounded ffmpeg grab per hour
    assert len(fake_ffmpeg) == 2
    cmd, kw = fake_ffmpeg[0]
    assert "-ss" in cmd and "-frames:v" in cmd and "scale=480:-2" in cmd[cmd.index("-vf") + 1]
    assert kw["timeout"] > 0 and "front" in cmd[cmd.index("-i") + 1]


def test_without_ffmpeg_only_metadata_is_sent(env, no_ffmpeg):
    recent(env)
    env.daemon.startup()
    env.daemon.detached_cycle()
    assert archived(env, HOUR_A)
    assert env.mock.archive_hours[HOUR_A]["thumbnail_bytes"] == 0
    assert env.mock.archive_hours[HOUR_A]["clips"] == 4
    assert env.state.archive_get(HOUR_A).thumb is None


def test_failing_ffmpeg_gives_metadata_only(env, monkeypatch):
    monkeypatch.setattr(archive.shutil, "which", lambda name: "/usr/bin/ffmpeg")

    def boom(cmd, **kw):
        raise subprocess.TimeoutExpired(cmd, kw["timeout"])

    monkeypatch.setattr(archive.subprocess, "run", boom)
    recent(env)
    env.daemon.startup()
    env.daemon.detached_cycle()
    assert env.mock.archive_hours[HOUR_A]["thumbnail_bytes"] == 0
    assert env.state.archive_get(HOUR_A).thumb_tried


def test_index_is_sent_later_when_there_is_no_network(env, no_ffmpeg):
    recent(env)
    env.p.ssid = None
    env.cfg.power.wifi_wait_s = 0
    env.daemon.startup()
    env.daemon.detached_cycle()
    assert env.mock.archive_hours == {} and not env.state.archive_get(HOUR_A).synced
    env.p.ssid = "HomeNet"
    env.daemon.detached_cycle()
    assert set(env.mock.archive_hours) == {HOUR_A}
    assert env.state.archive_get(HOUR_A).synced


def test_requested_hour_uploads_in_detached_cycle_then_is_deleted(env, no_ffmpeg):
    recent(env, HOUR_A)
    recent(env, HOUR_B, minutes=(0,), cams=("front",))
    env.daemon.startup()
    env.daemon.detached_cycle()
    env.mock.archive_requested = [HOUR_A]
    env.daemon.detached_cycle()
    names = sorted(p for p in env.mock.index)
    assert names == [f"RecentClips/{HOUR_A}-{m:02d}-00-{c}.mp4" for m in (0, 1) for c in ("back", "front")]
    assert env.mock.completed == [{"kind": "RecentClips", "event": HOUR_A, "files": 4}]
    assert archived(env, HOUR_A) == []  # deleted after the confirmed upload
    assert archived(env, HOUR_B)  # the other hour stays
    assert env.state.archive_get(HOUR_A) is None
    env.daemon.detached_cycle()
    assert env.mock.archive_present == [HOUR_B]
    assert env.mock.completed and len(env.mock.completed) == 1  # not uploaded twice


def test_live_cycle_uploads_requested_hour_read_only_and_detached_deletes_it(env, no_ffmpeg):
    recent(env, HOUR_A, minutes=(0,), cams=("front",))
    env.daemon.startup()
    env.daemon.detached_cycle()
    env.mock.archive_requested = [HOUR_A]
    env.power.car = True
    env.p.calls.clear()
    env.daemon.live_cycle()
    assert "mount_rw" not in env.p.calls and "mount_ro" in env.p.calls
    assert list(env.mock.index) == [f"RecentClips/{HOUR_A}-00-00-front.mp4"]
    assert env.mock.completed == [{"kind": "RecentClips", "event": HOUR_A, "files": 1}]
    assert archived(env, HOUR_A)  # the live cycle never deletes
    assert env.state.archive_get(HOUR_A).uploaded
    env.power.car = False
    env.daemon.detached_cycle()
    assert archived(env, HOUR_A) == [] and env.state.archive_get(HOUR_A) is None


def test_incomplete_upload_keeps_the_hour(env, no_ffmpeg):
    recent(env, HOUR_A, minutes=(0,), cams=("front",))
    env.daemon.startup()
    env.daemon.detached_cycle()
    env.mock.archive_requested = [HOUR_A]
    env.mock.storage_full = True
    env.daemon.detached_cycle()
    assert archived(env, HOUR_A) and env.state.archive_get(HOUR_A)
    env.mock.storage_full = False
    env.daemon.backoff_until = 0
    env.daemon.detached_cycle()
    assert archived(env, HOUR_A) == []


def test_hours_purged_from_the_image_are_dropped_from_the_index(env, no_ffmpeg):
    recent(env, HOUR_A, minutes=(0,), cams=("front",))
    recent(env, HOUR_B, minutes=(0,), cams=("front",))
    env.daemon.startup()
    env.daemon.detached_cycle()
    for f in (env.root / "BadcamArchive" / HOUR_A).iterdir():
        f.unlink()
    env.daemon.detached_cycle()
    assert [r.hour for r in env.state.archive_all()] == [HOUR_B]
    assert env.mock.archive_present == [HOUR_B]


def test_archive_cap_deletes_oldest_hours_first(env, no_ffmpeg):
    for h in ("2026-11-20_16", "2026-11-20_17", "2026-11-20_18"):
        recent(env, h, minutes=(0,), cams=("front",), size=1_000_000)
    env.cfg.storage.archive_max_gb = 2_100_000 / 1024**3  # room for two hours
    env.daemon.startup()
    env.daemon.detached_cycle()
    assert [r.hour for r in env.state.archive_all()] == ["2026-11-20_17", "2026-11-20_18"]
    assert archived(env, "2026-11-20_16") == []
    assert env.mock.archive_present == ["2026-11-20_17", "2026-11-20_18"]


def test_low_space_deletes_archive_before_unuploaded_sentry(env, no_ffmpeg):
    env.build(events=1, minutes=1)
    env.p.ssid = None
    env.cfg.power.wifi_wait_s = 0
    env.cfg.storage.min_free_gb = 1
    for h in ("2026-11-20_16", "2026-11-20_17"):
        recent(env, h, minutes=(0,), cams=("front",))

    def free():
        return 0 if len(archive.scan_archive(env.root)) > 1 else 10**10

    env.p.free_bytes = free
    env.daemon.startup()
    env.daemon.detached_cycle()
    assert [r.hour for r in env.state.archive_all()] == ["2026-11-20_17"]  # oldest hour went, one was enough
    assert len([p for p in env.files_left() if "SentryClips" in str(p)]) == 6  # Sentry untouched


def test_low_space_falls_through_to_sentry_when_archive_is_empty(env, no_ffmpeg):
    env.build(events=2, minutes=1)
    env.p.ssid = None
    env.cfg.power.wifi_wait_s = 0
    env.cfg.storage.min_free_gb = 1
    recent(env, minutes=(0,), cams=("front",))

    def free():
        folders = {p.parent.name for p in env.files_left()}
        return 0 if (len(folders) > 1 or archive.scan_archive(env.root)) else 10**10

    env.p.free_bytes = free
    env.daemon.startup()
    env.daemon.detached_cycle()
    assert env.state.archive_all() == []
    assert {p.parent.name for p in env.files_left()} == {"2026-11-20_18-30-00"}


def test_older_server_without_archive_endpoint_is_tolerated(env, no_ffmpeg):
    env.mock.archive_supported = False
    env.build(events=1, minutes=1)
    recent(env)
    env.daemon.startup()
    env.daemon.detached_cycle()
    assert len(env.mock.completed) == 1  # normal events still upload
    assert archived(env, HOUR_A)  # clips are kept regardless
    assert not env.state.archive_get(HOUR_A).synced


def test_upload_recent_or_archive_off_keeps_old_behaviour(env, no_ffmpeg):
    env.cfg.storage.archive_recent = False
    recent(env)
    env.daemon.startup()
    env.daemon.detached_cycle()
    assert not (env.root / "BadcamArchive").exists()
    env.cfg.storage.archive_recent = True
    env.cfg.storage.upload_recent = True
    env.daemon.detached_cycle()
    assert not (env.root / "BadcamArchive").exists()
    assert any(k.startswith("RecentClips/") for k in env.mock.index)


def test_hour_growing_across_cycles_is_reported_again(env, no_ffmpeg):
    recent(env, minutes=(0,), cams=("front",))
    env.daemon.startup()
    env.daemon.detached_cycle()
    assert env.mock.archive_hours[HOUR_A]["clips"] == 1
    recent(env, minutes=(7,), cams=("front",))
    env.daemon.detached_cycle()
    assert env.mock.archive_hours[HOUR_A]["clips"] == 2
    assert env.mock.archive_hours[HOUR_A]["last_minute"] == f"{HOUR_A}-07-00"


def test_config_keys():
    cfg, problems = parse({"storage": {"archive_max_gb": 20, "archive_recent": False}})
    assert problems == [] and cfg.storage.archive_max_gb == 20 and not cfg.storage.archive_recent
    _, problems = parse({"storage": {"archive_max_gb": -1}})
    assert any("archive_max_gb" in p for p in problems)
    assert parse({})[0].storage.archive_max_gb == 50
