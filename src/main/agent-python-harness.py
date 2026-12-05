"""Run the exported solve function inside the Agent execution sandbox."""

from contextlib import redirect_stdout
from importlib.util import module_from_spec, spec_from_file_location
import json
import sys


def main():
    args = json.load(sys.stdin)
    if not isinstance(args, list):
        raise ValueError("The input must be a JSON array of arguments")

    spec = spec_from_file_location("shiping_solution", sys.argv[1])
    if spec is None or spec.loader is None:
        raise ValueError("Could not load solution.py")
    module = module_from_spec(spec)
    sys.modules[spec.name] = module

    # The broker reads one JSON value from stdout. Put solution logs on stderr.
    with redirect_stdout(sys.stderr):
        spec.loader.exec_module(module)
        solve = getattr(module, "solve", None)
        if not callable(solve):
            raise TypeError("solution.py must define a callable solve function")
        result = json.dumps(solve(*args), allow_nan=False)
    print(result)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"{type(error).__name__}: {error}", file=sys.stderr)
        sys.exit(1)
