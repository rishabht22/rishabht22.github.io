"""Simulate the website's robot tasks in MuJoCo and record them for replay.

Each clip is a small lab cell: tables, Franka Panda arms on position servos
(menagerie gains, gravity compensated) and 5 cm blocks with free joints.
Motions are planned with damped least-squares IK along minimum-jerk paths and
tracked by the simulated actuators; what gets recorded is the simulated state,
not the plan. Grasps close the real fingers, then a weld keeps the block in hand.

These clips are illustrative. They are not results from any research project.

    python record.py            # all clips
    python record.py relay      # one clip

Output: <site>/assets/sim/<clip>.json, where <site> is $SITE (default test6;
SITE=test5 rebuilds the copies test5 shipped with, which has no handover).
"""
from __future__ import annotations

import json
import os
import sys
from dataclasses import dataclass, field
from typing import Callable, Iterator

import mujoco
import numpy as np

from panda import READY, ROOT, PandaIK, down, minjerk, panda_spec, rz

RATE = 600          # physics steps per second
FPS = 30            # recorded frames per second
STEP_PER_FRAME = RATE // FPS
TABLE_TOP = 0.76
CUBE = 0.025        # half size
OPEN, CLOSED = 255.0, 0.0
OUT = ROOT.parent / os.environ.get("SITE", "test6") / "assets" / "sim"

IK = PandaIK()


def quat_yaw(q: np.ndarray) -> float:
    w, x, y, z = q
    return float(np.arctan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z)))


def wrap(a: float) -> float:
    return (a + np.pi) % (2 * np.pi) - np.pi


def bezier(p0, c0, c1, p1, s):
    u = 1 - s
    return u ** 3 * p0 + 3 * u * u * s * c0 + 3 * u * s * s * c1 + s ** 3 * p1


@dataclass
class Table:
    pos: tuple            # centre of the top surface
    size: tuple           # half extents (box) or (radius, half thickness) for round
    round: bool = False


@dataclass
class Cell:
    name: str
    arms: list            # [(x, y, yaw)] bases on the table top
    tables: list
    cubes: list           # [(x, y, yaw)] resting on the table top
    seconds: float | None  # None: run until every job is done
    export: tuple = (0.0, None)   # (start, end) seconds of the exported window
    notes: str = ""
    marks: list = field(default_factory=list)  # [(x, y)] place targets drawn on the table
    sizes: list | None = None  # half extents per object; default: CUBE on every side
    lift: list | None = None   # per object start height above the table top (default: resting)

    def size(self, j: int) -> list:
        return list(self.sizes[j]) if self.sizes else [CUBE] * 3


class World:
    def __init__(self, cell: Cell):
        self.cell = cell
        spec = mujoco.MjSpec()
        spec.option.timestep = 1.0 / RATE
        spec.option.integrator = mujoco.mjtIntegrator.mjINT_IMPLICITFAST
        spec.option.noslip_iterations = 3
        wb = spec.worldbody
        wb.add_geom(type=mujoco.mjtGeom.mjGEOM_PLANE, size=[6, 6, 0.1])
        for t in cell.tables:
            if t.round:
                wb.add_geom(type=mujoco.mjtGeom.mjGEOM_CYLINDER, size=[t.size[0], t.size[1], 0],
                            pos=[t.pos[0], t.pos[1], t.pos[2] - t.size[1]])
            else:
                wb.add_geom(type=mujoco.mjtGeom.mjGEOM_BOX, size=list(t.size),
                            pos=[t.pos[0], t.pos[1], t.pos[2] - t.size[2]])
        for i, (x, y, yaw) in enumerate(cell.arms):
            frame = wb.add_frame(pos=[x, y, TABLE_TOP], quat=[np.cos(yaw / 2), 0, 0, np.sin(yaw / 2)])
            spec.attach(panda_spec(), prefix=f"a{i}/", frame=frame)
        for j, (x, y, yaw) in enumerate(cell.cubes):
            half = cell.size(j)
            z = TABLE_TOP + (cell.lift[j] if cell.lift else half[2])
            b = wb.add_body(name=f"cube{j}", pos=[x, y, z],
                            quat=[np.cos(yaw / 2), 0, 0, np.sin(yaw / 2)])
            b.add_freejoint()
            b.add_geom(type=mujoco.mjtGeom.mjGEOM_BOX, size=half, mass=0.08,
                       friction=[1.2, 0.01, 0.0002], condim=4)
        for i in range(len(cell.arms)):
            for j in range(len(cell.cubes)):
                e = spec.add_equality(name=f"w{i}_{j}")
                e.type = mujoco.mjtEq.mjEQ_WELD
                e.objtype = mujoco.mjtObj.mjOBJ_BODY
                e.name1, e.name2 = f"a{i}/hand", f"cube{j}"
                e.active = False
                e.solref = [0.01, 1]
        self.model = spec.compile()
        self.data = mujoco.MjData(self.model)
        m, d = self.model, self.data
        self.arms = [Arm(self, i, *a) for i, a in enumerate(cell.arms)]
        self.cube_q = [m.joint(m.body(f"cube{j}").jntadr[0]).qposadr[0] for j in range(len(cell.cubes))]
        for arm in self.arms:
            d.qpos[arm.qadr:arm.qadr + 7] = READY
            d.qpos[arm.qadr + 7:arm.qadr + 9] = 0.04
            arm.apply()
        mujoco.mj_forward(m, d)
        self.t = 0.0
        self.jobs: list[tuple[float, Arm, Callable[[], Iterator]]] = []

    # -- helpers used by tasks ------------------------------------------------
    def cube_pose(self, j: int) -> tuple[np.ndarray, float]:
        """Block centre and the yaw of one of its horizontal faces' normals."""
        a = self.cube_q[j]
        R = np.zeros(9)
        mujoco.mju_quat2Mat(R, self.data.qpos[a + 3:a + 7])
        R = R.reshape(3, 3)
        up = int(np.argmax(np.abs(R[2])))
        side = (up + 1) % 3
        return self.data.qpos[a:a + 3].copy(), float(np.arctan2(R[1, side], R[0, side]))

    def weld(self, arm: "Arm", j: int, on: bool) -> None:
        m, d = self.model, self.data
        k = m.equality(f"w{arm.i}_{j}").id
        if on:
            hb, cb = m.body(f"a{arm.i}/hand").id, m.body(f"cube{j}").id
            # Pose of the block in the hand frame, so switching on is seamless.
            hq, cq = d.xquat[hb], d.xquat[cb]
            hinv = np.zeros(4)
            mujoco.mju_negQuat(hinv, hq)
            rel_p = np.zeros(3)
            mujoco.mju_rotVecQuat(rel_p, d.xpos[cb] - d.xpos[hb], hinv)
            rel_q = np.zeros(4)
            mujoco.mju_mulQuat(rel_q, hinv, cq)
            m.eq_data[k, 0:3] = 0
            m.eq_data[k, 3:6] = rel_p
            m.eq_data[k, 6:10] = rel_q
            m.eq_data[k, 10] = 1
        d.eq_active[k] = 1 if on else 0

    def schedule(self, start: float, arm: "Arm", job: Callable[[], Iterator]) -> None:
        self.jobs.append((start, arm, job))

    # -- main loop --------------------------------------------------------------
    def run(self) -> dict:
        m, d, cell = self.model, self.data, self.cell
        steps = int(round(cell.seconds * RATE)) if cell.seconds else 10 ** 9
        pending = sorted(self.jobs, key=lambda j: j[0])
        frames = {"q": [[] for _ in self.arms], "tcp": [[] for _ in self.arms],
                  "obj": [[] for _ in cell.cubes], "active": [[] for _ in self.arms]}
        for step in range(steps):
            self.t = step / RATE
            if cell.seconds is None and not pending and all(a.job is None for a in self.arms) and step:
                break
            while pending and pending[0][0] <= self.t + 1e-9:
                _, arm, job = pending.pop(0)
                assert arm.job is None, f"arm {arm.i} busy at {self.t:.2f}s"
                arm.job = job()
            for arm in self.arms:
                arm.tick()
            if step % STEP_PER_FRAME == 0:
                for arm in self.arms:
                    frames["q"][arm.i].append(d.qpos[arm.qadr:arm.qadr + 9].copy())
                    frames["tcp"][arm.i].append(d.site_xpos[arm.site].copy())
                    frames["active"][arm.i].append(arm.job is not None)
                for j, a in enumerate(self.cube_q):
                    frames["obj"][j].append(d.qpos[a:a + 7].copy())
            mujoco.mj_step(m, d)
        return frames


class Arm:
    def __init__(self, world: World, i: int, x: float, y: float, yaw: float):
        self.w, self.i = world, i
        self.base = np.array([x, y, TABLE_TOP])
        self.yaw = yaw
        m = world.model
        self.qadr = m.joint(f"a{i}/joint1").qposadr[0]
        self.acts = [m.actuator(f"a{i}/actuator{k}").id for k in range(1, 9)]
        self.site = m.site(f"a{i}/tcp").id
        self.q = READY.copy()
        self.grip = OPEN
        self.job: Iterator | None = None
        self.held: int | None = None
        p, R = IK.fk(self.q)
        self.p = self.base + rz(yaw) @ p
        self.ryaw = wrap(yaw + np.arctan2(R[1, 0], R[0, 0]))

    def apply(self) -> None:
        d = self.w.data
        d.ctrl[self.acts[:7]] = self.q
        d.ctrl[self.acts[7]] = self.grip

    def tick(self) -> None:
        if self.job is not None:
            try:
                next(self.job)
            except StopIteration:
                self.job = None
        self.apply()

    # -- primitives (generators; one yield per physics step) -------------------
    def _solve(self, p: np.ndarray, yaw: float, iters: int = 10) -> None:
        local = rz(-self.yaw) @ (p - self.base)
        self.q = IK.solve(local, down(wrap(yaw - self.yaw)), self.q, iters=iters)

    def move(self, p1, yaw1: float, dur: float, lift: float = 0.0):
        p0, y0 = self.p.copy(), self.ryaw
        p1 = np.asarray(p1, float)
        dy = wrap(yaw1 - y0)
        c0 = p0 + np.array([0, 0, lift])
        c1 = p1 + np.array([0, 0, lift])
        n = max(1, int(round(dur * RATE)))
        for k in range(1, n + 1):
            s = minjerk(k / n)
            self._solve(bezier(p0, c0, c1, p1, s), y0 + dy * s)
            yield
        self.p, self.ryaw = p1, wrap(y0 + dy)

    def home(self, dur: float):
        q0 = self.q.copy()
        n = max(1, int(round(dur * RATE)))
        for k in range(1, n + 1):
            self.q = q0 + (READY - q0) * minjerk(k / n)
            yield
        p, R = IK.fk(self.q)
        self.p = self.base + rz(self.yaw) @ p
        self.ryaw = wrap(self.yaw + np.arctan2(R[1, 0], R[0, 0]))

    def wait(self, dur: float):
        for _ in range(int(round(dur * RATE))):
            yield

    def close(self, j: int):
        self.grip = CLOSED
        yield from self.wait(0.3)
        self.w.weld(self, j, True)
        self.held = j
        yield from self.wait(0.12)

    def open(self, width: float = OPEN, dur: float = 0.32):
        if self.held is not None:
            self.w.weld(self, self.held, False)
            self.held = None
        self.grip = width
        yield from self.wait(dur)

    def grasp_yaw(self, cube_yaw: float) -> float:
        """Cube yaw (mod 90 deg) closest to the hand's current yaw."""
        k = np.round((self.ryaw - cube_yaw) / (np.pi / 2))
        return wrap(cube_yaw + k * np.pi / 2)

    def pick(self, j: int, above: float = 0.16, t_reach: float = 1.4):
        p, cyaw = self.w.cube_pose(j)
        yaw = self.grasp_yaw(cyaw)
        top = np.array([p[0], p[1], p[2] + above])
        yield from self.move(top, yaw, t_reach, lift=0.05)
        yield from self.move(p + [0, 0, 0.004], yaw, 0.75)
        yield from self.close(j)
        yield from self.move(top, yaw, 0.65)

    def place(self, xy, z: float, yaw: float, above: float = 0.16, t_reach: float = 1.4):
        target = np.array([xy[0], xy[1], z + 0.002])
        top = target + [0, 0, above]
        yield from self.move(top, yaw, t_reach, lift=0.1)
        yield from self.move(target, yaw, 0.75)
        yield from self.open()
        yield from self.move(top, yaw, 0.6)


def z_on_table(level: int = 0) -> float:
    return TABLE_TOP + CUBE + level * 2 * CUBE


# -- clips -----------------------------------------------------------------------

def solo() -> World:
    """One arm shuttling a block between two marked spots."""
    a, b = (0.52, -0.2), (0.52, 0.2)
    cell = Cell("solo", arms=[(0, 0, 0)],
                tables=[Table((0.32, 0, TABLE_TOP), (0.56, 0.46, 0.02))],
                cubes=[(a[0], a[1], 0)], seconds=None, marks=[a, b],
                notes="Pick and place between two marked spots.")
    w = World(cell)
    arm = w.arms[0]

    def job():
        yield from arm.wait(0.3)
        for dst in (b, a):
            yield from arm.pick(0)
            yield from arm.place(dst, z_on_table(), arm.ryaw)
            yield from arm.home(1.4)
            yield from arm.wait(0.5)
    w.schedule(0, arm, job)
    return w


def relay() -> World:
    """Three arms around a round table pass two blocks along a ring of spots."""
    R_ARM, R_SPOT, T = 0.62, 0.30, 9.0
    arms, spots = [], []
    for k in range(3):
        th = np.radians(90 + 120 * k)
        arms.append((R_ARM * np.cos(th), R_ARM * np.sin(th), wrap(th + np.pi)))
        ph = np.radians(150 + 120 * k)
        spots.append((R_SPOT * np.cos(ph), R_SPOT * np.sin(ph)))
    # Spot k sits between arm k and arm k+1. Arm k moves spot k-1 -> spot k.
    cubes = [(spots[1][0], spots[1][1], np.radians(150 + 120)),
             (spots[2][0], spots[2][1], np.radians(150 + 240))]
    cell = Cell("relay", arms=arms, cubes=cubes,
                tables=[Table((0, 0, TABLE_TOP), (0.82, 0.02), round=True)],
                seconds=3 * T, export=(T, 3 * T), marks=spots,
                notes="Each arm hands a block on to the next spot; two blocks, three spots.")
    w = World(cell)

    def make(arm: Arm, src: int, dst: int):
        def job():
            j = min(range(2), key=lambda c: np.linalg.norm(w.cube_pose(c)[0][:2] - spots[src]))
            yield from arm.pick(j, t_reach=1.3)
            ph = np.radians(150 + 120 * dst)
            yield from arm.place(spots[dst], z_on_table(), arm.grasp_yaw(ph), t_reach=1.3)
            yield from arm.home(1.25)
        return job

    order = [0, 2, 1]  # spot 0 starts empty, so arm 0 goes first, then 2, then 1
    for period in range(3):
        for slot, k in enumerate(order):
            w.schedule(period * T + slot * T / 3, w.arms[k], make(w.arms[k], (k - 1) % 3, k))
    return w


def recover() -> World:
    """Stack three blocks; the last one slips, the arm finds it and tries again."""
    pa, pb, pc = (0.5, -0.24), (0.58, 0.0), (0.5, 0.24)
    cell = Cell("recover", arms=[(0, 0, 0)],
                tables=[Table((0.32, 0, TABLE_TOP), (0.56, 0.46, 0.02))],
                cubes=[(pa[0], pa[1], 0), (pb[0], pb[1], 0), (pc[0], pc[1], 0)],
                seconds=None, marks=[pa, pb, pc],
                notes="Stack, slip, re-locate the block from the simulated state, regrasp, finish, reset.")
    w = World(cell)
    arm = w.arms[0]
    events = []

    def job():
        yield from arm.wait(0.3)
        # 1. block 1 onto block 0
        yield from arm.pick(1)
        yield from arm.place(pa, z_on_table(1), arm.ryaw)
        # 2. block 2 toward the stack; it slips out on the way
        yield from arm.pick(2)
        over = np.array([pa[0], pa[1], z_on_table(2) + 0.16])
        steps = int(1.4 * RATE)
        for k, _ in enumerate(arm.move(over, arm.ryaw, 1.4, lift=0.08)):
            if k == int(steps * 0.47):
                events.append({"t": round(w.t, 2), "type": "slip"})
                arm.w.weld(arm, 2, False)
                arm.held, arm.grip = None, 150
            yield
        yield from arm.wait(0.7)
        # 3. re-locate from the simulated state and try again
        events.append({"t": round(w.t, 2), "type": "relocate"})
        yield from arm.open()
        yield from arm.pick(2)
        events.append({"t": round(w.t, 2), "type": "regrasp"})
        yield from arm.place(pa, z_on_table(2), arm.grasp_yaw(0))
        yield from arm.home(1.3)
        yield from arm.wait(1.2)
        # 4. reset so the clip loops
        yield from arm.pick(2)
        yield from arm.place(pc, z_on_table(), arm.grasp_yaw(0))
        yield from arm.pick(1)
        yield from arm.place(pb, z_on_table(), arm.grasp_yaw(0))
        yield from arm.home(1.4)
        events.append({"t": round(w.t, 2), "type": "done"})
    w.schedule(0, arm, job)
    w.events = events
    return w


def handover() -> World:
    """Two arms facing each other pass a bar back and forth in mid-air.

    Each arm only ever holds its own end of the bar from above, so both keep
    the usual top-down grasp. The receiving arm closes first, then the giving
    arm lets go, so the bar is never free."""
    BASE, G = 0.62, 0.085            # arm bases at x = -BASE / +BASE; grasp G from the bar centre
    half = [0.12, 0.02, 0.02]
    H = np.array([0.0, 0.0, TABLE_TOP + 0.40])   # bar centre at the hand-off
    x = np.array([1.0, 0.0, 0.0])
    # Start: the left arm at its ready pose, holding the bar's left end.
    p_ready, _ = IK.fk(READY)
    tcp_a = np.array([-BASE + p_ready[0], 0.0, TABLE_TOP + p_ready[2]])
    start = tcp_a + G * x
    cell = Cell("handover", arms=[(-BASE, 0, 0), (BASE, 0, np.pi)], tables=[],
                cubes=[(start[0], start[1], 0)], sizes=[half], lift=[start[2] - TABLE_TOP],
                seconds=None,
                notes="Two arms pass a bar back and forth. The receiver closes before the giver opens.")
    w = World(cell)
    A, B = w.arms
    m, d = w.model, w.data
    # Hold the bar from the first step: fingers closed on it, weld on.
    for arm in (A,):
        d.qpos[arm.qadr + 7:arm.qadr + 9] = half[1]
        arm.grip = CLOSED
        arm.apply()
    mujoco.mj_forward(m, d)
    w.weld(A, 0, True)
    A.held = 0

    def bar_yaw(arm: Arm) -> float:
        # Fingers must close across the bar (world y), so the hand yaw is 0 or pi.
        return min((0.0, np.pi), key=lambda y: abs(wrap(arm.ryaw - y)))

    def give(giver: Arm, taker: Arm, sign: float):
        """giver holds the bar end at centre - sign*G; taker grabs centre + sign*G."""
        def giver_job():
            yaw = bar_yaw(giver)
            yield from giver.wait(0.4)
            yield from giver.move(H - sign * G * x, yaw, 1.8, lift=0.05)      # 0.4 -> 2.2
            yield from giver.wait(1.25)                                         # taker closes by 3.42
            yield from giver.open(dur=0.32)                                     # -> 3.77
            yield from giver.move(H - sign * (G + 0.10) * x + [0, 0, 0.12], yaw, 0.7)
            yield from giver.home(1.4)

        def taker_job():
            yaw = bar_yaw(taker)
            grab = H + sign * G * x
            yield from taker.wait(1.0)
            yield from taker.move(grab + [0, 0, 0.10], yaw, 1.4, lift=0.02)    # 1.0 -> 2.4
            yield from taker.move(grab, yaw, 0.6)                               # -> 3.0
            yield from taker.close(0)                                           # -> 3.42
            yield from taker.wait(0.45)                                         # giver lets go
            # Swing the bar out to the taker's side and settle at its ready pose.
            p, _ = IK.fk(READY)
            side = np.array([sign * (BASE - p[0]), 0.0, TABLE_TOP + p[2]])
            yield from taker.move(side, yaw, 1.8, lift=0.08)
            yield from taker.home(0.8)
            yield from taker.wait(0.6)
        return giver_job, taker_job

    T = 7.8
    g, t = give(A, B, 1.0)
    w.schedule(0.0, A, g)
    w.schedule(0.0, B, t)
    g, t = give(B, A, -1.0)
    w.schedule(T, B, g)
    w.schedule(T, A, t)
    return w


CLIPS = {"solo": solo, "relay": relay, "recover": recover, "handover": handover}


def export(world: World, frames: dict) -> None:
    cell = world.cell
    f0 = int(round(cell.export[0] * FPS))
    f1 = None if cell.export[1] is None else int(round(cell.export[1] * FPS))
    cut = lambda a: np.asarray(a)[f0:f1]
    q = [cut(a) for a in frames["q"]]
    obj = [cut(a) for a in frames["obj"]]
    tcp = [cut(a) for a in frames["tcp"]]
    act = [cut(a) for a in frames["active"]]
    n = len(q[0])
    # Seam check: how far apart are the first and last frames?
    seam_q = max(float(np.abs(a[0] - a[-1]).max()) for a in q)
    seam_o = max(float(np.abs(o[0, :3] - o[-1, :3]).max()) for o in obj)
    # Spans where each arm is moving: [first, last] frame indices.
    spans = []
    for a in act:
        s, cur = [], None
        for k, v in enumerate(a):
            if v and cur is None:
                cur = k
            if not v and cur is not None:
                s.append([cur, k - 1]); cur = None
        if cur is not None:
            s.append([cur, n - 1])
        spans.append(s)
    out = {
        "name": cell.name,
        "illustrative": True,
        "about": cell.notes,
        "source": f"Simulated in MuJoCo {mujoco.__version__} with the MuJoCo Menagerie Franka Panda.",
        "fps": FPS,
        "frames": n,
        "tableTop": TABLE_TOP,
        "cube": CUBE,
        "sizes": [cell.size(j) for j in range(len(cell.cubes))],
        "arms": [{"base": [round(x, 4), round(y, 4), TABLE_TOP], "yaw": round(yaw, 5)}
                 for x, y, yaw in cell.arms],
        "tables": [{"pos": list(t.pos), "size": list(t.size), "round": t.round} for t in cell.tables],
        "marks": [[round(x, 4), round(y, 4)] for x, y in cell.marks],
        "q": [np.round(a, 4).ravel().tolist() for a in q],
        "tcp": [np.round(a, 4).ravel().tolist() for a in tcp],
        "obj": [np.round(o, 4).ravel().tolist() for o in obj],
        "moves": spans,
        "events": getattr(world, "events", []),
        "seam": {"joint_rad": round(seam_q, 5), "object_m": round(seam_o, 5)},
    }
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / f"{cell.name}.json"
    path.write_text(json.dumps(out, separators=(",", ":")))
    print(f"{cell.name}: {n} frames, seam {seam_q:.4f} rad / {seam_o * 1000:.1f} mm, "
          f"{path.stat().st_size / 1024:.0f} KB")


if __name__ == "__main__":
    names = sys.argv[1:] or list(CLIPS)
    for name in names:
        world = CLIPS[name]()
        frames = world.run()
        export(world, frames)
