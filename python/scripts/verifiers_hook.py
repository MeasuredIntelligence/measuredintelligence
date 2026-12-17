from __future__ import annotations

import ast
import inspect
import sys

from verifiers.v1.cli.eval import runner


def calls_by_name(function: ast.AST, name: str) -> bool:
    return any(
        isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == name
        for node in ast.walk(function)
    )


def main() -> None:
    if "append_episode" not in runner.__dict__:
        sys.exit("verifiers.v1.cli.eval.runner has no `append_episode` of its own for measured-verifiers to wrap.")
    tree = ast.parse(inspect.getsource(runner))
    on_complete = [
        node
        for node in ast.walk(tree)
        if isinstance(node, ast.AsyncFunctionDef | ast.FunctionDef) and node.name == "on_complete"
    ]
    if not on_complete or not all(calls_by_name(node, "append_episode") for node in on_complete):
        sys.exit(
            "verifiers' `on_complete` no longer calls `append_episode` by name: measured-verifiers would see none."
        )
    print("verifiers writes each episode through runner.append_episode, which measured-verifiers wraps.")


if __name__ == "__main__":
    main()
