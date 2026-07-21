import json
import time
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen


PROJECT_ROOT = Path(__file__).resolve().parents[2]
DATA_RAW_DIR = PROJECT_ROOT / "data" / "raw"

DEFAULT_DELAY = 2.0
DEFAULT_RETRY_DELAY = 60.0
DEFAULT_MAX_RETRIES = 5
DATA_KEY = "data"

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/125.0 Safari/537.36"
)

def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def safe_int(value: Any, default: int = 0) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def first_text(mapping: dict[str, Any], *keys: str) -> str:
    for key in keys:
        value = mapping.get(key)
        if value not in (None, ""):
            return str(value)
    return ""


def optional_int(value: Any) -> int | None:
    if value in (None, ""):
        return None

    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def compact_item(item: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in item.items() if value not in (None, "")}


def stored_items(payload: dict[str, Any], key: str = DATA_KEY) -> list[Any]:
    items = payload.get(key)
    return items if isinstance(items, list) else []


def retry_after_seconds(error: HTTPError) -> float | None:
    retry_after = error.headers.get("Retry-After")
    if not retry_after:
        return None

    try:
        return float(retry_after)
    except ValueError:
        try:
            retry_date = parsedate_to_datetime(retry_after)
        except (TypeError, ValueError):
            return None

        if retry_date.tzinfo is None:
            retry_date = retry_date.replace(tzinfo=timezone.utc)

        return max((retry_date - datetime.now(timezone.utc)).total_seconds(), 0)


def fetch_json(url: str, max_retries: int, retry_delay: float) -> dict[str, Any]:
    request = Request(
        url,
        headers={
            "Accept": "application/json,text/plain,*/*",
            "User-Agent": USER_AGENT,
        },
    )

    last_error: Exception | None = None

    for attempt in range(1, max_retries + 1):
        try:
            with urlopen(request, timeout=30) as response:
                charset = response.headers.get_content_charset() or "utf-8"
                data = json.loads(response.read().decode(charset))
                if not isinstance(data, dict):
                    raise RuntimeError("JSON response was not an object.")
                return data
        except (HTTPError, URLError, TimeoutError, json.JSONDecodeError, RuntimeError) as error:
            last_error = error
            if attempt == max_retries:
                break

            if isinstance(error, HTTPError) and error.code == 429:
                wait_seconds = retry_after_seconds(error) or retry_delay * attempt
                print(
                    f"Rate limited by Steam; waiting {wait_seconds:.0f}s "
                    f"before retry {attempt + 1}/{max_retries}..."
                )
            else:
                wait_seconds = attempt * 1.5

            time.sleep(wait_seconds)

    raise RuntimeError(f"Could not fetch {url}: {last_error}") from last_error


def load_json_object(path: Path) -> dict[str, Any] | None:
    if not path.exists() or path.stat().st_size == 0:
        return None

    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None

    return data if isinstance(data, dict) else None


def write_json_object(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="\n") as file:
        json.dump(payload, file, ensure_ascii=False, indent=2)
        file.write("\n")


def response_body(data: dict[str, Any]) -> dict[str, Any]:
    response = data.get("response", {})
    return response if isinstance(response, dict) else {}
