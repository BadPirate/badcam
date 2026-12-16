import pytest

from badcam.daemon import DETACHED_WORK, ON_BATTERY_IDLE, RECORDING


def drive(env, steps=200, until=None):
    for _ in range(steps):
        if env.daemon.stopped or (until and until()):
            return
        env.daemon.step()


def test_detached_cycle_uploads_deletes_and_completes(env):
    env.build(events=2, minutes=2)
    (env.root / "TeslaCam/SentryClips/2026-11-20_18-00-00/2026-11-20_18-02-00-front.mp4").write_bytes(b"x" * 500)  # junk
    env.daemon.startup()
    reason = env.daemon.detached_cycle()
    assert reason == "done"
    assert len(env.mock.index) == 2 * 10
    assert len(env.mock.completed) == 2
    assert env.files_left() == []
    assert not list((env.root / "TeslaCam/SentryClips").iterdir())  # empty folders removed
    assert env.p.gadget  # rebound
    assert env.p.calls[:3] == ["gadget_down", "fsck", "mount_rw"] or "gadget_down" in env.p.calls


def test_never_mount_rw_while_gadget_up(env):
    env.build(events=1, minutes=1)
    env.daemon.startup()
    env.daemon.detached_cycle()
    env.daemon.live_cycle()
    env.daemon.detached_cycle(brief=True)
    assert env.p.rw_while_gadget_up == 0
    downs = [i for i, c in enumerate(env.p.calls) if c == "gadget_down"]
    rws = [i for i, c in enumerate(env.p.calls) if c == "mount_rw"]
    for rw in rws:
        last = max(d for d in downs if d < rw)
        assert "gadget_up" not in env.p.calls[last:rw]


def test_live_cycle_deletes_nothing_and_skips_invalid(env):
    env.build(events=1, minutes=1)
    env.power.car = True
    env.mock.invalid_substrings = ["-back.mp4"]
    before = sorted(env.files_left())
    env.daemon.startup()
    env.daemon.live_cycle()
    assert sorted(env.files_left()) == before  # nothing deleted
    assert "mount_ro" in env.p.calls and "mount_rw" not in env.p.calls
    recorded = [r[0] for r in env.state.db.execute("SELECT path FROM uploaded")]
    assert recorded and not any(r.endswith("-back.mp4") for r in recorded)
    assert env.mock.completed == []  # an invalid file means the event is not complete yet
    assert env.p.gadget  # live mode never unbinds
    # detached mode counts valid:false as uploaded and cleans up
    env.power.car = False
    env.daemon.detached_cycle()
    assert env.files_left() == []
    assert len(env.mock.completed) == 1


def test_live_requires_stability(env):
    env.cfg.storage.settle_s = 120
    env.daemon.stability.settle_s = 120
    env.build(events=1, minutes=1)
    env.power.car = True
    env.daemon.startup()
    env.daemon.live_cycle()
    assert env.mock.index == {}  # first sight: not yet stable
    env.p.t += 130
    env.daemon.live_cycle()
    assert len(env.mock.index) == 6


def test_only_upload_ssids(env):
    env.build(events=1, minutes=1)
    env.p.ssid = "Guest"  # connected but upload = false
    env.daemon.startup()
    env.cfg.power.wifi_wait_s = 2
    env.daemon.detached_cycle()
    assert env.mock.index == {}
    assert len(env.files_left()) == 6  # nothing deleted
    env.p.ssid = "HomeNet"
    env.mock.accepting = False  # server says not accepting
    env.daemon.detached_cycle()
    assert env.mock.index == {}
    env.mock.accepting = True
    env.daemon.detached_cycle()
    assert len(env.mock.index) == 6


def test_power_return_mid_cycle_rebinds_and_stops(env):
    env.build(events=3, minutes=2)
    env.daemon.startup()
    sent = {"n": 0}

    def on_call(p, name):
        pass

    # car comes back after the second PUT
    def car():
        puts = sum(1 for m, _, _ in env.mock.requests if m == "PUT")
        return puts >= 2

    env.power.car_fn = car
    reason = env.daemon.detached_cycle()
    assert reason == "car_back"
    assert env.p.calls[-2:] == ["unmount", "gadget_up"]
    assert env.p.gadget and env.daemon.state == RECORDING
    assert 0 < len(env.mock.index) < 30
    assert env.p.poweroffs == 0


def test_low_battery_aborts_and_poweroff(env):
    env.build(events=3, minutes=2)
    env.daemon.startup()
    env.power.vbat_fn = lambda: 3.3 if sum(1 for m, _, _ in env.mock.requests if m == "PUT") >= 2 else 4.0
    env.power.car = False
    env.daemon.state = DETACHED_WORK
    drive(env)
    assert env.p.poweroffs == 1
    assert env.p.calls.count("unmount") >= 1 and env.p.gadget
    assert len(env.mock.index) < 30


def test_critical_battery_in_any_state_unmounts_and_powers_off(env):
    env.daemon.startup()
    env.power.vbat = 3.0
    env.p.mounted = "ro"
    env.daemon.step()
    assert env.p.poweroffs == 1 and env.p.mounted is None


def test_standby_vs_poweroff(env):
    env.cfg.power.standby_wifi = "off"
    env.build(events=1, minutes=1)
    env.daemon.startup()
    # standby (default): Wi-Fi off, no poweroff, stays up
    env.daemon.set_state(DETACHED_WORK)
    env.daemon.step()
    assert env.daemon.state == ON_BATTERY_IDLE and env.p.wifi_blocked and env.p.poweroffs == 0
    env.daemon.step()
    assert env.daemon.state == ON_BATTERY_IDLE and env.p.poweroffs == 0
    # car power returns: Wi-Fi back, recording
    env.power.car = True
    env.daemon.step()
    assert env.daemon.state == RECORDING and not env.p.wifi_blocked


def test_poweroff_option(env):
    env.cfg.power.on_battery_idle = "poweroff"
    env.build(events=1, minutes=1)
    env.daemon.startup()
    env.daemon.set_state(DETACHED_WORK)
    env.daemon.step()
    assert env.p.poweroffs == 1 and env.daemon.stopped


def test_recording_to_detached_after_debounce(env):
    env.build(events=1, minutes=1)
    env.power.car = True
    env.cfg.live.enabled = False
    env.daemon.startup()
    env.daemon.step()
    env.power.car = False
    drive(env, until=lambda: env.daemon.state != RECORDING)
    assert env.daemon.state == DETACHED_WORK
    assert env.p.t - 1000 >= env.cfg.power.debounce_s
    env.daemon.step()
    assert env.files_left() == [] and env.daemon.state == ON_BATTERY_IDLE


def test_standby_retries_pending_files_periodically(env):
    env.build(events=1, minutes=1)
    env.p.ssid = None  # no network at all
    env.cfg.power.wifi_wait_s = 2
    env.daemon.startup()
    env.daemon.set_state(DETACHED_WORK)
    env.daemon.step()
    assert env.daemon.pending_files == 6 and env.daemon.state == ON_BATTERY_IDLE
    env.p.ssid = "HomeNet"
    drive(env, steps=2000, until=lambda: not env.files_left())
    assert env.files_left() == []
    assert env.daemon.state == ON_BATTERY_IDLE


def test_server_unreachable_deletes_nothing(env):
    env.build(events=1, minutes=1)
    env.srv.shutdown()
    env.srv.server_close()
    env.cfg.power.wifi_wait_s = 2
    env.daemon.startup()
    env.daemon.detached_cycle()
    assert len(env.files_left()) == 6


def test_507_in_detached_deletes_nothing(env):
    env.build(events=2, minutes=1)
    env.mock.storage_full = True
    env.daemon.startup()
    env.daemon.detached_cycle()
    assert len(env.files_left()) == 12
    assert env.daemon.backoff_until > env.p.t


def test_low_space_purges_oldest_sentry_first(env):
    env.build(events=3, minutes=1)
    env.p.ssid = None
    env.cfg.power.wifi_wait_s = 0
    env.cfg.storage.size_gb = 40
    env.cfg.storage.min_free_gb = 1
    # free space is below the floor until only one event is left
    def free():
        folders = {p.parent.name for p in env.files_left()}
        return 0 if len(folders) > 1 else 10**10

    env.p.free_bytes = free
    env.daemon.startup()
    env.daemon.detached_cycle()
    left = {p.parent.name for p in env.files_left()}
    assert "2026-11-20_18-00-00" not in left  # oldest purged first
    assert "2026-11-20_19-00-00" in left


def test_brief_eject_reclaims_uploaded_files(env):
    env.build(events=1, minutes=1)
    env.power.car = True
    env.cfg.live.reclaim_gb = 0.000001
    env.daemon.startup()
    env.daemon.live_cycle()  # uploads, records, keeps files
    assert len(env.files_left()) == 6 and env.daemon.undeleted_bytes > 0
    env.daemon.last_live = env.p.t
    env.daemon.wifi_was_up = True
    env.daemon.step()  # sees reclaim condition and does a brief detached cycle
    assert env.files_left() == []
    assert env.daemon.state == RECORDING and env.p.gadget


def test_reclaim_can_be_disabled(env):
    env.build(events=1, minutes=1)
    env.power.car = True
    env.cfg.live.reclaim_eject = False
    env.cfg.live.reclaim_gb = 0.000001
    env.daemon.startup()
    env.daemon.live_cycle()
    env.daemon.last_live = env.p.t
    env.daemon.step()
    assert len(env.files_left()) == 6


def test_startup_unmounts_stale_and_binds_gadget(env):
    env.p.mounted = "rw"
    env.p.gadget = False
    env.daemon.startup()
    assert env.p.mounted is None and env.p.gadget


def test_recent_clips_only_when_enabled(env):
    env.cfg.storage.archive_recent = False  # without the archive, RecentClips stay in place unless upload_recent
    env.build(events=0)
    (env.root / "TeslaCam/RecentClips/2026-11-22_10-00-00-front.mp4").write_bytes(b"x" * 200_000)
    env.daemon.startup()
    env.daemon.detached_cycle()
    assert env.mock.index == {} and len(env.files_left()) == 1
    env.cfg.storage.upload_recent = True
    env.daemon.detached_cycle()
    assert "RecentClips/2026-11-22_10-00-00-front.mp4" in env.mock.index
    assert env.files_left() == []


def test_fsck_skipped_when_clean_and_recent(env):
    env.build(events=1, minutes=1)
    env.daemon.startup()
    env.p.dirty, env.p.fsck_age = False, 1.0
    env.daemon.detached_cycle()
    assert "fsck" not in env.p.calls  # saves ~6 min per cycle on a Zero W with a 20 GB image


def test_fsck_runs_when_dirty_stale_or_forced(env):
    env.build(events=1, minutes=1)
    env.daemon.startup()
    for dirty, age, mode, expect in [
        (True, 1.0, "auto", True),
        (False, 31.0, "auto", True),
        (False, 1.0, "always", True),
        (True, 99.0, "never", False),
        (False, None, "auto", False),  # fresh image: stamp, do not check
    ]:
        env.p.calls.clear()
        env.p.dirty, env.p.fsck_age = dirty, age
        env.cfg.storage.fsck = mode
        env.daemon.detached_cycle()
        assert ("fsck" in env.p.calls) is expect, (dirty, age, mode)
    assert env.p.fsck_age == 0.0


def test_fs_dirty_flag_parsing(tmp_path):
    from badcam.config import Config
    from badcam.platform import LinuxPlatform

    cfg = Config()
    cfg.storage.image = str(tmp_path / "img")
    p = LinuxPlatform(cfg)

    def image(boot: bytes) -> None:
        (tmp_path / "img").write_bytes(b"\0" * p.PART_OFFSET + boot.ljust(512, b"\0"))

    ex = bytearray(512)
    ex[3:11] = b"EXFAT   "
    image(bytes(ex))
    assert p.fs_dirty() is False
    ex[106] = 0x02
    image(bytes(ex))
    assert p.fs_dirty() is True
    fat = bytearray(512)
    fat[3:11] = b"mkfs.fat"
    image(bytes(fat))
    assert p.fs_dirty() is False
    fat[0x41] = 1
    image(bytes(fat))
    assert p.fs_dirty() is True
    (tmp_path / "img").unlink()
    assert p.fs_dirty() is True  # unreadable: assume dirty


def test_standby_wifi_defaults_to_on(env):
    env.build(events=1, minutes=1)
    env.daemon.startup()
    env.daemon.set_state(DETACHED_WORK)
    env.daemon.step()
    assert env.daemon.state == ON_BATTERY_IDLE and not env.p.wifi_blocked


def test_critical_battery_ignored_on_external_power(env):
    env.power.car = False
    env.power.vbat = 3.0
    env.power.vin_v = lambda: 5.0
    assert env.daemon.battery_critical() is False
    env.power.vin_v = lambda: 0.0
    assert env.daemon.battery_critical() is True


def test_upload_triggers_promptly_on_wifi_arrival_car_attached(env):
    env.build(events=1, minutes=1)
    env.power.car = True
    env.p.ssid = None  # no Wi-Fi yet
    env.daemon.startup()
    env.daemon.last_live = env.p.t  # periodic live cycle is not due
    env.daemon.step()
    assert env.mock.index == {}
    env.p.ssid = "HomeNet"
    env.p.t += 11  # next Wi-Fi poll
    env.daemon.step()
    assert len(env.mock.index) == 6 and len(env.files_left()) == 6  # uploaded read-only, nothing deleted


def test_upload_and_delete_on_wifi_arrival_car_absent(env):
    env.build(events=1, minutes=1)
    env.cfg.power.standby_wifi = "on"
    env.power.car = False
    env.p.ssid = None
    env.daemon.startup()
    env.daemon.state = ON_BATTERY_IDLE
    env.daemon.step()
    assert env.mock.index == {}
    env.p.ssid = "HomeNet"
    env.p.t += 11
    env.daemon.step()
    assert len(env.mock.index) == 6 and env.files_left() == []


def _after_live_upload(env):
    env.build(events=1, minutes=1)
    env.power.car = True
    env.daemon.startup()
    env.daemon.live_cycle()
    assert len(env.files_left()) == 6 and env.daemon.undeleted_bytes > 0
    env.daemon.last_live = env.p.t
    env.daemon.wifi_was_up = True  # Wi-Fi already connected: no "arrival" trigger


def test_eject_any_verified_file_once_host_is_quiet(env):
    _after_live_upload(env)  # far below reclaim_gb
    env.p.idle_s = 5.0  # the host wrote 5 s ago: not quiet
    env.daemon.step()
    assert len(env.files_left()) == 6
    env.p.idle_s = 61.0
    env.daemon.step()
    assert env.files_left() == [] and env.p.gadget and env.daemon.state == RECORDING


def test_eject_min_interval(env):
    _after_live_upload(env)
    env.daemon.last_eject = env.p.t - 60  # ejected a minute ago
    env.daemon.step()
    assert len(env.files_left()) == 6
    env.p.t += 15 * 60
    env.daemon.last_live = env.p.t
    env.daemon.step()
    assert env.files_left() == []


def test_force_trigger_waits_for_quiet_until_max_wait(env):
    env.cfg.live.reclaim_gb = 0.000001
    _after_live_upload(env)
    env.p.idle_s = 1.0  # host keeps writing
    env.daemon.step()
    assert len(env.files_left()) == 6
    env.p.t += env.cfg.delete.max_wait_min * 60 + 1
    env.daemon.last_live = env.p.t
    env.daemon.step()
    assert env.files_left() == []  # max-wait override


def test_eject_runs_fsck_only_if_dirty_and_logs_absence(env):
    from badcam import log

    _after_live_upload(env)
    env.p.dirty = False
    env.daemon.step()
    assert "fsck" not in env.p.calls
    assert any("drive absent for" in line for line in log.RING.lines)
    env.build(events=1, minutes=1)
    env.daemon.live_cycle()
    env.p.dirty = True
    env.daemon.last_eject = -1e12
    env.daemon.last_live = env.p.t
    env.daemon.step()
    assert "fsck" in env.p.calls


def test_standby_keeps_gadget_bound_and_resumes_within_seconds(env):
    env.cfg.power.standby_wifi = "off"
    env.build(events=1, minutes=1)
    env.daemon.startup()
    env.power.car = False
    env.daemon.set_state(DETACHED_WORK)
    env.daemon.step()
    assert env.daemon.state == ON_BATTERY_IDLE and env.p.wifi_blocked
    assert env.p.gadget  # the drive stays visible while idle
    t0 = env.p.t
    env.daemon.step()
    assert env.p.t - t0 <= 2  # idle polls the USB link every 2 s
    env.power.car = True  # host returns
    env.daemon.step()
    assert env.daemon.state == RECORDING and not env.p.wifi_blocked and env.p.gadget


class _Capture:
    def __enter__(self):
        import logging

        from badcam import log

        self.lines = []
        outer = self

        class H(logging.Handler):
            def emit(self, record):
                outer.lines.append(record.getMessage())

        self.h = H(level=logging.INFO)
        self.logger = log.LOGGER
        self.old = self.logger.level
        self.logger.setLevel(logging.INFO)
        self.logger.addHandler(self.h)
        return self

    def __exit__(self, *a):
        self.logger.removeHandler(self.h)
        self.logger.setLevel(self.old)


def test_ups_input_events_logged_with_hysteresis_and_debounce(env):
    env.daemon.startup()
    vin = [5.0]
    env.power.vin_v = lambda: vin[0]
    with _Capture() as cap:
        env.daemon.step()  # learns the initial state, logs nothing
        vin[0] = 4.0  # between thresholds: no change
        env.p.t += 6
        env.daemon.step()
        vin[0] = 0.0
        env.daemon.step()  # candidate "lost", debounce starts
        assert not any("ups input" in line for line in cap.lines)
        env.p.t += 6
        env.daemon.step()
        lost = [line for line in cap.lines if "ups input lost" in line]
        assert len(lost) == 1 and "vin=0.00V" in lost[0] and "usb=" in lost[0] and "vbatt=" in lost[0]
        vin[0] = 4.2  # above absent threshold but below present: still lost
        env.p.t += 6
        env.daemon.step()
        vin[0] = 5.0
        env.daemon.step()
        env.p.t += 6
        env.daemon.step()
        assert any("ups input restored" in line for line in cap.lines)


def test_periodic_and_start_status_lines(env):
    env.cfg.log.status_interval_min = 15
    with _Capture() as cap:
        env.daemon.startup()
        assert sum("status[start]" in line for line in cap.lines) == 1
        env.daemon.step()
        assert sum("status[periodic]" in line for line in cap.lines) == 0
        env.p.t += 15 * 60 + 1
        env.daemon.step()
        s = [line for line in cap.lines if "status[periodic]" in line]
        assert len(s) == 1
        for key in ("state=", "usb=", "vin=", "vbatt=", "vout=", "temp=", "wifi=", "pending=", "undeleted_mb=", "uptime="):
            assert key in s[0]
        env.daemon.startup()  # a later start shows the previous status
        assert any("previous run's last status" in line for line in cap.lines)


def test_stale_udc_low_vin_goes_detached_then_standby_then_back(env):
    """Real PowerMonitor on a fake ADC: UDC says configured, Vin is gone."""
    from badcam.power import PowerMonitor
    from tests.test_power import FakeAds

    dev = FakeAds((5.06, 4.05, 5.0, 2.6))
    mon = PowerMonitor(env.cfg, env.p, opener=lambda u: dev)
    env.daemon.power = mon
    env.cfg.live.enabled = False
    env.build(events=1, minutes=1)
    env.daemon.startup()
    env.daemon.step()
    assert env.daemon.state == RECORDING
    dev.volts = (0.01, 4.05, 0.0, 2.6)
    assert env.p.udc_state() == "configured"
    env.p.idle_s = 20 * 60  # and the host has been silent for 20 min
    drive(env, until=lambda: env.daemon.state != RECORDING)
    assert env.daemon.state == DETACHED_WORK
    env.daemon.step()  # upload + delete, gadget unbound for it and rebound after
    assert env.daemon.state == ON_BATTERY_IDLE and env.files_left() == []
    assert env.p.rw_while_gadget_up == 0 and env.p.gadget
    assert env.p.poweroffs == 0
    dev.volts = (5.06, 4.05, 5.0, 2.6)  # car power returns
    drive(env, steps=50, until=lambda: env.daemon.state == RECORDING)
    assert env.daemon.state == RECORDING


def test_low_battery_shutdown_in_standby_and_recording(env):
    env.cfg.power.shutdown_debounce_s = 30
    env.daemon.startup()
    env.daemon.set_state(ON_BATTERY_IDLE)
    env.power.car = False
    env.power.vbat = 3.45  # above vbat_low_v (3.4) but below shutdown_vbatt (3.5)
    env.daemon.step()
    assert env.p.poweroffs == 0  # debounce
    env.p.t += 31
    env.daemon.step()
    assert env.p.poweroffs == 1 and env.daemon.stopped


def test_low_battery_shutdown_debounce_resets_and_needs_no_car(env):
    env.daemon.startup()
    env.power.car = False
    env.power.vbat = 3.45
    env.daemon.step()
    env.p.t += 20
    env.power.vbat = 3.9  # sag recovered
    env.daemon.step()
    env.power.vbat = 3.45
    env.p.t += 20
    env.daemon.step()
    assert env.p.poweroffs == 0
    env.power.car = True  # car power present: never shut down for vbatt
    env.p.t += 100
    env.daemon.step()
    assert env.p.poweroffs == 0
    env.cfg.power.shutdown_vbatt = 0
    env.power.car = False
    env.p.t += 100
    env.daemon.step()
    env.p.t += 100
    env.daemon.step()
    assert env.p.poweroffs == 0  # disabled


def _real_monitor(env, vin=5.0, vbatt_raw=4.05):
    from badcam.power import PowerMonitor
    from tests.test_power import FakeAds

    dev = FakeAds((vin, vbatt_raw, 5.0, 2.6))
    env.daemon.power = PowerMonitor(env.cfg, env.p, opener=lambda u: dev)
    return dev


def test_boot_with_implausible_vbatt_never_shuts_down(env, caplog):
    """Field boot loop: vbatt 0.2-0.56 V and vin -0.0 V at boot / battery jumper pulled."""
    import logging

    env.cfg.power.shutdown_grace_s = 180
    env.daemon._t0 = env.p.now()
    env.power.car = False
    env.power.vbat = 0.4
    env.daemon.startup()
    with caplog.at_level(logging.WARNING):
        for _ in range(60):  # well past grace and the debounce
            env.p.t += 10
            env.daemon.step()
            if env.daemon.stopped:
                break
    assert env.p.poweroffs == 0 and not env.daemon.stopped
    assert sum("implausible" in r.message for r in caplog.records) == 1  # WARN once
    env.power.vbat = 4.9  # over the ceiling is an ADC fault as well
    for _ in range(10):
        env.p.t += 10
        env.daemon.step()
    assert env.p.poweroffs == 0


def test_no_shutdown_inside_grace_then_shutdown_after(env):
    env.cfg.power.shutdown_grace_s = 180
    env.daemon._t0 = env.p.now()
    env.power.car = False
    env.power.vbat = 3.45  # plausible, below shutdown_vbatt (3.5)
    env.daemon.startup()
    for _ in range(10):  # 100 s: still in grace
        env.p.t += 10
        env.daemon.step()
    assert env.p.poweroffs == 0
    env.p.t += 100  # grace over, but the debounce window has to fill again
    env.daemon.step()
    assert env.p.poweroffs == 0
    for _ in range(5):
        env.p.t += 10
        env.daemon.step()
        if env.daemon.stopped:
            break
    assert env.p.poweroffs == 1 and env.daemon.stopped


def test_plausible_low_vbatt_after_grace_with_car_absent_shuts_down_on_median(env):
    env.cfg.power.shutdown_grace_s = 180
    env.cfg.power.shutdown_debounce_s = 30
    env.daemon._t0 = env.p.now() - 1000
    env.daemon.startup()
    env.daemon.set_state(ON_BATTERY_IDLE)
    env.power.car = False
    seq = iter([3.45, 3.45, 3.9, 3.45, 3.45, 3.45, 3.45, 3.45])  # one outlier sample does not move the median
    env.power.vbat_fn = lambda: next(seq, 3.45)
    for _ in range(8):
        env.p.t += 5
        env.daemon.step()
        if env.daemon.stopped:
            break
    assert env.p.poweroffs == 1


def test_configured_recent_io_vin_zero_stays_recording_even_on_low_vbatt(env):
    env.cfg.power.shutdown_grace_s = 0
    env.cfg.live.enabled = False
    dev = _real_monitor(env, vin=0.0, vbatt_raw=3.0)  # vbatt 3.2 V, below shutdown_vbatt
    env.p.idle_s = 30.0  # the car is writing
    env.daemon.startup()
    for _ in range(40):
        env.p.t += 10
        env.daemon.step()
    assert env.daemon.state == RECORDING
    assert env.p.poweroffs == 0 and env.p.gadget and "gadget_down" not in env.p.calls


def test_configured_no_io_vin_low_detaches_and_vin_ok_does_not(env):
    env.cfg.live.enabled = False
    env.build(events=1, minutes=1)
    dev = _real_monitor(env, vin=5.0)
    env.p.idle_s = 3 * 3600  # parked and awake, vin fine: stays
    env.daemon.startup()
    for _ in range(30):
        env.daemon.step()
    assert env.daemon.state == RECORDING and "gadget_down" not in env.p.calls
    dev.volts = (0.0, 4.05, 0.0, 2.6)  # weak adapter / car off, host silent for hours
    drive(env, until=lambda: env.daemon.state != RECORDING)
    assert env.daemon.state == DETACHED_WORK


def test_no_adc_stale_io_detaches_without_vin(env):
    from badcam.power import PowerMonitor
    from tests.test_power import FakeAds

    env.cfg.live.enabled = False
    dev = FakeAds((5.0, 4.0, 5.0, 2.6), fail=True)
    env.daemon.power = PowerMonitor(env.cfg, env.p, opener=lambda u: dev)
    env.p.idle_s = 5.0
    env.daemon.startup()
    for _ in range(10):
        env.daemon.step()
    assert env.daemon.state == RECORDING
    env.p.idle_s = 16 * 60
    drive(env, until=lambda: env.daemon.state != RECORDING)
    assert env.daemon.state == DETACHED_WORK
