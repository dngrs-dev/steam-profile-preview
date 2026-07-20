import json
import subprocess
from pathlib import Path


POINTS_FILES = [
    ("data/raw/points-shop/backgrounds.json", ("data", "backgrounds")),
    ("data/raw/points-shop/avatars.json", ("data", "avatars")),
    ("data/raw/points-shop/frames.json", ("data", "frames")),
    ("data/raw/points-shop/mini-profiles.json", ("data", "mini_profile_backgrounds")),
]


def load_current(path: str) -> dict:
    with Path(path).open("r", encoding="utf-8") as file:
        return json.load(file)


def load_head(path: str) -> dict | None:
    try:
        content = subprocess.check_output(
            ["git", "show", f"HEAD:{path}"],
            text=True,
            encoding="utf-8",
        )
    except subprocess.CalledProcessError:
        return None

    return json.loads(content)


def item_count(data: dict, item_keys: tuple[str, ...]) -> int:
    if not isinstance(data, dict):
        return 0

    for item_key in item_keys:
        items = data.get(item_key)
        if isinstance(items, list):
            return len(items)

    return 0


def has_normalized_data_key(data: dict) -> bool:
    return isinstance(data, dict) and isinstance(data.get("data"), list)


def restore_from_head(path: str) -> None:
    subprocess.run(["git", "restore", "--source=HEAD", "--", path], check=True)


def main() -> int:
    restored = []
    kept = []

    for path, item_keys in POINTS_FILES:
        if not Path(path).exists():
            continue

        current = load_current(path)
        current_count = item_count(current, item_keys)
        previous = load_head(path)

        if previous is None:
            if current_count > 0:
                print(f"{path}: new file with {current_count} items; keeping.")
                kept.append(path)
            continue

        previous_count = item_count(previous, item_keys)
        if current_count > previous_count:
            print(f"{path}: item count increased {previous_count}->{current_count}; keeping.")
            kept.append(path)
            continue

        if has_normalized_data_key(current) and not has_normalized_data_key(previous):
            print(f"{path}: normalized data key added; keeping.")
            kept.append(path)
            continue

        print(
            f"{path}: item count did not increase "
            f"({previous_count}->{current_count}); restoring HEAD version."
        )
        restore_from_head(path)
        restored.append(path)

    if kept:
        print("Kept files:")
        for path in kept:
            print(f"- {path}")

    if restored:
        print("Restored files without item growth:")
        for path in restored:
            print(f"- {path}")

    if not kept and not restored:
        print("No Points Shop data files changed.")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
