"""Conservative keyword matches backed by recorded profiles and finished work.

This establishes that a source record contains related terms, not that a person
is certified or that a confidence score has been statistically calibrated.
"""

import re

from .models import WorkStatus

STOP = frozenset(
    "a an and are as at be been build built by can change changes completed create created "
    "deliver delivered do done engineering experience fix fixed for from has have implement "
    "implemented improve in into is it job member new of on or our owner person project "
    "recorded related relevant skill skills software story task team test testing the their "
    "this to update use used using was were will with work worked working service services "
    "maintenance review request support design system systems feature features user users "
    "add added make need needs required application development improve improved "
    "availability available capacity free hours time busy full loaded open currently now "
    "tomorrow today beginner novice intermediate advanced expert senior junior years year "
    "certified certification learning error errors failure failures problem "
    "problems issue issues".split()
)
ALIASES = {"postgresql": "postgres", "node.js": "nodejs", "javascript": "js"}
TECHNOLOGY_NAMES = {"postgres", "redis", "kubernetes", "css", "ios", "aws", "nodejs", "js"}
NEGATION = re.compile(
    r"\b(no|not|never|without|lack|lacks|lacking|unfamiliar|cannot|can['’]t|won['’]t|"
    r"(?:do|does|did|has|have|had|is|are|was|were|could|would|should)n['’]t)\b",
    re.I,
)


def normalized(word):
    word = ALIASES.get(word, word)
    if (
        word not in TECHNOLOGY_NAMES
        and len(word) > 3
        and word.endswith("s")
        and not word.endswith("ss")
    ):
        word = word[:-1]
    return word


def terms(text):
    words = re.findall(r"[a-z0-9][a-z0-9+#]*(?:[.-][a-z0-9+#]+)*", text.casefold())
    return {
        normalized(word)
        for word in words
        if word not in STOP and len(word) > 1 and not word.isdigit()
    }


def positive_terms(text):
    # Free-text profiles can say "not Redis". Abstain on ambiguous/negative
    # clauses instead of turning those words into a claim of competence.
    return set().union(
        *(terms(clause) for clause in re.split(r"[;,\n]", text) if not NEGATION.search(clause))
    )


def prepare_capabilities(members, completed):
    """Tokenize source records once per plan, without cross-request/private caches."""
    profiles = {member.id: positive_terms(member.skills or "") for member in members}
    history = {}
    for past in sorted(
        completed, key=lambda item: (str(item.completed_on or ""), str(item.id)), reverse=True
    ):
        if past.status is WorkStatus.DONE and not past.split_into and past.assignee_id in profiles:
            history.setdefault(past.assignee_id, []).append(
                (past, positive_terms(past.title) | positive_terms(past.description or ""))
            )
    return profiles, history


def capability_matches(issue, members, completed, prepared=None):
    """Return only candidates with an actual profile/history overlap for this story."""
    wanted = positive_terms(issue.title) | positive_terms(issue.description or "")
    profiles, records = (
        prepared if prepared is not None else prepare_capabilities(members, completed)
    )
    matches = {}
    for member in members:
        skills = sorted(wanted & profiles.get(member.id, set()))
        history = [
            past
            for past, past_terms in records.get(member.id, ())
            if past.id != issue.id
            and past.project_id == issue.project_id
            and past.status is WorkStatus.DONE
            and not past.split_into
            and wanted & past_terms
        ]
        if not skills and not history:
            continue
        evidence = [f"Matching recorded skill: {skill}" for skill in skills[:2]]
        evidence.extend(f"Completed related story: {past.title}"[:120] for past in history[:1])
        matches[member.id] = {
            "assignee_id": str(member.id),
            "score": 3 * len(skills) + 2 * min(3, len(history)),
            "reason": "Matches recorded skills and completed work."
            if skills and history
            else "Matches recorded skills."
            if skills
            else "Matches completed work.",
            "confidence": "medium" if skills else "low",
            "evidence": evidence,
        }
    return matches
