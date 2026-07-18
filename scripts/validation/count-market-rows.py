import argparse
import json
import os
from pathlib import Path


def market_row_count(path: Path) -> int:
    if not path.exists() or not path.stat().st_size:
        return 0

    data = json.loads(path.read_text(encoding="utf-8"))
    return (
        len(data.get("backgrounds") or [])
        + len(data.get("failed") or [])
        + len(data.get("skipped") or [])
    )


def write_github_output(name: str, value: int) -> None:
    output_path = os.environ.get("GITHUB_OUTPUT")
    if not output_path:
        return

    with Path(output_path).open("a", encoding="utf-8") as output:
        output.write(f"{name}={value}\n")


def main() -> int:
    parser = argparse.ArgumentParser(description="Count stored Market background rows.")
    parser.add_argument(
        "path",
        nargs="?",
        default="data/raw/market/backgrounds.json",
        help="Path to data/raw/market/backgrounds.json.",
    )
    args = parser.parse_args()

    count = market_row_count(Path(args.path))
    print(f"Market row count: {count}")
    write_github_output("count", count)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
