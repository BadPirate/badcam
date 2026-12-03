"""USB link logging and the stuck-link detector (reset once, then alert)."""
import logging
from types import SimpleNamespace

from badcam.daemon import DETACHED_WORK, RECORDING


class PingSpy:
    def __init__(self):
        self.bodies = []

    def __call__(self, cfg):
        spy = self

        class C:
            def ping(self, body):
                spy.bodies.append(body)
                return SimpleNamespace(status=200, body={"accepting": True})

            def close(self):
                pass

        return C()


def stuck_env(env):
    """Car power present on Vin, but the car never enumerates the drive."""
    spy = PingSpy()
    env.daemon.client_factory = spy
    env.power.car = False
    env.power.vin_ok = True
    env.p.car_attached = False
    env.daemon.startup()
    return spy


def tick(env, seconds=5, n=1):
    for _ in range(n):
        env.p.t += seconds
        env.daemon._usb_watch()


def test_logs_each_link_change_with_speed_and_vin(env, caplog):
    env.power.vin_ok = True
    with caplog.at_level(logging.INFO):
        env.daemon._usb_watch()  # not attached (car_attached False below)
        env.p.car_attached = True
        env.daemon._usb_watch()
        env.daemon._usb_watch()  # no change: no line
        env.p.car_attached = False
        env.daemon._usb_watch()
    lines = [r.getMessage() for r in caplog.records if "usb link:" in r.getMessage()]
    assert lines == [
        "usb link: unknown -> configured (high-speed) vin=5.1V",
        "usb link: configured -> not attached (unknown) vin=5.1V",
    ]


def test_warns_on_full_speed_but_does_not_reset(env, caplog):
    env.p.speed = "full-speed"
    with caplog.at_level(logging.INFO):
        env.daemon._usb_watch()
    assert any(r.levelno == logging.WARNING and "full-speed" in r.getMessage() for r in caplog.records)
    tick(env, 100, 3)
    assert "gadget_reset" not in env.p.calls


def test_stuck_resets_once_then_alerts(env, caplog):
    spy = stuck_env(env)
    env.cfg.usb.stuck_after_s = 60
    with caplog.at_level(logging.INFO):
        env.daemon._usb_watch()
        tick(env, 30)
        assert "gadget_reset" not in env.p.calls
        tick(env, 31)
        assert env.p.calls.count("gadget_reset") == 1
        assert not env.daemon.usb_stuck
        tick(env, 30, 10)  # long wait: still only one reset
        assert env.p.calls.count("gadget_reset") == 1
        assert env.daemon.usb_stuck
    assert any("full controller reset" in r.getMessage() for r in caplog.records)
    assert any(r.levelno == logging.WARNING and "USB LINK STUCK" in r.getMessage() for r in caplog.records)
    assert spy.bodies and spy.bodies[-1]["usb_stuck"] is True
    # the link comes up: episode cleared, flag reported as false, and a new episode may reset again
    env.p.car_attached = True
    tick(env)
    assert not env.daemon.usb_stuck
    assert spy.bodies[-1]["usb_stuck"] is False
    env.p.car_attached = False
    tick(env, 5, 1)
    tick(env, 61)
    assert env.p.calls.count("gadget_reset") == 2


def test_alert_is_timed_from_the_reset(env):
    stuck_env(env)
    env.daemon._usb_watch()
    tick(env, 61)
    assert env.p.calls.count("gadget_reset") == 1
    tick(env, 59)
    assert not env.daemon.usb_stuck
    tick(env, 2)
    assert env.daemon.usb_stuck


def test_car_power_gone_clears_the_episode(env):
    stuck_env(env)
    env.daemon._usb_watch()
    tick(env, 61)
    tick(env, 61)
    assert env.daemon.usb_stuck
    env.power.vin_ok = False
    tick(env)
    assert not env.daemon.usb_stuck and env.daemon._stuck_since is None


def test_no_vin_no_action(env):
    stuck_env(env)
    env.power.vin_ok = None  # ADC unreadable
    env.daemon._usb_watch()
    tick(env, 100, 5)
    assert "gadget_reset" not in env.p.calls and not env.daemon.usb_stuck


def test_stuck_reset_false_alerts_without_reset(env):
    spy = stuck_env(env)
    env.cfg.usb.stuck_reset = False
    env.daemon._usb_watch()
    tick(env, 61)
    assert env.daemon.usb_stuck
    assert "gadget_reset" not in env.p.calls
    assert spy.bodies[-1]["usb_stuck"] is True


def test_no_action_while_detached_or_gadget_down(env):
    stuck_env(env)
    env.daemon._usb_watch()
    env.daemon.state = DETACHED_WORK
    tick(env, 100, 3)
    assert "gadget_reset" not in env.p.calls
    env.daemon.state = RECORDING
    env.p.gadget = False  # down on purpose
    tick(env, 100, 3)
    assert "gadget_reset" not in env.p.calls
    env.p.gadget = True
    tick(env, 10)  # the clock restarts after the rebind
    tick(env, 50)
    assert "gadget_reset" not in env.p.calls
    tick(env, 11)
    assert env.p.calls.count("gadget_reset") == 1


def test_detached_cycle_restarts_the_clock(env):
    stuck_env(env)
    env.daemon._usb_watch()
    tick(env, 50)
    env.daemon.detached_cycle(brief=True)
    tick(env, 30)  # 80 s since the first sighting, but only ~30 s since the rebind
    assert "gadget_reset" not in env.p.calls
    tick(env, 61)
    assert env.p.calls.count("gadget_reset") == 1


def test_failed_reset_is_not_retried(env):
    stuck_env(env)

    def boom():
        raise RuntimeError("no udc")

    env.p.gadget_reset = boom
    env.daemon._usb_watch()
    tick(env, 61)
    assert env.daemon._stuck_reset_done
    tick(env, 61)
    assert env.daemon.usb_stuck


def test_unsent_report_is_retried_until_the_network_is_there(env):
    spy = stuck_env(env)
    env.p.ssid = None
    env.daemon._usb_watch()
    tick(env, 61)
    tick(env, 61)
    assert env.daemon.usb_stuck and spy.bodies == []
    env.p.ssid = "HomeNet"
    tick(env, 61)
    assert spy.bodies[-1]["usb_stuck"] is True
    n = len(spy.bodies)
    tick(env, 61)
    assert len(spy.bodies) == n  # reported: no spam, repeats only every few minutes
