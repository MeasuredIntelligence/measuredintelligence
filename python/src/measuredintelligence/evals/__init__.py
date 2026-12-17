"""`measuredintelligence.evals`: reports a suite's scenarios to Measured Intelligence. A suite opens a run (`open_run`),
hands each scenario's agent its headers, so the Gateway serves the run's model and records the agent's calls as the
run's, reports what it scored, and closes the run, which then reads with `measured runs show <run>`.

```python
from measuredintelligence.evals import open_run

with open_run("support-agent", "refunds", model="anthropic/claude-haiku-5-5") as run:
    scenario = run.scenario("refunds/over-the-limit")
    client = OpenAI(base_url=os.environ["MEASURED_GATEWAY_URL"], default_headers=dict(scenario.headers))
    # ... the agent runs, sending model "measured/auto": the headers name the run's workload, which serves its model ...
    scenario.report({"passed": False, "rewards": {"solved": {"score": 0}}, "reasons": {"solved": "..."}})
```

A verifiers eval reports with the `measured-verifiers` launcher (`measuredintelligence.evals.verifiers`), and a Harbor
job with its plugin (`measuredintelligence.evals.harbor`). Every failure raises `ReportError`, whose message says what
to do."""

from .errors import ReportError
from .run import Result, Reward, Run, Scenario, open_run

__all__ = ["ReportError", "Result", "Reward", "Run", "Scenario", "open_run"]
