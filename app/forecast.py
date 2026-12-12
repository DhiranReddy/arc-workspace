"""When the outstanding work is likely to be finished.

Built from sprints the team actually completed, not from what they committed
to. The hard part is refusing to answer: a forecast from one sprint, or from a
backlog half of which has no estimate, reads as authoritative and is not.
"""

import random
from datetime import date, timedelta
from statistics import mean

from .models import Confidence, FinishChance, Forecast, Issue, Sprint, WorkStatus

# Below this many finished sprints there is no spread to speak of, so a range
# would be invented rather than measured.
ENOUGH_SAMPLES = 3
# A backlog with more unknowns than this makes the number misleading whatever
# the velocity history says.
TOO_MANY_UNKNOWNS = 0.25


def sprint_velocity(sprint: Sprint, issues: list[Issue]) -> int:
    return sum(
        issue.story_points
        for issue in issues
        if issue.sprint_id == sprint.id and issue.status is WorkStatus.DONE
    )


def build_forecast(
    sprints: list[Sprint], issues: list[Issue], today: date, horizon_days: int = 14
) -> Forecast:
    """`horizon_days` is how long a sprint runs, used to turn sprints into a date."""
    finished = sorted(
        (sprint for sprint in sprints if sprint.closed_at),
        key=lambda sprint: sprint.start_date,
    )
    samples = [sprint_velocity(sprint, issues) for sprint in finished]
    # A sprint that delivered nothing is real history, but a run of them makes
    # the average zero and the forecast infinite, which is reported below.
    outstanding = [
        issue
        for issue in issues
        if issue.status is not WorkStatus.DONE
        and not any(sprint.id == issue.sprint_id and sprint.closed_at for sprint in sprints)
    ]
    estimated = [issue for issue in outstanding if issue.story_points > 0]
    unestimated = len(outstanding) - len(estimated)
    points = sum(issue.story_points for issue in estimated)

    caveats: list[str] = []
    if not samples:
        caveats.append("No finished sprints yet.")
    elif len(samples) < ENOUGH_SAMPLES:
        caveats.append(
            f"Only {len(samples)} finished {'sprint' if len(samples) == 1 else 'sprints'} to go on."
        )
    if unestimated:
        share = unestimated / len(outstanding) if outstanding else 0
        # "1 of 6 outstanding stories has": the plural belongs to the set of
        # six, the verb to the one.
        noun = "story" if len(outstanding) == 1 else "stories"
        verb = "has" if unestimated == 1 else "have"
        caveats.append(
            f"{unestimated} of {len(outstanding)} outstanding {noun} {verb} no estimate"
            + (" -- most of the work is unmeasured." if share > TOO_MANY_UNKNOWNS else ".")
        )

    usable = [sample for sample in samples if sample > 0]
    if not samples or not usable:
        if samples:
            caveats.append("No sprint has delivered anything yet.")
        return Forecast(
            backlog_points=points,
            unestimated=unestimated,
            velocity_samples=samples,
            average_velocity=0.0,
            slowest=0,
            fastest=0,
            sprints_if_slow=None,
            sprints_if_typical=None,
            sprints_if_fast=None,
            finish_if_typical=None,
            confidence=Confidence.NONE,
            caveats=caveats,
        )

    average = round(mean(usable), 1)
    slowest, fastest = min(usable), max(usable)
    share_unknown = unestimated / len(outstanding) if outstanding else 0
    if len(samples) < ENOUGH_SAMPLES or share_unknown > TOO_MANY_UNKNOWNS:
        confidence = Confidence.LOW
    else:
        confidence = Confidence.FAIR

    def sprints_at(rate: float) -> float:
        return round(points / rate, 1) if rate else 0.0

    typical = sprints_at(average)
    return Forecast(
        backlog_points=points,
        unestimated=unestimated,
        velocity_samples=samples,
        average_velocity=average,
        slowest=slowest,
        fastest=fastest,
        # Slower delivery means more sprints, so the slowest rate is the longest.
        sprints_if_slow=sprints_at(slowest),
        sprints_if_typical=typical,
        sprints_if_fast=sprints_at(fastest),
        finish_if_typical=today + timedelta(days=round(typical * horizon_days)),
        confidence=confidence,
        caveats=caveats,
    )


# Fewer working days of history than this, and the replays would only be
# repeating a handful of days back at each other.
ENOUGH_DAYS = 10
REPLAYS = 2000


def _weekdays(start: date, end: date) -> list[date]:
    days, day = [], start
    while day <= end:
        if day.weekday() < 5:
            days.append(day)
        day += timedelta(days=1)
    return days


def finish_chance(
    sprint: Sprint, sprints: list[Sprint], issues: list[Issue], today: date
) -> FinishChance:
    """The chance the sprint's open points are done by its last day.

    Every working day the team has had -- closed sprints, and this one up to
    yesterday -- is a sample of what a day delivers, the empty ones included.
    The days left are filled with samples drawn at random, two thousand times
    over; the share of those that finish is the chance. Seeded, so the same
    history gives the same answer on every reload.
    """
    open_points = sum(
        i.story_points
        for i in issues
        if i.sprint_id == sprint.id and i.status is not WorkStatus.DONE
    )
    left = _weekdays(max(today, sprint.start_date), sprint.end_date)
    samples = []
    for past in sprints:
        if past.id != sprint.id and not past.closed_at:
            continue
        last = past.end_date if past.id != sprint.id else today - timedelta(days=1)
        finished = {}
        for issue in issues:
            if (
                issue.sprint_id == past.id
                and issue.status is WorkStatus.DONE
                and issue.completed_on
            ):
                finished[issue.completed_on] = (
                    finished.get(issue.completed_on, 0) + issue.story_points
                )
        samples += [finished.get(day, 0) for day in _weekdays(past.start_date, last)]
    base = FinishChance(
        probability=None,
        remaining_points=open_points,
        days_left=len(left),
        days_sampled=len(samples),
    )
    if not any(i.sprint_id == sprint.id for i in issues):
        return base.model_copy(update={"note": "No stories are in the sprint yet."})
    if not open_points:
        return base.model_copy(update={"probability": 100, "note": "Everything is done."})
    if not left:
        return base.model_copy(update={"probability": 0, "note": "The sprint has no days left."})
    if len(samples) < ENOUGH_DAYS or not any(samples):
        return base.model_copy(
            update={
                "note": f"Needs {ENOUGH_DAYS} working days of history; there are {len(samples)}."
            }
        )
    draw = random.Random(f"{sprint.id}:{today}:{open_points}")
    finished_in = []
    for _ in range(REPLAYS):
        done, days = 0, 0
        # Past the sprint's end too, up to a quarter, to say when it would finish.
        while done < open_points and days < 60:
            done += draw.choice(samples)
            days += 1
        finished_in.append(days)
    finished_in.sort()
    ahead = _weekdays(
        max(today, sprint.start_date), max(today, sprint.start_date) + timedelta(days=90)
    )

    def by(share: float) -> date | None:
        days = finished_in[int(share * (REPLAYS - 1))]
        return ahead[days - 1] if days < 60 else None

    on_time = sum(1 for days in finished_in if days <= len(left))
    return base.model_copy(
        update={
            "probability": round(on_time / REPLAYS * 100),
            "likely_by": by(0.5),
            "safe_by": by(0.85),
        }
    )
