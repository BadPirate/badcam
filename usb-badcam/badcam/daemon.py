"""The state machine of PLAN section 5.5."""

from __future__ import annotations

import json
import os
import time
import statistics
from collections import deque
from pathlib import Path
from typing import Callable

from . import __version__, archive, log
from .config import Config
from .platform import Platform
from .power import PowerSource
from .scanner import ScanEvent, StabilityTracker, scan
from .state import State
from .uploader import ApiClient, CycleAbort, CycleStats, Interrupted, Uploader

RECORDING = "RECORDING"
LIVE_UPLOAD = "LIVE_UPLOAD"
DETACHED_WORK = "DETACHED_WORK"
ON_BATTERY_IDLE = "ON_BATTERY_IDLE"
POLL_S = 5
WIFI_POLL_S = 10
UPS_PRESENT_V = 4.5  # log-only Vin hysteresis
UPS_ABSENT_V = 3.8
UPS_DEBOUNCE_S = 5
IDLE_POLL_S = 2  # standby: notice the host coming back within seconds
BRIEF_MAX_S = 300
ARRIVAL_GAP_S = 600  # losing the upload network and getting it back after this long is a new arrival
LIVE_THUMBS_MAX = 3  # ffmpeg grabs per live cycle, so it stays short
CLEANUP_CHECK_S = 120  # usb mode: how often the drive usage is looked at (a brief read-only mount)
STATUS_WRITE_S = 30  # usb mode: status meta is written at most this often
ARCHIVE_RETRY_S = 300
STUCK_PING_RETRY_S = 60  # re-try telling the website about a changed usb_stuck flag
STUCK_PING_REPEAT_S = 300  # while stuck, repeat the report so the website keeps seeing it
LINK_OK_STATES = ("configured", "suspended")  # a suspended host is still a connected host
VBATT_MAX = 4.5  # above this the reading is implausible for one Li-ion cell (+0.2 V offset included)

ClientFactory = Callable[[Config], ApiClient]


def default_client(cfg: Config) -> ApiClient:
    return ApiClient(cfg.server.url, cfg.server.token)


class Daemon:
    def __init__(
        self,
        cfg: Config,
        platform: Platform,
        power: PowerSource,
        state: State,
        client_factory: ClientFactory = default_client,
        last_cycle_log: Path | None = None,
    ) -> None:
        self.cfg = cfg
        self.usb_mode = cfg.power.mode == "usb"
        self.p = platform
        self.power = power
        self.db = state
        self.client_factory = client_factory
        self.last_cycle_log = last_cycle_log
        self.state = RECORDING
        self.stability = StabilityTracker(cfg.storage.settle_s)
        self.lost_since: float | None = None
        self._low_samples: deque[tuple[float, float]] = deque()
        self._low_start: float | None = None
        self._vbatt_warned = False
        self._t0 = platform.now()
        self.last_live = -1e12
        self.backoff_until = 0.0
        self.pending_files = 0
        self.undeleted_bytes = 0
        self.last_free: int | None = None
        self.last_idle_attempt = 0.0
        self.last_eject = -1e12
        self.ups_input: bool | None = None
        self._ups_pending: tuple[bool, float] | None = None
        self.last_status = -1e12
        self.undeleted_since: float | None = None
        self.wifi_was_up = False
        self._last_wifi_poll = -1e12
        self._wifi_polled = False
        self._wifi_down_since: float | None = None
        self._arrival_at: float | None = None  # upload-network arrival that still wants its archive eject
        self._archive_done = True
        self._archive_retry_at = 0.0
        self._archive_moved: list[str] = []
        self.last_cleanup = -1e12
        self._used_pct: float | None = None
        self._used_pct_at = -1e12
        self._cleanup_wait_logged = False
        self._status_written = -1e12
        self.stopped = False
        self.last_summary = ""
        self.usb_state: str | None = None
        self.usb_stuck = False  # link declared stuck: reported in the ping so the website can mail
        self._stuck_since: float | None = None
        self._stuck_reset_done = False
        self._stuck_reported = False
        self._stuck_ping_at = -1e12

    # -- helpers ----------------------------------------------------------------
    def set_state(self, new: str) -> None:
        if new != self.state:
            log.get().info("state %s -> %s", self.state, new)
        self.state = new
        self._publish()

    def _publish(self, extra: dict | None = None) -> None:
        if self.usb_mode:
            now = self.p.now()
            if now - self._status_written < STATUS_WRITE_S:
                return
            self._status_written = now
        info = {
            "version": __version__,
            "state": self.state,
            "time": self.p.now(),
            "pending_files": self.pending_files,
            "last_summary": self.last_summary,
            "gadget_up": self.p.gadget_is_up(),
            "usb_stuck": self.usb_stuck,
        }
        info.update(self._telemetry())
        info.update(extra or {})
        try:
            self.db.set_meta("status", json.dumps(info))
        except Exception:  # pragma: no cover
            pass

    def _telemetry(self) -> dict:
        try:
            return getattr(self.power, "telemetry", dict)()
        except Exception:  # pragma: no cover
            return {}

    def ping_body(self) -> dict:
        body: dict = {
            "version": __version__,
            "state": self.state,
            "car_power": True if self.usb_mode else self.power.car_power(),
            "pending_files": self.pending_files,
            "usb_stuck": self.usb_stuck,
        }
        if self.usb_mode:
            if self.last_free is not None:
                body["free_bytes"] = self.last_free
            return body
        vin, vbat = getattr(self.power, "vin_v", lambda: None)(), self.power.battery_v()
        if vin is not None:
            body["vin_v"] = round(vin, 2)
        if vbat is not None:
            body["battery_v"] = round(vbat, 2)
        if self.last_free is not None:
            body["free_bytes"] = self.last_free
        return body

    def network_ok(self, client: ApiClient | None = None) -> ApiClient | None:
        """Return a connected client if we are on an upload network and the server accepts."""
        ssid = self.p.current_ssid()
        if not ssid or ssid not in self.cfg.upload_ssids():
            return None
        c = client or self.client_factory(self.cfg)
        try:
            r = c.ping(self.ping_body())
        except CycleAbort:
            c.close()
            return None
        if r.status == 200 and r.body.get("accepting") is True:
            return c
        c.close()
        return None

    def _vbatt(self) -> float | None:
        """vbatt if plausible (power.vbatt_floor .. 4.5 V), else None: no battery or an ADC fault, WARN once."""
        v = self.power.battery_v()
        if v is None:
            return None
        if v < self.cfg.power.vbatt_floor or v > VBATT_MAX:
            if not self._vbatt_warned:
                self._vbatt_warned = True
                log.get().warning(
                    "vbatt %.2f V is implausible (valid %.1f-%.1f V): battery absent or ADC fault, ignoring it for "
                    "all battery rules", v, self.cfg.power.vbatt_floor, VBATT_MAX,
                )
            return None
        self._vbatt_warned = False
        return v

    def _grace_over(self) -> bool:
        return self.p.now() - self._t0 >= self.cfg.power.shutdown_grace_s

    def battery_low(self) -> bool:
        v = self._vbatt()
        return v is not None and v < self.cfg.ups.vbat_low_v

    def battery_critical(self) -> bool:
        v = self._vbatt()
        if v is None or v >= self.cfg.ups.vbat_critical_v or not self._grace_over():
            return False
        vin = getattr(self.power, "vin_v", lambda: None)()
        if vin is not None and vin > self.cfg.ups.vin_present_v:
            return False  # on external power: the battery is charging, do not power off
        return True

    def _finish_cycle_log(self) -> None:
        if self.last_cycle_log:
            log.RING.dump(self.last_cycle_log)

    def low_battery_shutdown_due(self, car: bool | None = None) -> bool:
        """Clean-shutdown rule: grace over, plausible vbatt, car absent (stale rule included), median of the
        samples of the last shutdown_debounce_s below shutdown_vbatt, and that window fully covered."""
        thr = self.cfg.power.shutdown_vbatt
        if car is None:
            car = self.power.car_power()
        v = self._vbatt() if thr > 0 and not car else None
        if v is None or not self._grace_over():
            self._low_samples.clear()
            self._low_start = None
            return False
        now = self.p.now()
        win = self.cfg.power.shutdown_debounce_s
        self._low_samples.append((now, v))
        while self._low_samples and self._low_samples[0][0] < now - win:
            self._low_samples.popleft()
        if statistics.median(x for _, x in self._low_samples) >= thr:
            self._low_start = None
            return False
        if self._low_start is None:
            self._low_start = now
        return now - self._low_start >= win

    def low_battery_shutdown(self) -> None:
        v = self._vbatt()
        log.get().error(
            "low battery on battery power (vbatt %s V < %.2f V for %ss, no car power): clean shutdown",
            "?" if v is None else f"{v:.2f}", self.cfg.power.shutdown_vbatt, self.cfg.power.shutdown_debounce_s,
        )
        self._status_line("low-battery")
        if self.p.is_mounted():
            self.p.unmount()
        self.p.poweroff()
        self.stopped = True

    def critical_shutdown(self) -> None:
        log.get().error("battery critical: shutting down")
        if self.p.is_mounted():
            self.p.unmount()
        self.p.poweroff()
        self.stopped = True

    # -- startup ----------------------------------------------------------------
    def startup(self) -> None:
        if self.p.is_mounted():
            log.get().warning("stale mount found at start; unmounting")
            self.p.unmount()
        if not self.p.gadget_is_up():
            log.get().info("gadget not bound; binding")
            self.p.gadget_up()
        self.p.wifi_unblock()  # a stale rfkill block from a previous standby must not survive a reboot
        prev = self.db.get_meta("last_status_line")
        if prev:
            log.get().info("previous run's last status: %s", prev)
        self.set_state(RECORDING)
        self._status_line("start")

    # -- main loop --------------------------------------------------------------
    def run(self) -> None:
        self.startup()
        while not self.stopped:
            self.step()

    # -- logging aids (never drive state) ---------------------------------------
    @staticmethod
    def _uptime_s() -> float | None:
        try:
            with open("/proc/uptime") as fh:
                return float(fh.read().split()[0])
        except (OSError, ValueError, IndexError):
            return None

    def _status_line(self, why: str = "periodic") -> None:
        t = self._telemetry()
        up = self._uptime_s()
        ssid = self.p.current_ssid()
        line = (
            f"status[{why}] state={self.state} usb={self.p.udc_state()} "
            f"vin={t.get('vin_v')}V vbatt={t.get('battery_v')}V vout={t.get('vout_v')}V temp={t.get('temp_c')}C "
            f"wifi={ssid or 'none'} pending={self.pending_files} undeleted_mb={self.undeleted_bytes / 1e6:.1f} "
            f"uptime={'?' if up is None else f'{up / 60:.0f}min'}"
        )
        log.get().info(line)
        self.last_status = self.p.now()
        try:
            self.db.set_meta("last_status_line", line)
        except Exception:  # pragma: no cover
            pass

    def _log_housekeeping(self) -> None:
        now = self.p.now()
        iv = self.cfg.log.status_interval_min
        if iv and now - self.last_status >= iv * 60:
            self._status_line()
        if self.usb_mode:
            return  # no UPS input to follow
        vin = getattr(self.power, "vin_v", lambda: None)()
        if vin is None:
            return
        if self.ups_input is None:
            self.ups_input = vin >= UPS_PRESENT_V
            return
        target = self.ups_input
        if self.ups_input and vin < UPS_ABSENT_V:
            target = False
        elif not self.ups_input and vin > UPS_PRESENT_V:
            target = True
        if target == self.ups_input:
            self._ups_pending = None
            return
        if self._ups_pending is None or self._ups_pending[0] != target:
            self._ups_pending = (target, now)
            return
        if now - self._ups_pending[1] >= UPS_DEBOUNCE_S:
            self.ups_input = target
            self._ups_pending = None
            t = self._telemetry()
            log.get().info(
                "ups input %s: vin=%.2fV vbatt=%sV usb=%s",
                "restored" if target else "lost", vin, t.get("battery_v"), self.p.udc_state(),
            )
            self._status_line("ups-input")

    # -- USB link watch -----------------------------------------------------------
    def _vin_str(self) -> str:
        vin = getattr(self.power, "vin_v", lambda: None)()
        return "?" if vin is None else f"{vin:.1f}V"

    def _log_usb_link(self, st: str) -> None:
        """Log every UDC state change with the negotiated speed and Vin; WARN on a full-speed link."""
        if st == self.usb_state:
            return
        speed = self.p.udc_speed()
        prev = self.usb_state or "unknown"
        self.usb_state = st
        log.get().info("usb link: %s -> %s (%s) vin=%s", prev, st, speed.lower(), self._vin_str())
        if st == "configured" and speed.lower() == "full-speed":
            log.get().warning("usb link came up at full-speed instead of high-speed (cable or port problem?)")

    def _clear_usb_episode(self, why: str) -> None:
        if self.usb_stuck:
            log.get().info("usb link no longer stuck (%s)", why)
        self.usb_stuck = False
        self._stuck_since = None
        self._stuck_reset_done = False

    def _usb_watch(self) -> None:
        """Stuck-link rule: car power present (debounced Vin) and the UDC not configured for usb.stuck_after_s,
        counted from the last time the gadget was (re)bound. Then ONE controller reset per power-on episode (if
        usb.stuck_reset), and if the link is still down usb.stuck_after_s later, usb_stuck is reported."""
        st = self.p.udc_state()
        self._log_usb_link(st)
        vin_ok = True if self.usb_mode else getattr(self.power, "car_vin_ok", lambda: None)()  # usb: powered = running
        if st in LINK_OK_STATES or not vin_ok:
            self._clear_usb_episode("link up" if st in LINK_OK_STATES else "car power gone")
        elif self.state in (DETACHED_WORK, LIVE_UPLOAD) or not self.p.gadget_is_up():
            self._stuck_since = None  # the gadget is down on purpose: the clock restarts after the rebind
        else:
            now = self.p.now()
            if self._stuck_since is None:
                self._stuck_since = now
            elif now - self._stuck_since >= self.cfg.usb.stuck_after_s:
                if self.cfg.usb.stuck_reset and not self._stuck_reset_done:
                    self._stuck_reset_done = True
                    log.get().warning(
                        "usb link stuck: car power present (vin=%s) but UDC %s for %.0fs: full controller reset",
                        self._vin_str(), st, now - self._stuck_since,
                    )
                    try:
                        self.p.gadget_reset()
                    except Exception as exc:
                        log.get().error("usb controller reset failed: %s", exc)
                    self._stuck_since = self.p.now()
                elif not self.usb_stuck:
                    self.usb_stuck = True
                    log.get().warning(
                        "USB LINK STUCK: car power present (vin=%s) but UDC %s for %.0fs%s: "
                        "unplug the data cable and use another USB port",
                        self._vin_str(), st, now - self._stuck_since,
                        " even after a controller reset" if self._stuck_reset_done else " (usb.stuck_reset is off)",
                    )
        self._report_usb_stuck()

    def _report_usb_stuck(self) -> None:
        """Tell the website (a ping carries usb_stuck) when the flag changes, and repeat while stuck."""
        now = self.p.now()
        changed = self.usb_stuck != self._stuck_reported
        if not (changed and now - self._stuck_ping_at >= STUCK_PING_RETRY_S) and not (
            self.usb_stuck and now - self._stuck_ping_at >= STUCK_PING_REPEAT_S
        ):
            return
        self._stuck_ping_at = now
        client = self.network_ok()  # pings with the current usb_stuck; None = no upload network yet
        if client is not None:
            client.close()
            self._stuck_reported = self.usb_stuck

    def step(self) -> None:
        """One iteration of the current state."""
        self._log_housekeeping()
        self._usb_watch()
        if self.usb_mode:
            self._step_usb()
            return
        car = self.power.car_power()
        if not car and self.battery_critical():
            self.critical_shutdown()
            return
        if self.low_battery_shutdown_due(car):
            self.low_battery_shutdown()
            return
        if self.state == RECORDING:
            self._step_recording(car)
        elif self.state == DETACHED_WORK:
            self._detached_and_next()
        elif self.state == ON_BATTERY_IDLE:
            self._step_idle(car)
        else:  # pragma: no cover
            self.set_state(RECORDING)

    def _step_recording(self, car: bool) -> None:
        now = self.p.now()
        if car:
            self.lost_since = None
        else:
            if self.lost_since is None:
                self.lost_since = now
            if now - self.lost_since >= self.cfg.power.debounce_s:
                log.get().info("car power lost for %ss", self.cfg.power.debounce_s)
                self.lost_since = None
                self.set_state(DETACHED_WORK)
                return
        arrived = self._wifi_arrived()
        if car and now >= self.backoff_until:
            if self.cfg.live.enabled and (arrived or now - self.last_live >= self.cfg.live.interval_s):
                if arrived:
                    log.get().info("upload network connected: uploading now")
                self.last_live = now
                self.live_cycle()
                return
            if self.cfg.live.enabled and self._reclaim_needed():
                log.get().info("reclaiming space: brief eject (%.1f MB uploaded, not deleted)", self.undeleted_bytes / 1e6)
                self.last_eject = now
                self.undeleted_since = None
                self.detached_cycle(brief=True)
                return
            if self._archive_eject_due():
                self.last_eject = now
                self._archive_retry_at = now + ARCHIVE_RETRY_S
                self.undeleted_since = None
                self._archive_moved = []
                self.detached_cycle(brief=True)
                if self._archive_done:
                    log.get().info("archive eject: done, %d hour(s) archived", len(self._archive_moved))
                else:
                    log.get().warning("archive eject: did not complete, will retry")
                return
        self.p.sleep(POLL_S)

    # -- usb mode: always bound, opportunistic work, cleanup blink only for space ----------
    def _step_usb(self) -> None:
        now = self.p.now()
        arrived = self._wifi_arrived()
        if self.cfg.live.enabled and now >= self.backoff_until:
            if arrived or now - self.last_live >= self.cfg.live.interval_s:
                if arrived:
                    log.get().info("upload network connected: uploading now")
                self.last_live = now
                self.live_cycle()
                return
        if self._cleanup_due():
            self._cleanup_blink()
            return
        self.p.sleep(POLL_S)

    def _freeable_bytes(self) -> int:
        """Uploaded Saved/Sentry files plus archive hours the server confirmed: all that a blink may unlink."""
        extra = sum(r.bytes for r in self.db.archive_all() if r.uploaded) if self._archive_enabled() else 0
        return self.undeleted_bytes + extra

    def _drive_used_pct(self) -> float | None:
        try:
            self.p.mount_ro()
            try:
                total, free = self.p.total_bytes(), self.p.free_bytes()
            finally:
                self.p.unmount()
        except Exception as exc:
            log.get().warning("cleanup: cannot read drive usage: %s", exc)
            if self.p.is_mounted():
                self.p.unmount()
            return None
        if total <= 0:
            return None
        self.last_free = free
        return 100.0 * (total - free) / total

    def _cleanup_due(self) -> bool:
        st, dl = self.cfg.storage, self.cfg.delete
        if st.cleanup_at_pct <= 0:
            return False
        now = self.p.now()
        if now - self.last_cleanup < st.cleanup_min_interval_min * 60:
            return False
        freeable = self._freeable_bytes()
        if freeable <= 0:
            self._cleanup_wait_logged = False
            return False
        if self._used_pct is None or now - self._used_pct_at >= CLEANUP_CHECK_S:
            self._used_pct = self._drive_used_pct()
            self._used_pct_at = now
        pct = self._used_pct
        if pct is None or pct < st.cleanup_at_pct:
            self._cleanup_wait_logged = False
            return False
        if pct >= st.cleanup_force_pct:
            log.get().info("cleanup blink: drive %.0f%% used >= %.0f%% (forced), %.1f MB uploaded to unlink",
                           pct, st.cleanup_force_pct, freeable / 1e6)
            return True
        idle = self.p.image_idle_s()
        if idle is None or idle < dl.quiet_s:
            if not self._cleanup_wait_logged:
                self._cleanup_wait_logged = True
                log.get().info("cleanup: drive %.0f%% used >= %.0f%%, waiting for a quiet car (forced at %.0f%%)",
                               pct, st.cleanup_at_pct, st.cleanup_force_pct)
            return False
        log.get().info("cleanup blink: drive %.0f%% used >= %.0f%%, car quiet %.0fs, %.1f MB uploaded to unlink",
                       pct, st.cleanup_at_pct, idle, freeable / 1e6)
        return True

    def _cleanup_blink(self) -> None:
        self.last_cleanup = self.p.now()
        self._used_pct = None
        self._cleanup_wait_logged = False
        self.undeleted_since = None
        self._archive_moved = []
        self.detached_cycle(brief=True)

    def _wifi_arrived(self) -> bool:
        """True once when an upload network comes up (polled, so it reacts within ~10 s)."""
        now = self.p.now()
        if now - self._last_wifi_poll < WIFI_POLL_S:
            return False
        self._last_wifi_poll = now
        ssid = self.p.current_ssid()
        up = bool(ssid and ssid in self.cfg.upload_ssids())
        arrived = up and not self.wifi_was_up
        if not up:
            if self._wifi_down_since is None:
                # at startup "down" counts as long ago: a network that newly appears is an arrival
                self._wifi_down_since = now if self._wifi_polled else -1e12
        elif arrived:
            # a daemon restart with the network already up is not an arrival for the archive eject
            long_gap = self._wifi_down_since is not None and now - self._wifi_down_since >= ARRIVAL_GAP_S
            if self._wifi_polled and (long_gap or self._arrival_at is None):
                self._arrival_at = now
                self._archive_done = False
            self._wifi_down_since = None
        self._wifi_polled = True
        self.wifi_was_up = up
        return arrived

    def _reclaim_needed(self) -> bool:
        """Eject to delete uploaded-and-verified files, gated on host write-quiet and a minimum interval."""
        s, lv, dl = self.cfg.storage, self.cfg.live, self.cfg.delete
        now = self.p.now()
        if self.undeleted_bytes <= 0:
            self.undeleted_since = None
            return False
        if self.undeleted_since is None:
            self.undeleted_since = now
        low_space = self.last_free is not None and self.last_free < s.min_free_gb * 1024**3
        if not lv.reclaim_eject and not low_space:
            return False
        if now - self.last_eject < dl.min_interval_min * 60:
            return False
        force = low_space or self.undeleted_bytes >= lv.reclaim_gb * 1024**3
        if force and now - self.undeleted_since >= dl.max_wait_min * 60:
            return True  # max-wait override: the host never went quiet
        idle = self.p.image_idle_s()
        return idle is not None and idle >= dl.quiet_s

    def _archive_eject_due(self) -> bool:
        """One brief eject per arrival on the upload network, to move RecentClips into the archive before the
        car's ~1 hour buffer overwrites them. Quiet-gated and min-interval-gated until the deadline."""
        st, dl = self.cfg.storage, self.cfg.delete
        if st.archive_eject_after_min <= 0 or self._archive_done or self._arrival_at is None:
            return False
        if not self._archive_enabled():
            return False
        now = self.p.now()
        elapsed = now - self._arrival_at
        if elapsed < st.archive_eject_after_min * 60 or now < self._archive_retry_at:
            return False
        if self.battery_low() or self.low_battery_shutdown_due(True):
            return False
        # Only while the car is still parked on the upload network: never eject during a drive away.
        if not self.wifi_was_up:
            return False
        ssid = self.p.current_ssid()
        if not (ssid and ssid in self.cfg.upload_ssids()):
            return False
        forced = elapsed >= st.archive_eject_deadline_min * 60
        if not forced:
            if now - self.last_eject < dl.min_interval_min * 60:
                return False
            idle = self.p.image_idle_s()
            if idle is None or idle < dl.quiet_s:
                return False
        at = time.strftime("%H:%M", time.localtime(self._arrival_at))
        n = self._recent_clip_count()
        if n is None:
            self._archive_retry_at = now + 60
            return False
        if n == 0:
            log.get().info("archive eject: arrival at %s, nothing to keep", at)
            self._archive_done = True
            return False
        log.get().info("archive eject: arrival at %s, %d clips to keep%s", at, n, " (deadline, host not quiet)" if forced else "")
        return True

    def _recent_clip_count(self) -> int | None:
        """Read-only look at RecentClips (the live cycle mounts ro the same way while the gadget is up)."""
        try:
            mount = self.p.mount_ro()
            try:
                return archive.count_recent(mount)
            finally:
                self.p.unmount()
        except Exception as exc:
            log.get().warning("archive eject: cannot look at RecentClips: %s", exc)
            if self.p.is_mounted():
                self.p.unmount()
            return None

    def _detached_and_next(self) -> None:
        reason = self.detached_cycle(brief=False)
        for _ in range(10):  # after rebinding, the host needs a few seconds to enumerate again
            if self.power.car_power():
                break
            self.p.sleep(1)
        if reason == "car_back":
            self.set_state(RECORDING)
        elif self.power.car_power():
            self.set_state(RECORDING)
        else:
            self.set_state(ON_BATTERY_IDLE)
            self.last_idle_attempt = self.p.now()
            if (self._grace_over() and self.battery_low()) or self.low_battery_shutdown_due(False) or self.cfg.power.on_battery_idle == "poweroff":
                log.get().info("work done on battery (or battery low): powering off")
                self.p.poweroff()
                self.stopped = True
            else:
                if self.cfg.power.standby_wifi == "off":
                    log.get().info("work done on battery: standby (Wi-Fi off)")
                    self.p.wifi_block()
                else:
                    log.get().info("work done on battery: standby (Wi-Fi kept on, power.standby_wifi = on)")

    # -- LIVE_UPLOAD --------------------------------------------------------------
    def live_cycle(self) -> CycleStats | None:
        """Read-only upload while the car is attached. Never writes to the image."""
        client = self.network_ok()
        if client is None:
            return None
        self.set_state(LIVE_UPLOAD)
        log.RING.reset()
        stats = CycleStats()
        try:
            mount = self.p.mount_ro()
            try:
                events = scan(mount)
                self.last_free = self.p.free_bytes()
                self.undeleted_bytes = self._undeleted_bytes(events)
                stable = self.stability.update(events, self.p.now())
                log.get().info("live scan: %d events, %d stable", len(events), len(stable))
                up = Uploader(
                    client, self.db, self.cfg.server.chunk_mb * 1024 * 1024,
                    stop_check=self._live_stop, delete=False, record_invalid=False,
                )
                try:
                    stats = up.run(stable)
                    self._archive_thumbs(mount)
                    self._archive_online(client, mount, up, writable=False)
                except Interrupted as exc:
                    stats = up.stats
                    log.get().info("live cycle interrupted: %s", exc.reason)
                except CycleAbort as exc:
                    stats = up.stats
                    self._abort(exc)
                self.undeleted_bytes = self._undeleted_bytes(scan(mount))
            finally:
                self.p.unmount()
        except Exception as exc:
            log.get().error("live cycle failed: %s", exc)
            stats.errors += 1
            if self.p.is_mounted():
                self.p.unmount()
        finally:
            client.close()
        self.last_summary = "live: " + stats.summary()
        log.get().info(self.last_summary)
        self._finish_cycle_log()
        self.set_state(RECORDING)
        return stats

    def _live_stop(self) -> str | None:
        return None

    def _undeleted_bytes(self, events: list[ScanEvent]) -> int:
        total = 0
        for ev in events:
            for f in ev.files:
                rec = self.db.get(f.rel)
                if rec and rec.size == f.size and rec.mtime == f.mtime:
                    total += f.size
        return total

    def _maybe_fsck(self) -> None:
        """A full fsck of a 20 GB image takes ~6 min on a Zero W: only when it can matter."""
        st = self.cfg.storage
        t0 = self.p.now()
        if st.fsck == "never":
            return
        age = self.p.fsck_age_days()
        if st.fsck == "always":
            why = "fsck=always"
        elif self.p.fs_dirty():
            why = "dirty flag set"
        elif age is None:
            self.p.fsck_stamp()  # fresh image: nothing to check yet, start the clock
            log.get().info("fsck skipped (clean, first run)")
            return
        elif age >= st.fsck_every_days:
            why = f"last full fsck {age:.0f} days ago"
        else:
            log.get().info("fsck skipped (clean, last full check %.1f days ago)", age)
            return
        log.get().info("running fsck (%s)", why)
        try:
            self.p.fsck()
            self.p.fsck_stamp()
        except Exception as exc:
            log.get().warning("fsck failed (ignored): %s", exc)
        log.get().info("fsck took %.0fs", self.p.now() - t0)

    def _abort(self, exc: CycleAbort) -> None:
        log.get().warning("cycle aborted: %s (back off %ss)", exc.reason, exc.backoff_s)
        self.backoff_until = self.p.now() + exc.backoff_s

    # -- DETACHED_WORK --------------------------------------------------------------
    def detached_cycle(self, brief: bool = False) -> str:
        """Exclusive access: fsck, delete uploaded, upload remainder, purge, rebind.

        Returns done | car_back | low_battery | cap | aborted | brief.
        """
        started = self.p.now()
        log.RING.reset()
        stats = CycleStats()
        reason = "done"
        deadline = started + (BRIEF_MAX_S if brief else self.cfg.power.max_battery_min * 60)

        def stop_check() -> str | None:
            if not brief and self.power.car_power():
                return "car_back"
            if not brief and (self.battery_low() or self.low_battery_shutdown_due(False)):
                return "low_battery"
            if self.p.now() > deadline:
                return "cap"
            return None

        self.set_state(DETACHED_WORK)
        self.p.gadget_down()
        absent_from = self.p.now()
        try:
            if not brief:
                self._maybe_fsck()
            elif self.p.fs_dirty():
                log.get().info("brief eject: dirty flag set, running fsck first")
                try:
                    self.p.fsck()
                    self.p.fsck_stamp()
                except Exception as exc:
                    log.get().warning("fsck failed (ignored): %s", exc)
            mount = self.p.mount_rw()
            try:
                events = scan(mount, self.cfg.storage.upload_recent)
                stats.deleted += self._delete_known(events)
                events = scan(mount, self.cfg.storage.upload_recent)
                stats.deleted += self._archive_local(mount, stop_check, brief)
                client = None if brief else self._wait_network(stop_check)
                if client is not None:
                    up = Uploader(
                        client, self.db, self.cfg.server.chunk_mb * 1024 * 1024,
                        stop_check=stop_check, delete=True, record_invalid=True,
                    )
                    up.stats.deleted = stats.deleted
                    try:
                        stats = up.run(events)
                        self._archive_online(client, mount, up, writable=True)
                    except Interrupted as exc:
                        stats = up.stats
                        reason = exc.reason
                    except CycleAbort as exc:
                        stats = up.stats
                        reason = "aborted"
                        self._abort(exc)
                    finally:
                        client.close()
                elif not brief:
                    reason = stop_check() or "done"
                    log.get().info("no upload network; nothing uploaded")
                if not self.usb_mode:  # usb mode only ever unlinks what the server already has
                    stats.deleted += self._purge_low_space(mount)
                remaining = scan(mount, self.cfg.storage.upload_recent)
                self.pending_files = sum(len(e.upload_order()) for e in remaining)
                self.undeleted_bytes = 0
                self.last_free = self.p.free_bytes()
            finally:
                try:
                    os.sync()
                except OSError:  # pragma: no cover
                    pass
                self.p.unmount()
        except Exception as exc:
            log.get().error("detached cycle failed: %s", exc)
            stats.errors += 1
            reason = "aborted"
            if self.p.is_mounted():
                self.p.unmount()
        finally:
            self.p.gadget_up()
            self._stuck_since = None  # the link gets usb.stuck_after_s to enumerate after this rebind
        log.get().info("drive absent for %.1fs", self.p.now() - absent_from)
        self.last_summary = f"detached({'brief' if brief else 'full'}) {reason}: " + stats.summary()
        log.get().info(self.last_summary)
        self._finish_cycle_log()
        if brief:
            self.set_state(RECORDING)
            return "brief"
        if reason == "car_back":
            self.set_state(RECORDING)
        return reason

    def _delete_known(self, events: list[ScanEvent]) -> int:
        """Delete files recorded as uploaded (size+mtime unchanged) and junk files."""
        n = 0
        for ev in events:
            if ev.kind == "RecentClips" and not self.cfg.storage.upload_recent:
                continue
            for f in ev.files:
                rec = self.db.get(f.rel)
                if f.junk or (rec and rec.size == f.size and rec.mtime == f.mtime):
                    try:
                        os.unlink(f.abs)
                        n += 1
                    except OSError:
                        pass
            if ev.folder is not None and ev.kind != "RecentClips":
                try:
                    os.rmdir(ev.folder)
                except OSError:
                    pass
        return n

    # -- RecentClips archive ---------------------------------------------------------
    def _archive_enabled(self) -> bool:
        st = self.cfg.storage
        return st.archive_recent and not st.upload_recent

    def _archive_thumbs(self, mount: Path) -> None:
        """Missing thumbnails wherever the image is mounted (ro included); a few per cycle."""
        if not self._archive_enabled():
            return
        try:
            found = archive.reconcile(self.db, mount)
            made = archive.make_thumbnails(
                self.db, found, self._live_stop, limit=LIVE_THUMBS_MAX, lowprio=self.usb_mode)
            if made:
                log.get().info("archive: %d thumbnail(s)", made)
        except Exception as exc:
            log.get().error("archive thumbnails failed: %s", exc)

    def _archive_local(self, mount: Path, stop_check: Callable[[], str | None], brief: bool = False) -> int:
        """rw mount, gadget unbound: move RecentClips into the archive, refresh the index, retention, and (full
        cycle only: no ffmpeg in a brief eject) thumbnails. No settle delay: nothing writes to the image."""
        if not self._archive_enabled():
            return 0
        n = 0
        try:
            n += archive.delete_uploaded(mount, self.db)
            moved = archive.move_recent(mount)
            found = archive.reconcile(self.db, mount)
            self._archive_moved = moved
            if moved:
                log.get().info("archive: moved RecentClips into %d hour(s): %s", len(moved), ", ".join(moved))
            gone = archive.enforce_cap(mount, self.db, int(self.cfg.storage.archive_max_gb * 1024**3))
            n += len(gone)
            if self._arrival_at is not None and self.p.now() >= self._arrival_at:
                self._archive_done = True  # this eject archived what there was
            made = 0 if brief else archive.make_thumbnails(self.db, {h: c for h, c in found.items() if h not in gone}, stop_check)
            if made:
                log.get().info("archive: %d thumbnail(s)", made)
        except Exception as exc:  # the archive must never stop the Sentry/Saved upload
            log.get().error("archive step failed: %s", exc)
        return n

    def _archive_online(self, client: ApiClient, mount: Path, up: Uploader, writable: bool) -> None:
        """Report the index (+ thumbnails, hours still present) and upload the hours the owner asked for."""
        if not self._archive_enabled():
            return
        if not self.db.archive_all() and self.db.get_meta("archive_reported") != "1":
            return  # nothing archived yet: do not bother an older server
        try:
            requested = self._archive_report(client)
            todo = [
                k for k in requested
                if archive.HOUR_RE.match(k) and (row := self.db.archive_get(k)) is not None and not row.uploaded
            ]
            for ev in archive.requested_events(mount, self.db, todo):
                log.get().info("archive: uploading requested hour %s (%d files)", ev.name, len(ev.files))
                if up.sync_event(ev):
                    self.db.archive_mark([ev.name], "uploaded")
                    if writable:
                        archive.delete_hour(mount, self.db, ev.name)
                        up.stats.deleted += 1
        except (Interrupted, CycleAbort):
            raise
        except Exception as exc:
            log.get().error("archive sync failed: %s", exc)

    def _archive_report(self, client: ApiClient) -> list[str]:
        requested: list[str] = []
        for _ in range(25):
            body, keys = archive.report_body(self.db)
            r = client.archive(body)
            if r.status == 404:
                log.get().info("archive: server has no /api/v1/archive (older version); skipping")
                return []
            client._raise_common(r)
            if r.status != 200:
                log.get().warning("archive: report failed: HTTP %s", r.status)
                return []
            self.db.set_meta("archive_reported", "1")
            known = [k for k in r.body.get("known", []) if k in keys]
            self.db.archive_mark(known, "synced")
            req = r.body.get("request", [])
            requested = [k for k in req if isinstance(k, str)] if isinstance(req, list) else []
            if not known:
                break
        return requested

    def _wait_network(self, stop_check: Callable[[], str | None]) -> ApiClient | None:
        waited = 0.0
        while True:
            if stop_check():
                return None
            client = self.network_ok()
            if client is not None:
                return client
            if waited >= self.cfg.power.wifi_wait_s:
                return None
            self.p.sleep(2)
            waited += 2

    def _purge_low_space(self, mount: Path) -> int:
        """Delete oldest SentryClips events until free space is above the floor."""
        floor = int(self.cfg.storage.min_free_gb * 1024**3)
        if self.p.free_bytes() >= floor:
            return 0
        n = 0
        # The archived dashcam hours go first, oldest first: they are the least valuable footage.
        for hour in archive.purge_for_space(mount, self.db, self.p.free_bytes, floor):
            n += 1
            log.get().warning("DATA LOSS: free space low, deleted archived hour %s", hour)
        if self.p.free_bytes() >= floor:
            return n
        events = [e for e in scan(mount) if e.kind == "SentryClips"]
        for ev in sorted(events, key=lambda e: e.name):  # oldest first
            if self.p.free_bytes() >= floor:
                break
            log.get().warning("DATA LOSS: free space low, deleting un-uploaded event %s", ev.key)
            for f in ev.files:
                try:
                    os.unlink(f.abs)
                    n += 1
                except OSError:
                    pass
            if ev.folder is not None:
                try:
                    os.rmdir(ev.folder)
                except OSError:
                    pass
        return n

    # -- ON_BATTERY_IDLE --------------------------------------------------------------
    def _step_idle(self, car: bool) -> None:
        if car:
            self.p.wifi_unblock()
            self.set_state(RECORDING)
            return
        if self.battery_low():
            log.get().warning("battery low in idle: powering off")
            self.p.poweroff()
            self.stopped = True
            return
        now = self.p.now()
        arrived = self._wifi_arrived()
        if arrived or (self.pending_files and now - self.last_idle_attempt >= self.cfg.power.idle_retry_min * 60):
            if arrived:
                log.get().info("upload network connected: uploading now")
            self.last_idle_attempt = now
            self.p.wifi_unblock()
            self._detached_and_next()
            return
        self.p.sleep(IDLE_POLL_S)

    # -- one-shot (CLI) --------------------------------------------------------------
    def once(self, mode: str) -> str:
        if self.p.is_mounted():
            self.p.unmount()
        if mode == "live":
            stats = self.live_cycle()
            return self.last_summary if stats else "live: no upload network"
        reason = self.detached_cycle(brief=False)
        return self.last_summary or reason
