import threading
import unittest
from datetime import date, timedelta

from engine.model import candidate_shifts, Day, solve

OPENS, CLOSES = 9 * 60 + 30, 16 * 60 + 30  # 9:30am to 4:30pm, like Blackwood
ALL_DAY = [[0, 24 * 60]]


def dates(n, start=date(2027, 1, 4)):
    return [(start + timedelta(days=i)).isoformat() for i in range(n)]


def open_days(ds, staff=1, opens=OPENS, closes=CLOSES):
    return [{"date": d, "opens": opens, "closes": closes, "staff": staff} for d in ds]


def person(pid, business, ds, windows=ALL_DAY, **extra):
    return {"id": pid, "business": business, "days": {d: {"windows": windows, **extra} for d in ds}}


def problem(days, people, businesses=(), **options):
    return {
        "days": days,
        "people": people,
        "businesses": list(businesses),
        "timeLimitSeconds": 5,
        "workers": 8,
        **options,
    }


def minutes_by(result, key):
    out = {}
    for a in result["assignments"]:
        out[a[key]] = out.get(a[key], 0) + a["end"] - a["start"]
    return out


class HardRules(unittest.TestCase):
    def assert_valid(self, prob, result):
        """Checks every hard rule on a result."""
        days = {d["date"]: d for d in prob["days"]}
        people = {p["id"]: p for p in prob["people"]}
        lo = prob.get("minShiftMinutes", 180)
        hi = prob.get("maxShiftMinutes", 270)
        per_day = {}
        for a in result["assignments"]:
            d = days[a["date"]]
            length = a["end"] - a["start"]
            self.assertGreaterEqual(a["start"], d["opens"])
            self.assertLessEqual(a["end"], d["closes"])
            if d["closes"] - d["opens"] >= lo:
                self.assertGreaterEqual(length, lo)
            self.assertLessEqual(length, hi)
            info = people[a["person"]]["days"][a["date"]]
            self.assertTrue(any(w[0] <= a["start"] and a["end"] <= w[1] for w in info["windows"]))
            for b in info.get("busy", []):
                self.assertFalse(a["start"] < b[1] and b[0] < a["end"], f"{a} overlaps busy {b}")
            key = (a["person"], a["date"])
            per_day[key] = per_day.get(key, 0) + 1 + info.get("booked", 0)
            self.assertLessEqual(per_day[key], prob.get("maxShiftsPerDay", 1))
        # Never more people on than the staffing level.
        for ds, d in days.items():
            for t in range(d["opens"], d["closes"], 15):
                on = sum(1 for a in result["assignments"] if a["date"] == ds and a["start"] <= t < a["end"])
                on += sum(1 for k in d.get("kept", []) if k["start"] <= t < k["end"])
                self.assertLessEqual(on, max(d["staff"], sum(1 for k in d.get("kept", []) if k["start"] <= t < k["end"])))

    def test_covers_a_day_with_two_shifts(self):
        ds = dates(1)
        prob = problem(open_days(ds), [person("ann", "a", ds), person("bo", "b", ds)])
        result = solve(prob)
        self.assertEqual(result["status"], "optimal")
        self.assertEqual(result["gaps"], [])
        self.assertEqual(len(result["assignments"]), 2)
        self.assertEqual({a["person"] for a in result["assignments"]}, {"ann", "bo"})
        self.assert_valid(prob, result)

    def test_respects_availability_and_other_shifts(self):
        ds = dates(1)
        prob = problem(
            open_days(ds),
            [
                person("morning", "a", ds, windows=[[9 * 60, 13 * 60]]),
                person("busy", "b", ds, busy=[[12 * 60, 13 * 60]]),
                person("booked", "c", ds, booked=1),
                {"id": "away", "business": "d", "days": {}},
            ],
        )
        result = solve(prob)
        self.assert_valid(prob, result)
        who = {a["person"] for a in result["assignments"]}
        self.assertNotIn("booked", who)
        self.assertNotIn("away", who)
        self.assertEqual(result["gaps"], [])

    def test_reports_gaps_it_cannot_cover(self):
        ds = dates(2)
        result = solve(problem(open_days(ds), []))
        self.assertEqual(
            result["gaps"],
            [{"date": d, "start": OPENS, "end": CLOSES, "missing": 1} for d in ds],
        )
        # One person can only do one shift a day: half of each day stays uncovered.
        prob = problem(open_days(ds), [person("solo", "a", ds)])
        result = solve(prob)
        self.assert_valid(prob, result)
        self.assertEqual(len(result["assignments"]), 2)
        uncovered = sum(g["end"] - g["start"] for g in result["gaps"])
        self.assertEqual(uncovered, 2 * (CLOSES - OPENS) - 2 * 270)

    def test_keeps_existing_shifts_and_fills_around_them(self):
        ds = dates(1)
        days = open_days(ds)
        days[0]["kept"] = [{"start": OPENS, "end": 13 * 60}]
        prob = problem(days, [person("ann", "a", ds), person("bo", "b", ds)])
        result = solve(prob)
        self.assert_valid(prob, result)
        self.assertEqual(result["gaps"], [])
        self.assertEqual(len(result["assignments"]), 1)
        self.assertEqual((result["assignments"][0]["start"], result["assignments"][0]["end"]), (13 * 60, CLOSES))

    def test_double_staffing(self):
        ds = dates(1)
        prob = problem(open_days(ds, staff=2), [person(f"p{i}", f"b{i}", ds) for i in range(5)])
        result = solve(prob)
        self.assert_valid(prob, result)
        self.assertEqual(result["gaps"], [])
        self.assertEqual(sum(a["end"] - a["start"] for a in result["assignments"]), 2 * (CLOSES - OPENS))

    def test_a_short_day_is_one_shift(self):
        ds = dates(1)
        prob = problem(open_days(ds, opens=10 * 60, closes=12 * 60), [person("ann", "a", ds)])
        result = solve(prob)
        self.assertEqual(result["assignments"], [{"person": "ann", "date": ds[0], "start": 600, "end": 720}])

    def test_shift_length_limits(self):
        day = Day(date="2027-01-04", opens=OPENS, closes=CLOSES, staff=1)
        for c in candidate_shifts(day, 30, 240, 240):
            self.assertEqual(c.minutes, 240)
        ds = dates(1)
        prob = problem(
            open_days(ds, opens=9 * 60, closes=17 * 60),
            [person("ann", "a", ds), person("bo", "b", ds)],
            minShiftMinutes=240,
            maxShiftMinutes=240,
        )
        result = solve(prob)
        self.assert_valid(prob, result)
        self.assertEqual([(a["start"], a["end"]) for a in result["assignments"]], [(540, 780), (780, 1020)])


class PersonalRules(unittest.TestCase):
    def test_a_personal_longest_shift(self):
        ds = dates(1)
        short = person("short", "a", ds)
        short["maxShiftMinutes"] = 120
        # Six hours: their two and someone else's four.
        prob = problem(open_days(ds, opens=600, closes=960), [short, person("bo", "b", ds)])
        result = solve(prob)
        self.assertEqual(result["gaps"], [])
        theirs = [a for a in result["assignments"] if a["person"] == "short"]
        self.assertEqual(len(theirs), 1)
        self.assertLessEqual(theirs[0]["end"] - theirs[0]["start"], 120)
        bo = [a for a in result["assignments"] if a["person"] == "bo"]
        self.assertLessEqual(bo[0]["end"] - bo[0]["start"], 270)

    def test_weekly_limits(self):
        ds = dates(7)
        one = person("one", "a", ds)
        one["weeks"] = [{"dates": ds, "maxShifts": 1}]
        few = person("few", "b", ds)
        few["weeks"] = [{"dates": ds, "maxMinutes": 300}]
        prob = problem(
            open_days(ds),
            [one, few, person("cy", "c", ds)],
            [{"id": b, "targetMinutes": 20 * 60, "requiredMinutes": 20 * 60} for b in "abc"],
        )
        result = solve(prob)
        mine = minutes_by(result, "person")
        self.assertLessEqual(sum(1 for a in result["assignments"] if a["person"] == "one"), 1)
        self.assertLessEqual(mine.get("few", 0), 300)
        by_business = {b["id"]: b for b in result["businesses"]}
        self.assertLessEqual(by_business["a"]["capacityMinutes"], 270)
        self.assertLessEqual(by_business["b"]["capacityMinutes"], 300)

    def test_clear_days_between_shifts(self):
        ds = dates(6)
        rested = person("rested", "a", ds)
        rested["restDays"] = 1
        # A shift elsewhere the day before the range starts, and one on the 4th day.
        before = (date.fromisoformat(ds[0]) - timedelta(days=1)).isoformat()
        rested["busyDates"] = [before, ds[3]]
        rested["days"][ds[3]]["booked"] = 1
        prob = problem(
            open_days(ds),
            [rested, person("bo", "b", ds), person("cy", "c", ds)],
            [{"id": "a", "targetMinutes": 40 * 60, "requiredMinutes": 40 * 60}],
        )
        result = solve(prob)
        worked = sorted(a["date"] for a in result["assignments"] if a["person"] == "rested")
        taken = sorted([before, ds[3], *worked])
        for a, b in zip(taken, taken[1:]):
            self.assertGreaterEqual((date.fromisoformat(b) - date.fromisoformat(a)).days, 2, taken)
        self.assertTrue(worked)


class Fairness(unittest.TestCase):
    def test_claires_30_60_90_example(self):
        """Only 70% of hours are needed: targets of 21, 42 and 63 hours, met exactly."""
        ds = dates(18)  # 18 days x 7 hours = 126 hours = 70% of 180
        targets = {"a": 21 * 60, "b": 42 * 60, "c": 63 * 60}
        prob = problem(
            open_days(ds),
            [person(f"{b}1", b, ds) for b in targets],
            [{"id": b, "targetMinutes": t, "requiredMinutes": t / 0.7} for b, t in targets.items()],
        )
        result = solve(prob)
        self.assertEqual(result["gaps"], [])
        by_business = {b["id"]: b["assignedMinutes"] for b in result["businesses"]}
        self.assertEqual(by_business, targets)

    def test_shares_a_shortfall_in_proportion(self):
        """When the range has half the hours the targets ask for, each business gets about half."""
        ds = dates(9)  # 63 hours
        targets = {"a": 21 * 60, "b": 42 * 60, "c": 63 * 60}
        people = [person(f"{b}{i}", b, ds) for b in targets for i in range(3)]
        prob = problem(
            open_days(ds),
            people,
            [{"id": b, "targetMinutes": t, "requiredMinutes": t} for b, t in targets.items()],
        )
        result = solve(prob)
        self.assertEqual(result["gaps"], [])
        shares = [b["assignedMinutes"] / targets[b["id"]] for b in result["businesses"]]
        self.assertLess(max(shares) - min(shares), 0.15, shares)

    def test_shares_extra_hours_in_proportion(self):
        """When the shop needs twice what the targets add up to, each business does about double."""
        ds = dates(12)  # 84 hours
        targets = {"a": 7 * 60, "b": 14 * 60, "c": 21 * 60}
        people = [person(f"{b}{i}", b, ds) for b in targets for i in range(3)]
        prob = problem(
            open_days(ds),
            people,
            [{"id": b, "targetMinutes": t, "requiredMinutes": t} for b, t in targets.items()],
        )
        result = solve(prob)
        self.assertEqual(result["gaps"], [])
        shares = [b["assignedMinutes"] / targets[b["id"]] for b in result["businesses"]]
        self.assertLess(max(shares) - min(shares), 0.3, shares)

    def test_limited_availability_shows_in_capacity(self):
        ds = dates(7)
        prob = problem(
            open_days(ds),
            [person("ann", "a", ds[:2]), person("bo", "b", ds), person("cy", "c", ds)],
            [{"id": b, "targetMinutes": 16 * 60, "requiredMinutes": 16 * 60} for b in "abc"],
        )
        result = solve(prob)
        a = next(b for b in result["businesses"] if b["id"] == "a")
        self.assertLessEqual(a["capacityMinutes"], 2 * 270)
        self.assertLessEqual(a["assignedMinutes"], a["capacityMinutes"])
        self.assertLess(a["assignedMinutes"], 16 * 60)

    def test_people_without_a_target_are_a_last_resort(self):
        ds = dates(2)
        prob = problem(
            open_days(ds),
            [person("ann", "a", ds), person("bo", "b", ds), person("helper", None, ds)],
            [{"id": "a", "targetMinutes": 7 * 60, "requiredMinutes": 7 * 60}, {"id": "b", "targetMinutes": 7 * 60, "requiredMinutes": 7 * 60}],
        )
        result = solve(prob)
        self.assertEqual(result["gaps"], [])
        self.assertNotIn("helper", minutes_by(result, "person"))


if __name__ == "__main__":
    unittest.main()


class Preferences(unittest.TestCase):
    def test_moves_a_day_someone_would_rather_not_work(self):
        # Saturday and Sunday; each business is owed one shift, so either day is equally fair.
        sat, sun = "2027-01-09", "2027-01-10"
        prob = problem(
            open_days([sat, sun], opens=10 * 60, closes=14 * 60),
            [person("sam", "s", [sat, sun]), person("ana", "a", [sat, sun])],
            [{"id": "s", "targetMinutes": 240}, {"id": "a", "targetMinutes": 240}],
            minShiftMinutes=240,
            maxShiftMinutes=240,
        )
        prob["people"][0]["avoidDates"] = [sat]
        result = solve(prob)
        on = {(a["person"], a["date"]) for a in result["assignments"]}
        self.assertEqual(on, {("ana", sat), ("sam", sun)})

    def test_coverage_comes_before_a_preference(self):
        sat = "2027-01-09"
        prob = problem(
            open_days([sat], opens=10 * 60, closes=14 * 60),
            [person("sam", "s", [sat])],
            [{"id": "s", "targetMinutes": 240}],
            minShiftMinutes=240,
            maxShiftMinutes=240,
        )
        prob["people"][0]["avoidDates"] = [sat]
        result = solve(prob)
        self.assertEqual(result["gaps"], [])
        self.assertEqual([a["person"] for a in result["assignments"]], ["sam"])

    def test_gives_people_days_they_like(self):
        sat, sun = "2027-01-09", "2027-01-10"
        prob = problem(
            open_days([sat, sun], opens=10 * 60, closes=14 * 60),
            [person("sam", "s", [sat, sun]), person("ana", "a", [sat, sun])],
            [{"id": "s", "targetMinutes": 240}, {"id": "a", "targetMinutes": 240}],
            minShiftMinutes=240,
            maxShiftMinutes=240,
        )
        prob["people"][1]["preferDates"] = [sun]
        result = solve(prob)
        on = {(a["person"], a["date"]) for a in result["assignments"]}
        self.assertEqual(on, {("sam", sat), ("ana", sun)})

    def test_keeps_people_to_the_hours_they_prefer(self):
        # 9:30 to 4:30 in two shifts; Ann would rather not start before noon, so she takes the afternoon.
        ds = dates(1)
        prob = problem(
            open_days(ds),
            [person("ann", "a", ds), person("bo", "b", ds)],
            [{"id": "a", "targetMinutes": (CLOSES - OPENS) // 2}, {"id": "b", "targetMinutes": (CLOSES - OPENS) // 2}],
        )
        prob["people"][0]["softStart"] = 12 * 60
        result = solve(prob)
        ann = [a for a in result["assignments"] if a["person"] == "ann"]
        self.assertEqual(len(ann), 1)
        self.assertGreaterEqual(ann[0]["start"], 12 * 60)
        self.assertEqual(result["gaps"], [])


    def test_shares_a_business_s_hours_by_what_its_people_would_like(self):
        # One business of three covers a week (one shift a day each); Ann would like about 4 hours.
        ds = dates(7)
        week = (CLOSES - OPENS) * 7
        ann = person("ann", "a", ds)
        ann["weeks"] = [{"dates": ds, "preferMinutes": 240}]
        prob = problem(
            open_days(ds),
            [ann, person("bo", "a", ds), person("cy", "a", ds)],
            [{"id": "a", "targetMinutes": week}],
        )
        result = solve(prob)
        self.assertEqual(result["gaps"], [])
        mine = minutes_by(result, "person")
        self.assertGreaterEqual(mine.get("ann", 0), 180)
        self.assertLessEqual(mine.get("ann", 0), 300)
        self.assertEqual(sum(mine.values()), week)

    def test_the_business_s_share_comes_before_the_hours_someone_would_like(self):
        # Ann is her business's only person and would like 4 hours, but it owes 14.
        ds = dates(7)
        ann = person("ann", "a", ds)
        ann["weeks"] = [{"dates": ds, "preferMinutes": 240}]
        prob = problem(
            open_days(ds),
            [ann, person("bo", "b", ds)],
            [{"id": "a", "targetMinutes": 14 * 60}, {"id": "b", "targetMinutes": (CLOSES - OPENS) * 7 - 14 * 60}],
        )
        result = solve(prob)
        self.assertGreater(minutes_by(result, "person").get("ann", 0), 240)


def slow_problem(**options):
    """Four weeks, two on at once, 24 people in six businesses: the first draft takes a moment."""
    ds = dates(28)
    people = []
    for b in range(6):
        for i in range(4):
            days_on = [d for j, d in enumerate(ds) if (j + i + b) % 7 not in (0, 3)]
            people.append(person(f"p{b}{i}", f"b{b}", days_on))
    targets = [{"id": f"b{b}", "targetMinutes": 2500 + 300 * b, "requiredMinutes": 3000} for b in range(6)]
    return problem(open_days(ds, staff=2), people, targets, stallSeconds=0, timeLimitSeconds=20, **options)


class Progress(unittest.TestCase):
    def test_reports_progress_and_stops_keeping_the_best_draft(self):
        stop = threading.Event()
        reports = []

        def heard(p):
            reports.append(p)
            if p["solutions"] > 0:
                stop.set()

        result = solve(slow_problem(), on_progress=heard, stop=stop)
        self.assertTrue(result["stopped"])
        self.assertEqual(result["status"], "feasible")
        self.assertLess(result["seconds"], 15)
        self.assertEqual(sorted(r["seconds"] for r in reports), [r["seconds"] for r in reports])
        last = reports[-1]
        self.assertIsInstance(last["unfilledMinutes"], int)
        # What it reported is what the draft leaves unfilled.
        self.assertLessEqual(sum((g["end"] - g["start"]) * g["missing"] for g in result["gaps"]), last["unfilledMinutes"])

    def test_stops_when_nobody_is_listening(self):
        def gone(_):
            raise BrokenPipeError

        result = solve(slow_problem(), on_progress=gone)
        self.assertTrue(result["stopped"])
        self.assertLess(result["seconds"], 5)

    def test_not_stopped_when_it_finishes(self):
        ds = dates(1)
        result = solve(problem(open_days(ds), [person("ann", "a", ds)], [{"id": "a", "targetMinutes": 420}]))
        self.assertFalse(result["stopped"])


class Stability(unittest.TestCase):
    """Drafting the same dates again keeps the last draft where nothing needs to change."""

    D1, D2 = "2027-01-05", "2027-01-06"

    def two_days(self, previous, **ann):
        prob = problem(
            open_days([self.D1, self.D2], opens=600, closes=840),
            [person("ann", "a", [self.D1, self.D2]), person("bo", "a", [self.D1, self.D2])],
            [{"id": "a", "targetMinutes": 480}],
            minShiftMinutes=240,
            maxShiftMinutes=240,
            previous=[{"person": who, "date": d, "start": 600, "end": 840} for who, d in previous],
        )
        prob["people"][0].update(ann)
        result = solve(prob)
        return {(a["person"], a["date"]) for a in result["assignments"]}

    def test_keeps_the_last_draft_when_nothing_changes(self):
        # Either way round is equally fair; whichever the last draft had, it stays.
        for first, second in (("ann", "bo"), ("bo", "ann")):
            last = {(first, self.D1), (second, self.D2)}
            self.assertEqual(self.two_days(last), last)

    def test_a_new_preference_still_wins(self):
        on = self.two_days({("ann", self.D1), ("bo", self.D2)}, avoidDates=[self.D1])
        # Ann comes off the day she'd rather not work; Bo's day stays as it was.
        self.assertNotIn(("ann", self.D1), on)
        self.assertIn(("bo", self.D2), on)
        self.assertEqual(len(on), 2)
