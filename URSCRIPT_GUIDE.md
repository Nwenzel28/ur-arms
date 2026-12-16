# UR3e Web Pendant — `.urscript` Language Guide

This project uses standard **URScript** with a small set of built-in pendant helpers so programs stay concise, readable, and easy for both humans and AI agents to edit.

Save programs as `.urscript` (or `.script`) files on your computer. The **Program** tab's **Auto-Reload** option watches for external edits on disk, and **Compiled URScript** expands any pendant helpers into full robot-ready URScript before sending to Port `30002`.

---

## 1. Motion Defaults & Poses

Define motion defaults and named poses at the top of your file:

```python
JOINT_SPEED  = 1.05   # rad/s
JOINT_ACCEL  = 1.40   # rad/s^2
LINEAR_SPEED = 0.25   # m/s
LINEAR_ACCEL = 1.20   # m/s^2
BLEND_RADIUS = 0.000  # m

# Joint poses: [base, shoulder, elbow, wrist1, wrist2, wrist3] in radians
HOME_J = [0.0000, -1.5708, 0.0000, -1.5708, -1.5708, 0.0000]

# Cartesian poses: p[x, y, z, rx, ry, rz] in metres & axis-angle radians
HOME_C = p[-0.2571, -0.1310, 0.6940, -1.2092, -1.2092, 1.2092]
```

> Tip: Use the **Robot State** tab to jog/freedrive the arm and click **+ Insert Pose into Program** to generate `NAME_J` and `NAME_C` automatically.

---

## 2. Motion Commands

- `movej(pose, a=JOINT_ACCEL, v=JOINT_SPEED, r=BLEND_RADIUS)` — Joint-space move (accepts `NAME_J`, `[...]`, or `p[...]`).
- `movel(pose, a=LINEAR_ACCEL, v=LINEAR_SPEED, r=BLEND_RADIUS)` — Linear TCP move (accepts `NAME_C` or `p[...]`).
- `movec(via_pose, to_pose, a=LINEAR_ACCEL, v=LINEAR_SPEED)` — Circular arc through `via_pose` to `to_pose`.
- `guarded_move(speed_mps=0.02, retract_mm=0.0)` — Moves down in `-Z` until `tool_contact()` triggers, then halts and retracts.

---

## 3. Robotiq 2F-85 Gripper Helpers

- `activate_gripper()` — Activates the Robotiq 2F-85 over socket `127.0.0.1:63352`.
- `open_gripper()` — Opens gripper (`POS 0`).
- `close_gripper()` — Closes gripper (`POS 255`).
- `pos = read_gripper()` — Reads current gripper position (`0` = open to `255` = closed).

---

## 4. Flow Control & Utilities

URScript blocks end with `end`:

```python
count = 0
while (count < 3):
    movej(HOME_J, a=JOINT_ACCEL, v=JOINT_SPEED)
    open_gripper()
    movel(PICK_C, a=LINEAR_ACCEL, v=LINEAR_SPEED)
    close_gripper()
    sleep(0.3)

    part_size = read_gripper()
    if (part_size < 10):
        popup("Missed part — check fixture")
        halt
    end

    count = count + 1
    textmsg("Completed cycle")
end
```

Supported utilities:
- `sleep(seconds)`
- `textmsg("message")` — Logs to pendant console and controller log.
- `popup("message")` — Pauses execution and shows an operator modal until **Continue** is clicked.
- `set_digital_out(port, True | False)`
- `set_tcp(p[x, y, z, rx, ry, rz])`
- `set_payload(mass_kg, [cx, cy, cz])`
- `halt`, `break`, `continue`, `def my_fn(): ... end`, `thread my_thread(): ... end`, `run my_thread()`
