"""power.mode = usb: drive always bound, cleanup blink only for space."""

from badcam.config import parse
from badcam.state import State

MIN = 60


def usb(env, used_pct=60, **kw):
    env.cfg.power.mode = "usb"
    env.daemon.usb_mode = True
    env.cfg.live.enabled = False  # isolate the blink logic from uploads
    env.p.capacity = 100 * 1024**3
    env.p.extra_free_bytes = int(env.p.capacity * (100 - used_pct) / 100)
    env.daemon.undeleted_bytes = 5 * 1024**3
    env.p.idle_s = 3600.0
    for k, v in kw.items():
        setattr(env.cfg.storage, k, v)
    env.daemon.startup()


def blinks(env):
    return env.p.calls.count("gadget_down")


def test_default_is_ups_and_config_validates():
    cfg, problems = parse({})
    assert cfg.power.mode == "ups" and not problems
    assert parse({"power": {"mode": "bogus"}})[1]
    assert parse({"storage": {"cleanup_at_pct": 95, "cleanup_force_pct": 90}})[1]


def test_no_detached_or_standby_when_car_power_vanishes(env):
    usb(env, 10)
    env.power.car = False  # ups mode would detach, then standby
    for _ in range(40):
        env.daemon.step()
    assert env.daemon.state == "RECORDING" and env.p.gadget
    assert blinks(env) == 0 and env.p.poweroffs == 0 and "wifi_block" not in env.p.calls


def test_blink_at_50_only_when_quiet(env):
    usb(env, 55)
    env.p.idle_s = 5
    env.daemon.step()
    assert blinks(env) == 0
    env.p.idle_s = 61
    env.daemon.step()
    assert blinks(env) == 1 and env.p.gadget and env.p.rw_while_gadget_up == 0


def test_no_blink_below_threshold(env):
    usb(env, 40)
    env.daemon.step()
    assert blinks(env) == 0


def test_forced_at_90_even_when_not_quiet(env):
    usb(env, 92)
    env.p.idle_s = 1
    env.daemon.step()
    assert blinks(env) == 1


def test_rate_limited(env):
    usb(env, 95)
    env.daemon.step()
    assert blinks(env) == 1
    env.daemon.undeleted_bytes = 5 * 1024**3
    env.p.t += 10 * MIN
    env.daemon.step()
    assert blinks(env) == 1
    env.p.t += 21 * MIN
    env.daemon.step()
    assert blinks(env) == 2


def test_nothing_uploaded_means_no_blink(env):
    usb(env, 95)
    env.daemon.undeleted_bytes = 0
    env.daemon.step()
    assert blinks(env) == 0


def test_blink_deletes_only_uploaded_files(env):
    files = env.build(events=2, kind="SavedClips")
    ev1 = [f for f in files if "/" + sorted({f.parent.name for f in files})[0] + "/" in str(f)]
    for f in ev1:
        st = f.stat()
        env.state.record(str(f.relative_to(env.root / "TeslaCam")), st.st_size, int(st.st_mtime), "x", True)
    usb(env, 95)
    keep = [f for f in files if f not in ev1]
    assert keep
    env.daemon.step()
    assert blinks(env) == 1
    assert not any(f.exists() for f in ev1)
    assert all(f.exists() for f in keep)


def test_ups_mode_unchanged_still_detaches(env):
    env.power.car = False
    env.daemon.startup()
    for _ in range(10):
        env.p.t += 30
        env.daemon.step()
    assert blinks(env) >= 1


def test_state_db_wal(tmp_path):
    db = State(tmp_path / "s.db")
    assert db.db.execute("pragma journal_mode").fetchone()[0] == "wal"
    assert db.db.execute("pragma synchronous").fetchone()[0] == 1
    db.close()
