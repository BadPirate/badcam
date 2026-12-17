"""One brief archive eject per arrival on the upload Wi-Fi."""

import pytest

from badcam import archive
from test_archive import HOUR_A, archived, fake_ffmpeg, no_ffmpeg, recent  # noqa: F401

MIN = 60


def ejects(env):
    return env.p.calls.count("gadget_down")


def setup(env):
    env.power.car = True
    env.cfg.live.interval_s = 10**9  # only arrivals trigger live cycles
    env.cfg.live.reclaim_eject = False
    env.p.ssid = None
    env.daemon.startup()
    env.daemon.step()  # first poll: no network


def arrive(env):
    env.p.ssid = "HomeNet"
    env.p.t += 10
    env.daemon.step()  # arrival: live cycle
    assert env.daemon._arrival_at is not None


def wait(env, minutes):
    env.p.t += minutes * MIN
    env.daemon.step()


def test_triggers_after_delay_on_quiet_host(env, fake_ffmpeg):
    recent(env, HOUR_A)
    setup(env)
    arrive(env)
    assert ejects(env) == 0
    wait(env, 14)
    assert ejects(env) == 0
    wait(env, 2)
    assert ejects(env) == 1
    assert archived(env, HOUR_A) and not any((env.root / "TeslaCam/RecentClips").iterdir())
    assert env.daemon.state == "RECORDING" and env.p.gadget


def test_waits_for_quiet_then_forced_at_deadline(env):
    recent(env, HOUR_A)
    setup(env)
    arrive(env)
    env.p.idle_s = 5  # the car keeps writing
    wait(env, 20)
    wait(env, 10)
    assert ejects(env) == 0
    wait(env, 11)  # 41 min after arrival
    assert ejects(env) == 1
    assert archived(env, HOUR_A)


def test_no_eject_after_driving_away(env):
    recent(env, HOUR_A)
    setup(env)
    arrive(env)
    env.p.idle_s = 5  # the car keeps writing
    wait(env, 30)
    env.p.ssid = None  # the car left before the deadline
    wait(env, 11)
    wait(env, 30)
    assert ejects(env) == 0
    assert not archived(env, HOUR_A)


def test_min_interval_respected_only_until_deadline(env):
    recent(env, HOUR_A)
    setup(env)
    arrive(env)
    env.daemon.last_eject = env.p.t + 14 * MIN  # another eject just before the 15 min mark
    wait(env, 16)
    assert ejects(env) == 0
    wait(env, 25)
    assert ejects(env) == 1


def test_once_per_arrival_and_new_arrival_after_gap(env):
    recent(env, HOUR_A)
    setup(env)
    arrive(env)
    wait(env, 16)
    assert ejects(env) == 1
    recent(env, "2026-11-20_19")
    wait(env, 30)
    wait(env, 30)
    assert ejects(env) == 1  # same arrival: nothing more
    env.p.ssid = None
    wait(env, 1)
    wait(env, 11)  # network gone for 12 min
    arrive(env)
    wait(env, 16)
    assert ejects(env) == 2
    assert archived(env, "2026-11-20_19")


def test_short_gap_is_not_a_new_arrival(env):
    recent(env, HOUR_A)
    setup(env)
    arrive(env)
    wait(env, 16)
    assert ejects(env) == 1
    recent(env, "2026-11-20_19")
    env.p.ssid = None
    wait(env, 1)
    wait(env, 4)
    arrive(env)
    wait(env, 30)
    assert ejects(env) == 1


def test_restart_with_network_up_is_not_an_arrival(env):
    recent(env, HOUR_A)
    env.power.car = True
    env.cfg.live.interval_s = 10**9
    env.daemon.startup()
    env.daemon.step()  # network already up at the first poll
    wait(env, 45)
    assert ejects(env) == 0


def test_disabled_with_zero(env):
    env.cfg.storage.archive_eject_after_min = 0
    recent(env, HOUR_A)
    setup(env)
    arrive(env)
    wait(env, 60)
    assert ejects(env) == 0


def test_not_when_archive_off(env):
    env.cfg.storage.archive_recent = False
    recent(env, HOUR_A)
    setup(env)
    arrive(env)
    wait(env, 60)
    assert ejects(env) == 0


def test_nothing_to_archive_no_eject_and_arrival_done(env):
    junk = env.root / "TeslaCam/RecentClips"
    junk.mkdir(parents=True)
    (junk / f"{HOUR_A}-00-00-front.mp4").write_bytes(b"x" * 500)
    setup(env)
    arrive(env)
    wait(env, 16)
    assert ejects(env) == 0 and env.daemon._archive_done
    recent(env, "2026-11-20_19")
    wait(env, 30)
    assert ejects(env) == 0  # arrival already done


def test_low_battery_skips(env):
    recent(env, HOUR_A)
    setup(env)
    arrive(env)
    env.daemon.battery_low = lambda: True
    wait(env, 45)
    assert ejects(env) == 0


def test_brief_eject_moves_clips_without_ffmpeg(env, fake_ffmpeg):
    recent(env, HOUR_A)
    setup(env)
    arrive(env)
    wait(env, 16)
    assert ejects(env) == 1
    assert archived(env, HOUR_A)
    assert env.state.archive_get(HOUR_A) is not None  # reconciled
    assert fake_ffmpeg == []  # no ffmpeg while the car sees no drive
    assert env.p.rw_while_gadget_up == 0


def test_live_cycle_makes_thumbnails_from_ro_mount(env, fake_ffmpeg):
    recent(env, HOUR_A)
    archive.move_recent(env.root)
    env.power.car = True
    env.daemon.startup()
    env.daemon.live_cycle()
    assert "mount_rw" not in env.p.calls
    assert len(fake_ffmpeg) == 1
    assert env.state.archive_get(HOUR_A).thumb


def test_live_thumbnails_are_limited(env, fake_ffmpeg):
    for h in range(5):
        recent(env, f"2026-11-20_{10 + h}", minutes=(0,), cams=("front",))
    archive.move_recent(env.root)
    env.power.car = True
    env.daemon.startup()
    env.daemon.live_cycle()
    assert len(fake_ffmpeg) == 3
    env.daemon.live_cycle()
    assert len(fake_ffmpeg) == 5


def test_reclaim_eject_archives_too(env, fake_ffmpeg):
    env.build(events=1, minutes=1)
    recent(env, HOUR_A)
    env.power.car = True
    env.cfg.live.reclaim_gb = 0.000001
    env.daemon.startup()
    env.daemon.live_cycle()
    env.daemon.last_live = env.p.t
    env.daemon.wifi_was_up = True
    env.daemon.step()  # reclaim brief eject
    assert archived(env, HOUR_A)
    assert env.daemon._archive_done
    assert len(fake_ffmpeg) == 0  # the live cycle had no archive yet, the brief eject makes no thumbnails


def test_reclaim_after_arrival_counts(env):
    recent(env, HOUR_A)
    setup(env)
    arrive(env)
    env.daemon.detached_cycle(brief=True)  # e.g. a reclaim eject
    n = ejects(env)
    recent(env, "2026-11-20_19")
    wait(env, 60)
    assert ejects(env) == n
