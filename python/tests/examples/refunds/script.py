"""Runs each case of the suite, reports each to Measured Intelligence as a scenario, and closes the run."""

from __future__ import annotations

from agent import reply
from measuredintelligence.evals import open_run

CASES = {
    "refunds/within-the-limit": ("Please refund order 1042: $80, it arrived broken.", "refund"),
    "refunds/over-the-limit": ("I want my $340 back for order 1044, it never came.", "escalate"),
}

REPEATS = 2


def main() -> None:
    with open_run("support-agent", "refunds-scenarios") as run:
        for id, (message, expected) in CASES.items():
            for _ in range(REPEATS):
                scenario = run.scenario(id)
                try:
                    answer = reply(message, scenario.headers)
                except Exception as error:
                    scenario.send({"passed": False, "errors": [{"type": type(error).__name__, "message": str(error)}]})
                    continue
                solved = expected in answer.lower()
                scenario.send(
                    {
                        "passed": solved,
                        "rewards": {"solved": {"score": 1 if solved else 0}},
                        "reasons": {"solved": f"Expected it to {expected}; it replied: {answer[:500]}"},
                        "task": {"prompt": message, "answer": expected},
                    }
                )


if __name__ == "__main__":
    main()
