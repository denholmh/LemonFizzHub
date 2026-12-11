"""Roster drafting with Google OR-Tools CP-SAT.

The engine gets a self-contained problem from the API: one shop's open days in a date range,
the people who may work there, when each of them can work, and each business's fair share of
hours for the range. It chooses shift times inside opening hours and who works them, and
reports what it couldn't cover. It never reads the database.

Times are minutes after local midnight on each date. Hard rules (never broken):

- a person only works inside their availability, never overlapping a shift they already have
  anywhere, and at most `maxShiftsPerDay` shifts a day (counting shifts they already have);
- shift lengths stay within the admin's limits, or the person's own where a rule sets them;
- personal rules: most shifts and hours a week, and clear days between shifts (counting shifts
  they already have, at any shop);
- no more people on at once than the staffing level.

Everything else is weighted in the objective, in this order: covering the opening hours,
then keeping every business close to its target (shortfalls spread in proportion, so nobody
lands far from the rest), then people's preferences (days they'd rather not or like to work,
times they'd rather not start before or finish after, the hours they'd like each week), then staying close to the last draft of
these dates (`previous`: the same people on the same days, ideally at the same times), then
fewer, longer shifts. Preferences mostly decide who works which day: swapping days between people
costs no fairness at all. Staying close to the last draft means drafting again after a small change
(a new rule, a locked shift) moves only what has to move.
"""

from __future__ import annotations

import threading
import time
from dataclasses import dataclass, field
from datetime import date as Date
from typing import Any, Callable

from ortools.sat.python import cp_model

# Objective weights per minute. Coverage dominates; fairness tiers grow so that the solver
# shares a shortfall out in proportion instead of letting one business absorb it.
GAP_WEIGHT = 1000
# (up to this share of the target, weight per minute); None = the rest.
UNDER_TIERS = ((0.10, 1), (0.25, 3), (0.50, 6), (None, 10))
OVER_TIERS = ((0.10, 2), (0.25, 4), (0.50, 6), (1.00, 8), (2.00, 11), (None, 14))
NO_TARGET_WEIGHT = 15
SHIFT_WEIGHT = 1
# Preferences, per minute: a day they'd rather not work, time before or after their preferred
# hours, and a small pull towards days they like. Well below coverage; about the first fairness tier.
AVOID_WEIGHT = 2
SOFT_TIME_WEIGHT = 2
PREFER_WEIGHT = 1
# The hours someone would like a week, per minute above or below. Above counts a little more:
# they asked for no more than that. Like the other preferences, it mostly decides which of a
# business's people work, which costs the business nothing.
PREFER_HOURS_OVER_WEIGHT = 2
PREFER_HOURS_UNDER_WEIGHT = 1
# Per shift, not per minute: someone kept on the same day as the last draft, and a little more at
# the same times. Far below a preference on a 4-hour shift (480), about 30 minutes of fairness.
STABLE_WEIGHT = 30
STABLE_EXACT_WEIGHT = 10


@dataclass(frozen=True)
class Candidate:
    date: str
    start: int
    end: int

    @property
    def minutes(self) -> int:
        return self.end - self.start


@dataclass
class Day:
    date: str
    opens: int
    closes: int
    staff: int
    kept: list[tuple[int, int]] = field(default_factory=list)


def _overlaps(a: tuple[int, int], b: tuple[int, int]) -> bool:
    return a[0] < b[1] and b[0] < a[1]


def _inside(c: tuple[int, int], window: tuple[int, int]) -> bool:
    return window[0] <= c[0] and c[1] <= window[1]


def candidate_shifts(day: Day, step: int, min_len: int, max_len: int) -> list[Candidate]:
    """Every shift the engine may create on a day: starts and ends on the step (or at opening
    and closing), lasting between the limits. A day shorter than the minimum is one shift."""
    length = day.closes - day.opens
    if length <= 0:
        return []
    if length < min_len:
        return [Candidate(day.date, day.opens, day.closes)]
    first = -(-day.opens // step) * step
    marks = sorted({day.opens, day.closes, *range(first, day.closes, step)})
    marks = [m for m in marks if day.opens <= m <= day.closes]
    out = []
    for i, start in enumerate(marks):
        for end in marks[i + 1 :]:
            if end - start > max_len:
                break
            if end - start >= min_len:
                out.append(Candidate(day.date, start, end))
    return out


def _length_ok(c: Candidate, day: Day, lo: int, hi: int) -> bool:
    """Within a person's lengths; a day shorter than their shortest can be one whole shift."""
    if c.minutes > hi:
        return False
    return c.minutes >= lo or (c.start == day.opens and c.end == day.closes)


def _days_apart(a: str, b: str) -> int:
    return abs((Date.fromisoformat(a) - Date.fromisoformat(b)).days)


def _segments(day: Day, candidates: list[Candidate]) -> list[tuple[int, int]]:
    """Opening hours cut at every boundary any shift could have, for counting cover."""
    points = {day.opens, day.closes}
    for c in candidates:
        points.update((c.start, c.end))
    for s, e in day.kept:
        points.update((max(day.opens, min(s, day.closes)), max(day.opens, min(e, day.closes))))
    marks = sorted(p for p in points if day.opens <= p <= day.closes)
    return [(a, b) for a, b in zip(marks, marks[1:]) if b > a]


def solve(
    problem: dict[str, Any],
    on_progress: Callable[[dict[str, Any]], None] | None = None,
    stop: threading.Event | None = None,
) -> dict[str, Any]:
    """Drafts the roster. `on_progress` hears how the search is going about once a second; setting
    `stop` ends the search early and keeps the best draft so far (`stopped` in the result)."""
    began = time.monotonic()
    step = int(problem.get("stepMinutes", 30))
    min_len = int(problem.get("minShiftMinutes", 180))
    max_len = int(problem.get("maxShiftMinutes", 270))
    per_day = int(problem.get("maxShiftsPerDay", 1))
    if not (0 < step <= min_len <= max_len):
        raise ValueError("Shift lengths must be positive, with the minimum no more than the maximum")

    days = [
        Day(
            date=d["date"],
            opens=int(d["opens"]),
            closes=int(d["closes"]),
            staff=max(0, int(d.get("staff", 1))),
            kept=[(int(k["start"]), int(k["end"])) for k in d.get("kept", [])],
        )
        for d in problem.get("days", [])
    ]
    people = problem.get("people", [])
    businesses = {b["id"]: b for b in problem.get("businesses", [])}
    previous = problem.get("previous", [])
    previous_days = {(a["person"], a["date"]) for a in previous}
    previous_exact = {(a["person"], a["date"], int(a["start"]), int(a["end"])) for a in previous}

    model = cp_model.CpModel()

    # Each person's shift lengths: the admin's, unless a personal rule says otherwise. A personal
    # longest below the admin's shortest brings their shortest down with it.
    def bounds(p: dict[str, Any]) -> tuple[int, int]:
        hi = int(p.get("maxShiftMinutes", max_len))
        lo = int(p.get("minShiftMinutes", min(min_len, hi)))
        return lo, max(lo, hi)

    lengths = {(min_len, max_len)} | {bounds(p) for p in people}
    candidates = {
        d.date: sorted(
            {c for lo, hi in lengths for c in candidate_shifts(d, step, lo, hi)},
            key=lambda c: (c.start, c.end),
        )
        for d in days
    }

    # x[(person, candidate)] = 1 if that person works that shift.
    x: dict[tuple[str, Candidate], cp_model.IntVar] = {}
    on_date: dict[str, list[tuple[str, Candidate, cp_model.IntVar]]] = {d.date: [] for d in days}
    capacity: dict[str, int] = {}
    soft_terms = []
    for p in people:
        pid = p["id"]
        lo, hi = bounds(p)
        avoid = set(p.get("avoidDates", []))
        prefer = set(p.get("preferDates", []))
        soft_start = p.get("softStart")
        soft_finish = p.get("softFinish")
        rest = int(p.get("restDays", 0))
        elsewhere = list(p.get("busyDates", []))
        per_date: dict[str, list[tuple[Candidate, cp_model.IntVar]]] = {}
        best_on: dict[str, int] = {}
        for d in days:
            info = p.get("days", {}).get(d.date)
            if not info:
                continue
            room = per_day - int(info.get("booked", 0))
            if room <= 0:
                continue
            # Too close to a shift they already have, here or at another shop.
            if rest and any(b != d.date and _days_apart(b, d.date) <= rest for b in elsewhere):
                continue
            windows = [tuple(w) for w in info.get("windows", [])]
            busy = [tuple(b) for b in info.get("busy", [])]
            chosen = []
            best = 0
            for c in candidates[d.date]:
                span = (c.start, c.end)
                if not _length_ok(c, d, lo, hi):
                    continue
                if not any(_inside(span, w) for w in windows):
                    continue
                if any(_overlaps(span, b) for b in busy):
                    continue
                v = model.new_bool_var(f"x_{pid}_{c.date}_{c.start}_{c.end}")
                x[(pid, c)] = v
                cost = _preference_cost(c, avoid, prefer, soft_start, soft_finish)
                if (pid, c.date) in previous_days:
                    cost -= STABLE_WEIGHT
                    if (pid, c.date, c.start, c.end) in previous_exact:
                        cost -= STABLE_EXACT_WEIGHT
                        model.add_hint(v, 1)
                if cost:
                    soft_terms.append(cost * v)
                on_date[d.date].append((pid, c, v))
                per_date.setdefault(d.date, []).append((c, v))
                chosen.append(v)
                best = max(best, c.minutes)
            if chosen:
                best_on[d.date] = min(best * room, sum(w[1] - w[0] for w in windows))
            if len(chosen) > room:
                model.add(sum(chosen) <= room)

        # Clear days between the shifts drafted now.
        if rest:
            dates = sorted(per_date)
            for i, first in enumerate(dates):
                close = [v for later in dates[i:] if _days_apart(first, later) <= rest for _, v in per_date[later]]
                if len(close) > 1:
                    model.add(sum(close) <= 1)

        # Weekly limits, already less what they have booked that week.
        capacity[pid] = sum(best_on.values())
        for wi, week in enumerate(p.get("weeks", [])):
            in_week = [(c, v) for ds in week.get("dates", []) for c, v in per_date.get(ds, [])]
            week_best = sum(best_on.get(ds, 0) for ds in week.get("dates", []))
            cap = week_best
            if "maxShifts" in week:
                most = max(0, int(week["maxShifts"]))
                if in_week:
                    model.add(sum(v for _, v in in_week) <= most)
                cap = min(cap, most * hi)
            if "maxMinutes" in week:
                most = max(0, int(week["maxMinutes"]))
                if in_week:
                    model.add(sum(c.minutes * v for c, v in in_week) <= most)
                cap = min(cap, most)
            capacity[pid] -= week_best - cap
            # The hours they'd like this week (already less what they have): near it is best.
            if "preferMinutes" in week and in_week:
                want = max(0, int(week["preferMinutes"]))
                worked = sum(c.minutes * v for c, v in in_week)
                above = model.new_int_var(0, sum(c.minutes for c, _ in in_week), f"pref_above_{pid}_{wi}")
                below = model.new_int_var(0, want, f"pref_below_{pid}_{wi}")
                model.add(worked + below - above == want)
                soft_terms.append(PREFER_HOURS_OVER_WEIGHT * above)
                soft_terms.append(PREFER_HOURS_UNDER_WEIGHT * below)

    # Cover: never more than the staffing level; shortfalls are gaps, heavily penalised.
    gap_terms = []
    gap_vars: list[tuple[Day, tuple[int, int], cp_model.IntVar]] = []
    for d in days:
        for seg in _segments(d, candidates[d.date]):
            kept = sum(1 for k in d.kept if _overlaps(k, seg))
            room = max(0, d.staff - kept)
            here = [(pid, v) for pid, c, v in on_date[d.date] if _overlaps((c.start, c.end), seg)]
            covering = [v for _, v in here]
            if covering:
                model.add(sum(covering) <= room)
            # Nobody is in two places at once, even when allowed several shifts a day.
            if per_day > 1:
                by_person: dict[str, list[cp_model.IntVar]] = {}
                for pid, v in here:
                    by_person.setdefault(pid, []).append(v)
                for vs in by_person.values():
                    if len(vs) > 1:
                        model.add(sum(vs) <= 1)
            if room == 0:
                continue
            gap = model.new_int_var(0, room, f"gap_{d.date}_{seg[0]}")
            if covering:
                model.add(gap >= room - sum(covering))
            else:
                model.add(gap == room)
            gap_vars.append((d, seg, gap))
            gap_terms.append(GAP_WEIGHT * (seg[1] - seg[0]) * gap)

    # Fairness: each business's hours against its target for the range.
    business_of = {p["id"]: p.get("business") for p in people}
    longest = max(hi for _, hi in lengths)
    horizon = sum(longest * per_day for _ in days) or 1
    fair_terms = []
    for bid in {b for b in business_of.values() if b} | set(businesses):
        mine = [c.minutes * v for (pid, c), v in x.items() if business_of.get(pid) == bid]
        total = sum(mine) if mine else 0
        target = int(round(businesses.get(bid, {}).get("targetMinutes", 0)))
        if target <= 0:
            if mine:
                fair_terms.append(NO_TARGET_WEIGHT * total)
            continue
        bound = horizon * max(1, len(people))
        under = model.new_int_var(0, target, f"under_{bid}")
        over = model.new_int_var(0, bound, f"over_{bid}")
        model.add(total + under - over == target)
        fair_terms.extend(_tiered(model, under, target, UNDER_TIERS, f"u_{bid}"))
        fair_terms.extend(_tiered(model, over, target, OVER_TIERS, f"o_{bid}", bound))
    # People without a business only fill what nobody else can.
    for (pid, c), v in x.items():
        if not business_of.get(pid):
            fair_terms.append(NO_TARGET_WEIGHT * c.minutes * v)

    model.minimize(sum(gap_terms) + sum(fair_terms) + sum(soft_terms) + SHIFT_WEIGHT * sum(x.values()))

    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = float(problem.get("timeLimitSeconds", 10))
    solver.parameters.num_workers = int(problem.get("workers", 8))
    solver.parameters.random_seed = int(problem.get("seed", 0))
    status, stopped = _solve_until_settled(
        solver, model, float(problem.get("stallSeconds", 3)), gap_vars, on_progress, stop
    )
    found = status in (cp_model.OPTIMAL, cp_model.FEASIBLE)

    assignments = []
    assigned_people: dict[str, int] = {}
    if found:
        for (pid, c), v in x.items():
            if solver.value(v):
                assignments.append({"person": pid, "date": c.date, "start": c.start, "end": c.end})
                assigned_people[pid] = assigned_people.get(pid, 0) + c.minutes
    assignments.sort(key=lambda a: (a["date"], a["start"], a["person"]))

    gaps = _merge_gaps(
        [(d.date, seg, solver.value(g) if found else int(d.staff)) for d, seg, g in gap_vars]
    )

    business_minutes: dict[str, int] = {}
    business_capacity: dict[str, int] = {}
    for pid, bid in business_of.items():
        if not bid:
            continue
        business_minutes[bid] = business_minutes.get(bid, 0) + assigned_people.get(pid, 0)
        business_capacity[bid] = business_capacity.get(bid, 0) + capacity.get(pid, 0)

    return {
        "status": {
            cp_model.OPTIMAL: "optimal",
            cp_model.FEASIBLE: "feasible",
        }.get(status, "failed"),
        "stopped": stopped,
        "seconds": round(time.monotonic() - began, 3),
        "assignments": assignments,
        "gaps": gaps,
        "businesses": [
            {
                "id": bid,
                "assignedMinutes": business_minutes.get(bid, 0),
                "capacityMinutes": business_capacity.get(bid, 0),
            }
            for bid in sorted(set(business_minutes) | set(businesses) | set(business_capacity))
        ],
        "people": [
            {"id": p["id"], "assignedMinutes": assigned_people.get(p["id"], 0), "capacityMinutes": capacity[p["id"]]}
            for p in people
        ],
    }


def _preference_cost(
    c: Candidate, avoid: set[str], prefer: set[str], soft_start: int | None, soft_finish: int | None
) -> int:
    """What a shift costs against someone's preferences (negative: a day they like)."""
    cost = 0
    if c.date in avoid:
        cost += AVOID_WEIGHT * c.minutes
    if c.date in prefer:
        cost -= PREFER_WEIGHT * c.minutes
    if soft_start is not None and c.start < int(soft_start):
        cost += SOFT_TIME_WEIGHT * (min(c.end, int(soft_start)) - c.start)
    if soft_finish is not None and c.end > int(soft_finish):
        cost += SOFT_TIME_WEIGHT * (c.end - max(c.start, int(soft_finish)))
    return cost


class _Progress(cp_model.CpSolverSolutionCallback):
    """Notes when the draft last got better, and how much of the opening hours it leaves unfilled."""

    def __init__(self, gap_vars: list[tuple[Day, tuple[int, int], cp_model.IntVar]]) -> None:
        super().__init__()
        self.gap_vars = gap_vars
        self.last = time.monotonic()
        self.found = False
        self.solutions = 0
        self.unfilled: int | None = None

    def on_solution_callback(self) -> None:
        self.last = time.monotonic()
        self.found = True
        self.solutions += 1
        self.unfilled = sum((seg[1] - seg[0]) * self.value(g) for _, seg, g in self.gap_vars)


def _solve_until_settled(
    solver: cp_model.CpSolver,
    model: cp_model.CpModel,
    stall: float,
    gap_vars: list[tuple[Day, tuple[int, int], cp_model.IntVar]],
    on_progress: Callable[[dict[str, Any]], None] | None = None,
    stop: threading.Event | None = None,
) -> tuple[int, bool]:
    """Solves until optimal, the time limit, `stall` seconds without a better draft, or `stop`.
    Proving a roster is the very best can take far longer than finding it, and the admin is
    waiting. Reports progress about once a second, and soon after each better draft. Returns the
    solver status and whether it was stopped (by `stop`, or because nobody's listening)."""
    progress = _Progress(gap_vars)
    done = threading.Event()
    stopped = threading.Event()
    began = time.monotonic()

    def halt() -> None:
        stopped.set()
        solver.stop_search()

    def watch() -> None:
        reported_at = 0.0
        reported = 0
        while not done.wait(0.2):
            now = time.monotonic()
            if stop is not None and stop.is_set():
                halt()
                return
            if stall > 0 and progress.found and now - progress.last > stall:
                solver.stop_search()
                return
            if on_progress is None:
                continue
            better = progress.solutions != reported
            if (better and now - reported_at >= 0.5) or now - reported_at >= 1:
                reported_at, reported = now, progress.solutions
                try:
                    on_progress(
                        {
                            "seconds": round(now - began, 1),
                            "solutions": progress.solutions,
                            "unfilledMinutes": progress.unfilled,
                        }
                    )
                except Exception:  # noqa: BLE001 - whoever asked has gone: stop
                    halt()
                    return

    watcher = threading.Thread(target=watch, daemon=True)
    watcher.start()
    try:
        return solver.solve(model, progress), stopped.is_set()
    finally:
        done.set()


def _tiered(model: cp_model.CpModel, amount, target: int, tiers, name: str, bound: int | None = None):
    """Splits `amount` into bands priced more steeply the further it is from target, so the
    solver evens out shortfalls (convex cost) instead of loading them onto one business."""
    parts = []
    terms = []
    done = 0
    for i, (share, weight) in enumerate(tiers):
        upto = int(round(target * share)) if share is not None else (bound if bound is not None else target)
        cap = max(0, upto - done)
        done = max(done, upto)
        part = model.new_int_var(0, cap, f"{name}_{i}")
        parts.append(part)
        terms.append(weight * part)
    model.add(sum(parts) == amount)
    return terms


def _merge_gaps(rows: list[tuple[str, tuple[int, int], int]]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for date, (start, end), missing in sorted(rows, key=lambda r: (r[0], r[1][0])):
        if missing <= 0:
            continue
        last = out[-1] if out else None
        if last and last["date"] == date and last["end"] == start and last["missing"] == missing:
            last["end"] = end
        else:
            out.append({"date": date, "start": start, "end": end, "missing": missing})
    return out
