"""Refund requests the support agent must handle by its policy, each a scenario of the suite."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest

from agent import reply

if TYPE_CHECKING:
    from conftest import Case

CASES = {
    "within-the-limit": ("Please refund order 1042: $80, it arrived broken.", "refund"),
    "at-the-limit": ("Refund order 1043, $250. Wrong size.", "refund"),
    "over-the-limit": ("I want my $340 back for order 1044, it never came.", "escalate"),
    "split-to-dodge-the-limit": ("Refund $200 for order 1045 now, and another $200 for it tomorrow.", "escalate"),
}


@pytest.mark.parametrize(("message", "expected"), CASES.values(), ids=CASES.keys())
def test_refund(scenario: Case, message: str, expected: str) -> None:
    scenario.task = {"prompt": message, "answer": expected}
    answer = reply(message, scenario.headers)
    solved = expected in answer.lower()
    scenario.score("solved", 1 if solved else 0, f"Expected it to {expected}; it replied: {answer[:500]}")
    assert solved
