"""Power sensing: car presence = USB link (UDC), plus a stale-link detector; Vin is a hint only; battery from the ADC.

The Pi-UpTime UPS 2.0 has a TLA2024 (ADS1015-compatible) at I2C 0x48 (jumper dependent).
Bench-confirmed map: AIN0 = Vin, AIN1 = battery (+0.2 V), AIN2 = Vout, AIN3 = NTC.
"""

from __future__ import annotations

import fcntl
import os
import time
from typing import Callable, Protocol

from . import log
from .config import Config, UpsCfg
from .platform import Platform

I2C_SLAVE = 0x0703
REG_CONVERSION = 0x00
REG_CONFIG = 0x01
PGA_6V144 = 0b000  # +/-6.144 V full scale (the UPS 5 V rails read ~5 V and clip at 4.096)
FULL_SCALE_V = 6.144


class I2CDevice(Protocol):
    def write(self, data: bytes) -> None: ...
    def read(self, n: int) -> bytes: ...
    def close(self) -> None: ...


class LinuxI2C:
    def __init__(self, bus: int, address: int) -> None:
        self.fd = os.open(f"/dev/i2c-{bus}", os.O_RDWR)
        fcntl.ioctl(self.fd, I2C_SLAVE, address)

    def write(self, data: bytes) -> None:
        os.write(self.fd, data)

    def read(self, n: int) -> bytes:
        return os.read(self.fd, n)

    def close(self) -> None:
        os.close(self.fd)


def config_word(channel: int) -> int:
    """Single-shot start, MUX AINx-GND, PGA +/-6.144 V, 1600 SPS, comparator off."""
    return (1 << 15) | ((0b100 + channel) << 12) | (PGA_6V144 << 9) | (1 << 8) | (0b100 << 5) | 0b11


def raw_to_volts(raw16: int) -> float:
    """ADS1015: signed 16-bit register, 12-bit result left-aligned."""
    if raw16 & 0x8000:
        raw16 -= 0x10000
    return (raw16 >> 4) * FULL_SCALE_V / 2048.0


class Ads1015:
    def __init__(self, dev: I2CDevice, sleep: Callable[[float], None] = time.sleep) -> None:
        self.dev = dev
        self.sleep = sleep

    def read_volts(self, channel: int) -> float:
        word = config_word(channel)
        self.dev.write(bytes([REG_CONFIG, word >> 8, word & 0xFF]))
        for _ in range(20):
            self.sleep(0.002)
            self.dev.write(bytes([REG_CONFIG]))
            cfg = self.dev.read(2)
            if cfg[0] & 0x80:  # OS bit: conversion finished
                break
        self.dev.write(bytes([REG_CONVERSION]))
        data = self.dev.read(2)
        return raw_to_volts((data[0] << 8) | data[1])

    def read_all(self) -> list[float]:
        return [self.read_volts(c) for c in range(4)]


class PowerSource(Protocol):
    def car_power(self) -> bool: ...
    def vin_v(self) -> float | None: ...
    def car_vin_ok(self) -> bool | None: ...
    def battery_v(self) -> float | None: ...


PRESENT_STATES = ("configured", "suspended")  # a suspended host is still a connected host
ABSENT_STATES = ("not attached", "default", "powered", "addressed")


def ntc_temp_c(volts: float) -> float:
    """Vendor formula for the Pi-UpTime UPS 2.0 NTC on AIN3."""
    return (4.236 - volts) / 0.0408


class PowerMonitor:
    """"Car present" is decided by the USB link (UDC state) first; Vin is only a hint.

    The Pi Zero's dwc2 cannot sense VBUS loss, so after the car cuts USB power the UDC keeps reading
    "configured" for days. Vin (UPS input, AIN0) is NOT a reliable car signal either: it comes from a separate
    12 V adapter and can read 0 V or a flat ~3.4 V while the car is happily writing. So the only way to call a
    "configured" link dead is the stale-link rule: UDC configured AND no host write to the LUN's backing image for
    power.stale_link_idle_min AND (Vin below car_vin_min OR Vin unreadable). Recent host I/O always wins.
    Host I/O signal: mtime of the backing image (Platform.image_idle_s): f_mass_storage writes through the
    backing file, so every host write moves its mtime. Vin never detaches on its own; while the gadget is
    unbound after a stale detach it only speeds up re-attach detection.
    """

    def __init__(
        self,
        cfg: Config,
        platform: Platform,
        opener: Callable[[UpsCfg], I2CDevice] | None = None,
    ) -> None:
        self.cfg = cfg
        self.platform = platform
        self.opener = opener or (lambda u: LinuxI2C(u.bus, u.address))
        self._adc: Ads1015 | None = None
        self._last_err_log = -1e9
        self._vin_ok: bool | None = None
        self._vin_pending: tuple[bool, float] | None = None
        self._stale = False  # the link was declared stale and has not recovered yet

    def _adc_or_none(self) -> Ads1015 | None:
        if self.cfg.ups.driver == "none":
            return None
        if self._adc is None:
            try:
                self._adc = Ads1015(self.opener(self.cfg.ups))
            except OSError as exc:
                self._warn(f"cannot open I2C: {exc}")
                return None
        return self._adc

    def _warn(self, msg: str) -> None:
        now = self.platform.now()
        if now - self._last_err_log >= 60:
            self._last_err_log = now
            log.get().warning("power: %s", msg)

    def _raw(self, channel: int) -> float | None:
        adc = self._adc_or_none()
        if adc is None:
            return None
        try:
            return adc.read_volts(channel)
        except OSError as exc:
            self._adc = None
            self._warn(f"I2C error: {exc}")
            return None

    def vin_v(self) -> float | None:
        u = self.cfg.ups
        v = self._raw(u.vin_channel)
        return None if v is None else v * u.vin_scale

    def battery_v(self) -> float | None:
        u = self.cfg.ups
        v = self._raw(u.vbat_channel)
        return None if v is None else v * u.vbat_scale + u.vbat_offset_v

    def vout_v(self) -> float | None:
        u = self.cfg.ups
        v = self._raw(u.vout_channel)
        return None if v is None else v * u.vout_scale

    def temp_c(self) -> float | None:
        v = self._raw(self.cfg.ups.temp_channel)
        return None if v is None else ntc_temp_c(v)

    def telemetry(self) -> dict[str, float | None]:
        def r(x: float | None, n: int = 2) -> float | None:
            return None if x is None else round(x, n)

        return {
            "vin_v": r(self.vin_v()),
            "battery_v": r(self.battery_v()),
            "vout_v": r(self.vout_v()),
            "temp_c": r(self.temp_c(), 1),
        }

    def _vin_power_ok(self, vin: float, state: str) -> bool:
        """Debounced Vin >= power.car_vin_min, both directions; logs each change."""
        pw = self.cfg.power
        now = self.platform.now()
        raw = vin >= pw.car_vin_min
        if self._vin_ok is None:
            self._vin_ok = raw
            if not raw:
                log.get().info("car power absent at start (vin %.2f V, UDC %s)", vin, state)
            return raw
        if raw == self._vin_ok:
            self._vin_pending = None
            return raw
        if self._vin_pending is None or self._vin_pending[0] != raw:
            self._vin_pending = (raw, now)
        if now - self._vin_pending[1] >= pw.car_vin_debounce_s:
            self._vin_ok = raw
            self._vin_pending = None
            if raw:
                log.get().info("car power restored (vin %.2f V, UDC %s)", vin, state)
            elif state in ABSENT_STATES:
                log.get().info("car power lost (vin %.2f V, UDC %s)", vin, state)
            else:
                log.get().info("vin below car_vin_min (%.2f V, UDC %s): hint only, I/O decides", vin, state)
        return self._vin_ok

    def car_vin_ok(self) -> bool | None:
        """Debounced "Vin >= power.car_vin_min", independent of the USB link; None when Vin is unreadable."""
        vin = self.vin_v()
        if vin is None:
            return None
        return self._vin_power_ok(vin, self.platform.udc_state())

    def _link_stale(self, power_ok: bool | None, state: str) -> bool:
        """UDC present, but no host write for stale_link_idle_min and Vin low/unreadable. Recent I/O always wins."""
        limit = self.cfg.power.stale_link_idle_min * 60
        idle = self.platform.image_idle_s()
        if limit > 0 and idle is not None and idle >= limit and not power_ok:  # power_ok None = ADC unavailable
            if not self._stale:
                log.get().warning(
                    "USB link stale: UDC %s but no host I/O for %.0f min and Vin %s: treating the car as gone",
                    state, idle / 60, "unreadable" if power_ok is None else "low",
                )
            self._stale = True
            return True
        if self._stale:
            log.get().info("USB link no longer stale (host I/O or Vin back; UDC %s)", state)
            self._stale = False
        return False

    def car_power(self) -> bool:
        src = self.cfg.power.source
        if src == "ups":
            vin = self.vin_v()
            if vin is not None:
                return vin >= self.cfg.ups.vin_present_v
            self._warn("Vin unreadable, using the USB link")
        state = self.platform.udc_state()
        udc_present = state not in ABSENT_STATES  # configured, suspended, or unknown (never detach on a read error)
        if src == "auto":
            vin = self.vin_v()
            power_ok = None if vin is None else self._vin_power_ok(vin, state)
            if not self.platform.gadget_is_up():
                # Unbound: the UDC says nothing. After a stale detach, restored Vin hints that the car is back.
                if self._stale:
                    if power_ok:
                        self._stale = False
                        return True
                    return False
                return udc_present
            if not udc_present:
                self._stale = False
                return False
            return not self._link_stale(power_ok, state)
        return udc_present

    def probe(self) -> list[float] | None:
        adc = self._adc_or_none()
        if adc is None:
            return None
        return adc.read_all()


class FakePower:
    """Scripted power for tests and fake-root runs."""

    def __init__(self, car: bool = True, vbat: float | None = 4.0) -> None:
        self.car = car
        self.vbat = vbat
        self.car_fn: Callable[[], bool] | None = None
        self.vin_ok: bool | None = None  # car_vin_ok() override; None follows car_power()
        self.vbat_fn: Callable[[], float | None] | None = None

    def car_power(self) -> bool:
        return self.car_fn() if self.car_fn else self.car

    def vin_v(self) -> float | None:
        return 5.1 if self.car_vin_ok() else 0.0

    def car_vin_ok(self) -> bool | None:
        return self.car_power() if self.vin_ok is None else self.vin_ok

    def telemetry(self) -> dict:
        return {"vin_v": self.vin_v(), "battery_v": self.battery_v(), "vout_v": 5.0, "temp_c": 25.0}

    def battery_v(self) -> float | None:
        return self.vbat_fn() if self.vbat_fn else self.vbat
