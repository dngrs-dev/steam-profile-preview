import argparse
import json
import sys
import time
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

POINTS_SHOP_SOURCE_URL = "https://store.steampowered.com/points/shop/c/backgrounds/cluster/2"
POINTS_SHOP_API_URL = "https://api.steampowered.com/ILoyaltyRewardsService/QueryRewardItems/v1/"
COMMUNITY_ITEM_CLASS_MINI_PROFILE_BACKGROUND = 13
COMMUNITY_ASSET_BASE_URL = "https://shared.fastly.steamstatic.com/community_assets/images/items"
DEFAULT_OUTPUT = Path(__file__).resolve().parents[2] / "data" / "mini-profile" / "points.json"
DEFAULT_PAGE_SIZE = 100
DEFAULT_DELAY = 2.0
DEFAULT_RETRY_DELAY = 60.0
DEFAULT_MAX_RETRIES = 5


def build_points_shop_url(count: int, cursor: str | None, language: str) -> str:
    request_body: dict[str, Any] = {
        "community_item_classes": [COMMUNITY_ITEM_CLASS_MINI_PROFILE_BACKGROUND],
        "count": count,
        "language": language,
    }

    if cursor:
        request_body["cursor"] = cursor

    return f"{POINTS_SHOP_API_URL}?{urlencode({'input_json': json.dumps(request_body), 'format': 'json'})}"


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
            "User-Agent": (
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 (KHTML, like Gecko) "
                "Chrome/125.0 Safari/537.36"
            ),
        },
    )

    last_error: Exception | None = None

    for attempt in range(1, max_retries + 1):
        try:
            with urlopen(request, timeout=30) as response:
                charset = response.headers.get_content_charset() or "utf-8"
                return json.loads(response.read().decode(charset))
        except (HTTPError, URLError, TimeoutError, json.JSONDecodeError) as error:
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


def community_asset_url(appid: int, filename: str | None) -> str:
    if not filename:
        return ""
    if filename.startswith("http"):
        return filename
    return f"{COMMUNITY_ASSET_BASE_URL}/{appid}/{filename}"


def normalize_mini_profile_background(definition: dict[str, Any]) -> dict[str, Any] | None:
    if int(definition.get("community_item_class", 0)) != COMMUNITY_ITEM_CLASS_MINI_PROFILE_BACKGROUND:
        return None

    item_data = definition.get("community_item_data", {})
    if not isinstance(item_data, dict):
        return None

    appid = int(definition.get("appid", 0))
    defid = definition.get("defid")
    item_type = definition.get("community_item_type")

    if not appid or defid is None or item_type is None:
        return None

    image_small = community_asset_url(appid, item_data.get("item_image_small"))
    image_large = community_asset_url(appid, item_data.get("item_image_large"))

    return {
        "id": str(defid),
        "defid": defid,
        "appid": appid,
        "community_item_class": definition.get("community_item_class"),
        "community_item_type": item_type,
        "name": item_data.get("item_name") or definition.get("internal_description") or "",
        "title": item_data.get("item_title") or item_data.get("item_name") or "",
        "description": item_data.get("item_description") or "",
        "point_cost": definition.get("point_cost") or "",
        "quantity": definition.get("quantity") or "",
        "active": bool(definition.get("active")),
        "animated": bool(item_data.get("animated")),
        "thumbnail_url": image_small or image_large,
        "preview_url": image_large or image_small,
        "image_small": image_small,
        "image_large": image_large,
        "movie_webm": community_asset_url(appid, item_data.get("item_movie_webm")),
        "movie_mp4": community_asset_url(appid, item_data.get("item_movie_mp4")),
        "movie_webm_small": community_asset_url(appid, item_data.get("item_movie_webm_small")),
        "movie_mp4_small": community_asset_url(appid, item_data.get("item_movie_mp4_small")),
        "timestamp_created": definition.get("timestamp_created"),
        "timestamp_updated": definition.get("timestamp_updated"),
        "timestamp_available": definition.get("timestamp_available"),
        "timestamp_available_end": definition.get("timestamp_available_end"),
    }


def response_body(data: dict[str, Any]) -> dict[str, Any]:
    response = data.get("response", {})
    if not isinstance(response, dict):
        return {}
    return response


def load_existing(path: Path) -> dict[str, Any] | None:
    if not path.exists() or path.stat().st_size == 0:
        return None

    try:
        with path.open("r", encoding="utf-8") as file:
            data = json.load(file)
    except (OSError, json.JSONDecodeError):
        return None

    return data if isinstance(data, dict) else None


def existing_is_complete(existing: dict[str, Any] | None, total_count: int) -> bool:
    if not existing:
        return False

    metadata = existing.get("metadata", {})
    mini_profile_backgrounds = existing.get("mini_profile_backgrounds")

    return (
        metadata.get("total_count") == total_count
        and metadata.get("status") == "complete"
        and isinstance(mini_profile_backgrounds, list)
        and len(mini_profile_backgrounds) >= total_count
    )


def save_points_shop_json(
    path: Path,
    total_count: int,
    page_size: int,
    mini_profile_backgrounds: list[dict[str, Any]],
    target_count: int,
    status: str,
    next_cursor: str | None,
    language: str,
    failed_cursor: str | None = None,
    error: str | None = None,
) -> None:
    metadata: dict[str, Any] = {
        "source": POINTS_SHOP_SOURCE_URL,
        "api_source": POINTS_SHOP_API_URL,
        "category": "animated_mini_profile_backgrounds",
        "community_item_class": COMMUNITY_ITEM_CLASS_MINI_PROFILE_BACKGROUND,
        "total_count": total_count,
        "target_count": target_count,
        "saved_count": len(mini_profile_backgrounds),
        "animated_count": sum(1 for background in mini_profile_backgrounds if background.get("animated")),
        "page_size": page_size,
        "next_cursor": next_cursor,
        "language": language,
        "status": status,
        "last_updated": datetime.now(timezone.utc).isoformat(),
    }

    if failed_cursor is not None:
        metadata["failed_cursor"] = failed_cursor
    if error:
        metadata["last_error"] = error

    payload = {
        "metadata": metadata,
        "mini_profile_backgrounds": mini_profile_backgrounds,
    }

    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="\n") as file:
        json.dump(payload, file, ensure_ascii=False, indent=2)
        file.write("\n")


def download_mini_profile_backgrounds(
    output: Path,
    page_size: int,
    delay: float,
    force: bool,
    limit: int | None,
    max_retries: int,
    retry_delay: float,
    language: str,
) -> None:
    print("Fetching first page...")
    first_page = response_body(fetch_json(build_points_shop_url(page_size, None, language), max_retries, retry_delay))
    total_count = int(first_page.get("total_count") or 0)

    if total_count <= 0:
        raise RuntimeError("Returned total count is zero or invalid.")

    print(f"Trying to load {total_count} Points Shop animated mini-profile backgrounds.")

    existing = load_existing(output) or {}
    if not force and existing_is_complete(existing, total_count):
        saved_count = len(existing.get("mini_profile_backgrounds", []))
        print(f"{output} already contains {saved_count}/{total_count} mini-profile backgrounds; skipping download.")
        return

    target_count = min(total_count, limit) if limit else total_count
    by_id: dict[str, dict[str, Any]] = {}
    metadata = {}
    if not force and isinstance(existing, dict):
        metadata = existing.get("metadata", {})
    same_total_count = metadata.get("total_count") == total_count

    if not force:
        for background in existing.get("mini_profile_backgrounds", []):
            if isinstance(background, dict) and background.get("id"):
                by_id[background["id"]] = background

        if by_id:
            print(f"Loaded existing items: {len(by_id)}/{target_count}")

    def add_page(page: dict[str, Any]) -> None:
        for definition in page.get("definitions", []):
            background = normalize_mini_profile_background(definition)
            if background:
                by_id[background["id"]] = background

    add_page(first_page)
    print(f"Saved in memory: {len(by_id)}/{target_count}")

    next_cursor = first_page.get("next_cursor")
    can_resume = (
        not force
        and same_total_count
        and metadata.get("page_size") == page_size
        and metadata.get("language") == language
    )
    if can_resume and metadata.get("next_cursor"):
        next_cursor = metadata.get("next_cursor")
        print("Resuming from saved cursor.")

    while next_cursor and len(by_id) < target_count:
        time.sleep(delay)
        print(f"Fetching after cursor; saved {len(by_id)}/{target_count}...")

        try:
            page = response_body(fetch_json(build_points_shop_url(page_size, next_cursor, language), max_retries, retry_delay))
        except Exception as error:
            mini_profile_backgrounds = list(by_id.values())
            save_points_shop_json(
                output,
                total_count,
                page_size,
                mini_profile_backgrounds,
                target_count,
                status="partial",
                next_cursor=next_cursor,
                language=language,
                failed_cursor=next_cursor,
                error=str(error),
            )
            print(f"Saved partial progress at cursor={next_cursor} to {output}", file=sys.stderr)
            raise

        definitions = page.get("definitions", [])
        if not definitions:
            print("No more definitions returned; stopping.")
            break

        add_page(page)
        next_cursor = page.get("next_cursor")
        print(f"Saved in memory: {len(by_id)}/{target_count}")
        save_points_shop_json(output, total_count, page_size, list(by_id.values()), target_count, "partial", next_cursor, language)

    mini_profile_backgrounds = list(by_id.values())[:target_count]
    status = "complete" if len(mini_profile_backgrounds) >= target_count or not next_cursor else "partial"
    save_points_shop_json(output, total_count, page_size, mini_profile_backgrounds, target_count, status, next_cursor, language)
    print(f"Wrote {len(mini_profile_backgrounds)} mini-profile backgrounds to {output}")

    if len(mini_profile_backgrounds) < target_count:
        print(
            f"Warning: only {len(mini_profile_backgrounds)} mini-profile backgrounds were saved, "
            f"but {target_count} were expected.",
            file=sys.stderr,
        )


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Parse Steam Points Shop animated mini-profile backgrounds.")
    parser.add_argument(
        "-o", "--output", type=Path, default=DEFAULT_OUTPUT, help="Output JSON file path."
    )
    parser.add_argument(
        "-p", "--page-size", type=int, default=DEFAULT_PAGE_SIZE, help="Number of items per page to fetch."
    )
    parser.add_argument(
        "-d", "--delay", type=float, default=DEFAULT_DELAY, help="Delay in seconds between requests."
    )
    parser.add_argument(
        "--retry-delay", type=float, default=DEFAULT_RETRY_DELAY, help="Base delay in seconds after HTTP 429."
    )
    parser.add_argument(
        "--max-retries", type=int, default=DEFAULT_MAX_RETRIES, help="Maximum retries for each request."
    )
    parser.add_argument(
        "--language", default="english", help="Steam localization language."
    )
    parser.add_argument(
        "-f", "--force", action="store_true", default=False, help="Force re-download even if existing data is complete."
    )
    parser.add_argument(
        "-l", "--limit", type=int, help="Limit the number of items to download for testing."
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()

    try:
        download_mini_profile_backgrounds(
            output=args.output,
            page_size=args.page_size,
            delay=args.delay,
            force=args.force,
            limit=args.limit,
            max_retries=args.max_retries,
            retry_delay=args.retry_delay,
            language=args.language,
        )
    except Exception as error:
        print(f"Error: {error}", file=sys.stderr)
        return 1

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
