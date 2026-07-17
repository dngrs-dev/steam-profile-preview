import argparse
import sys
import json
import time
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen

MARKET_ORIGIN = "https://steamcommunity.com"
MARKET_RENDER_URL = f"{MARKET_ORIGIN}/market/search/render/"
DEFAULT_OUTPUT = Path(__file__).resolve().parents[2] / "data" / "bg" / "market.json"
DEFAULT_PAGE_SIZE = 10
DEFAULT_DELAY = 2.0
DEFAULT_RETRY_DELAY = 60.0
DEFAULT_MAX_RETRIES = 5
DEFAULT_MAX_FAILED_ATTEMPTS = 3

def build_market_url(start: int, count: int) -> str:
    params = [
        ("query", ""),
        ("start", str(start)),
        ("count", str(count)),
        ("search_descriptions", "0"),
        ("sort_column", "popular"),
        ("sort_dir", "desc"),
        ("appid", "753"),
        ("category_753_item_class[]", "tag_item_class_3"),
        ("norender", "1"),
    ]
    return f"{MARKET_RENDER_URL}?{urlencode(params)}"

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

def economy_image_url(icon_url: str, size: str = "360fx360f") -> str:
    if not icon_url:
        return ""
    if icon_url.startswith("http"):
        return icon_url
    return f"https://community.fastly.steamstatic.com/economy/image/{icon_url}/{size}"
    
def market_listing_url(market_hash_name: str) -> str:
    return f"{MARKET_ORIGIN}/market/listings/753/{quote(market_hash_name, safe='')}"

def normalize_background(result: dict[str, Any]) -> dict[str, Any] | None:
    description = result.get("asset_description", {})
    item_type = description.get("type", "")
    
    if int(description.get("appid", 0)) != 753 or "Profile Background" not in item_type:
        return None
    
    market_hash_name = (
        description.get("market_hash_name")
        or description.get("market_name")
        or description.get("name")
        or result.get("hash_name")
        or result.get("strHash")
        or ""
    )
    
    if not market_hash_name:
        return None
    
    icon_url = (
        description.get("icon_url_large")
        or description.get("icon_url")
        or ""
    )
    
    return {
        "id": description.get("classid", market_hash_name),
        "appid": 753,
        "classid": description.get("classid", ""),
        "name": description.get("market_name") or description.get("name") or result.get("name") or market_hash_name,
        "market_hash_name": market_hash_name,
        "type": item_type,
        "sell_listings": result.get("sell_listings") or result.get("cSellOrders"),
        "min_sell_price": result.get("sell_price_text") or result.get("strMinSellSubtotal") or "",
        "sale_price": result.get("sale_price_text") or "",
        "thumbnail_url": economy_image_url(icon_url, "96fx96f"),
        "preview_url": economy_image_url(icon_url, "1920x1080f"),
        "market_url": market_listing_url(market_hash_name),
    }

def failure_key(result: dict[str, Any], start: int, offset: int) -> str:
    row = start + offset
    description = result.get("asset_description", {})
    if isinstance(description, dict):
        classid = description.get("classid")
        if classid:
            return f"failed:{row}:classid:{classid}"

        market_hash_name = (
            description.get("market_hash_name")
            or description.get("market_name")
            or description.get("name")
        )
        if market_hash_name:
            return f"failed:{row}:market:{market_hash_name}"

    hash_name = result.get("hash_name") or result.get("strHash")
    if hash_name:
        return f"failed:{row}:hash:{hash_name}"

    return f"failed:{row}:position"

def skipped_key(background: dict[str, Any], start: int, offset: int) -> str:
    return f"skipped:{start + offset}:duplicate:{background.get('id') or background.get('market_hash_name')}"

def failure_reason(result: dict[str, Any]) -> str:
    description = result.get("asset_description")
    if not isinstance(description, dict):
        return "missing_asset_description"

    if int(description.get("appid", 0)) != 753:
        return "unexpected_appid"

    item_type = description.get("type", "")
    if "Profile Background" not in item_type:
        return "not_profile_background"

    market_hash_name = (
        description.get("market_hash_name")
        or description.get("market_name")
        or description.get("name")
        or result.get("hash_name")
        or result.get("strHash")
        or ""
    )
    if not market_hash_name:
        return "missing_market_hash_name"

    return "unknown_normalization_failure"

def failed_result_summary(
    result: dict[str, Any],
    start: int,
    offset: int,
    attempts: int,
    reason: str,
    error: str | None = None,
) -> dict[str, Any]:
    description = result.get("asset_description", {})
    if not isinstance(description, dict):
        description = {}

    market_hash_name = (
        description.get("market_hash_name")
        or description.get("market_name")
        or description.get("name")
        or result.get("hash_name")
        or result.get("strHash")
        or ""
    )

    failed: dict[str, Any] = {
        "id": failure_key(result, start, offset),
        "attempts": attempts,
        "reason": reason,
        "last_start": start,
        "last_offset": offset,
        "last_seen_at": datetime.now(timezone.utc).isoformat(),
        "appid": description.get("appid"),
        "classid": description.get("classid", ""),
        "name": description.get("market_name") or description.get("name") or result.get("name") or market_hash_name,
        "market_hash_name": market_hash_name,
        "type": description.get("type", ""),
    }

    if error:
        failed["last_error"] = error

    return failed

def skipped_result_summary(
    background: dict[str, Any],
    start: int,
    offset: int,
    duplicate_of: str,
) -> dict[str, Any]:
    return {
        "id": skipped_key(background, start, offset),
        "reason": "duplicate_background",
        "duplicate_of": duplicate_of,
        "last_start": start,
        "last_offset": offset,
        "last_seen_at": datetime.now(timezone.utc).isoformat(),
        "appid": background.get("appid"),
        "classid": background.get("classid", ""),
        "name": background.get("name", ""),
        "market_hash_name": background.get("market_hash_name", ""),
        "type": background.get("type", ""),
    }
    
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
    backgrounds = existing.get("backgrounds")
    failed = existing.get("failed", [])
    skipped = existing.get("skipped", [])
    saved_count = len(backgrounds) if isinstance(backgrounds, list) else 0
    failed_count = len(failed) if isinstance(failed, list) else 0
    skipped_count = len(skipped) if isinstance(skipped, list) else 0
    covered_count = saved_count + failed_count + skipped_count
    target_count = int(metadata.get("target_count") or total_count)
    processed_complete = int(metadata.get("next_start") or 0) >= min(total_count, target_count)
    
    return (
        metadata.get("total_count") == total_count
        and metadata.get("status") == "complete"
        and isinstance(backgrounds, list)
        and (covered_count >= min(total_count, target_count) or processed_complete)
    )
    
def save_market_json(
    path: Path,
    total_count: int,
    page_size: int,
    backgrounds: list[dict[str, Any]],
    failed: list[dict[str, Any]],
    skipped: list[dict[str, Any]],
    target_count: int,
    status: str,
    next_start: int,
    max_failed_attempts: int,
    failed_start: int | None = None,
    error: str | None = None,
) -> None:
    processed_count = min(next_start, target_count)
    failed_count = len(failed)
    skipped_count = len(skipped)
    covered_count = len(backgrounds) + failed_count + skipped_count
    metadata: dict[str, Any] = {
        "source": MARKET_RENDER_URL,
        "category": "tag_item_class_3",
        "appid": 753,
        "total_count": total_count,
        "target_count": target_count,
        "saved_count": len(backgrounds),
        "failed_count": failed_count,
        "skipped_count": skipped_count,
        "covered_count": covered_count,
        "processed_count": processed_count,
        "remaining_count": max(target_count - covered_count, 0),
        "page_size": page_size,
        "next_start": next_start,
        "max_failed_attempts": max_failed_attempts,
        "status": status,
        "last_updated": datetime.now(timezone.utc).isoformat(),
    }
    
    if failed_start is not None:
        metadata["failed_start"] = failed_start
    if error:
        metadata["last_error"] = error
    
    payload = {
        "metadata": metadata,
        "backgrounds": backgrounds,
        "failed": failed,
        "skipped": skipped,
    }
    
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="\n") as file:
        json.dump(payload, file, ensure_ascii=False, indent=2)
        file.write("\n")
        
def download_backgrounds(
    output: Path,
    page_size: int,
    delay: float,
    force: bool,
    limit: int | None,
    max_retries: int,
    retry_delay: float,
    max_failed_attempts: int,
) -> None:
    print("Fetching first page...")
    first_page = fetch_json(build_market_url(0, page_size), max_retries, retry_delay)
    total_count = int(first_page.get("total_count") or first_page.get("searchdata", {}).get("total_count") or 0)
    
    if total_count <= 0:
        raise RuntimeError("Returned total count is zero or invalid.")
    
    print(f"Trying to load {total_count} backgrounds.")
    
    existing = load_existing(output) or {}
    if not force and existing_is_complete(existing, total_count):
        saved_count = len(existing.get("backgrounds", []))
        print(f"{output} already contains {saved_count}/{total_count} backgrounds; skipping download.")
        return
    
    target_count = min(total_count, limit) if limit else total_count
    by_id: dict[str, dict[str, Any]] = {}
    failed_by_id: dict[str, dict[str, Any]] = {}
    skipped_by_id: dict[str, dict[str, Any]] = {}
    metadata = {}
    if not force and isinstance(existing, dict):
        metadata = existing.get("metadata", {})
    same_total_count = metadata.get("total_count") == total_count
    
    if not force:
        for background in existing.get("backgrounds", []):
            if isinstance(background, dict) and background.get("id"):
                by_id[background["id"]] = background
        
        if by_id:
            print(f"Loaded existing items: {len(by_id)}/{target_count}")

        if same_total_count:
            for failed in existing.get("failed", []):
                if isinstance(failed, dict) and failed.get("id"):
                    failed_by_id[failed["id"]] = failed

            if failed_by_id:
                print(f"Loaded failed items: {len(failed_by_id)}/{target_count}")

            for skipped in existing.get("skipped", []):
                if isinstance(skipped, dict) and skipped.get("id"):
                    skipped_by_id[skipped["id"]] = skipped

            if skipped_by_id:
                print(f"Loaded skipped duplicate rows: {len(skipped_by_id)}/{target_count}")
        elif metadata:
            print("Total count changed; rescanning market rows instead of using old failed/skipped row state.")
    
    def add_page(data: dict[str, Any], page_start: int) -> dict[str, int]:
        stats = {"saved": 0, "failed": 0, "skipped": 0, "duplicates": 0}

        for offset, result in enumerate(data.get("results", [])):
            failed_id = failure_key(result, page_start, offset)
            failed_item = failed_by_id.get(failed_id)
            if failed_item and int(failed_item.get("attempts") or 0) >= max_failed_attempts:
                stats["skipped"] += 1
                continue

            background = normalize_background(result)
            if not background:
                attempts = int(failed_item.get("attempts") or 0) + 1 if failed_item else 1
                failed_by_id[failed_id] = failed_result_summary(
                    result,
                    page_start,
                    offset,
                    attempts,
                    failure_reason(result),
                )
                stats["failed"] += 1
                continue

            failed_by_id.pop(failed_id, None)

            if background["id"] in by_id:
                skipped_id = skipped_key(background, page_start, offset)
                skipped_by_id[skipped_id] = skipped_result_summary(
                    background,
                    page_start,
                    offset,
                    duplicate_of=background["id"],
                )
                stats["duplicates"] += 1
                continue

            by_id[background["id"]] = background
            stats["saved"] += 1

        return stats
                
    first_page_step = int(first_page.get("pagesize") or len(first_page.get("results", [])) or page_size)
    if first_page_step != page_size:
        print(f"Steam returned pagesize={first_page_step} even though count={page_size} was requested.")

    can_resume = same_total_count and metadata.get("page_size") == page_size
    resume_start = (
        metadata.get("next_start") or metadata.get("failed_start")
        if can_resume
        else first_page_step
    )
    start = max(first_page_step, int(resume_start or 0))

    should_process_first_page = force or not by_id or not can_resume or int(metadata.get("next_start") or 0) <= first_page_step
    if should_process_first_page:
        first_stats = add_page(first_page, 0)
        if first_stats["failed"] or first_stats["skipped"] or first_stats["duplicates"]:
            print(
                "First page skipped: "
                f"failed={first_stats['failed']}, "
                f"duplicates={first_stats['duplicates']}, "
                f"max-attempt-skipped={first_stats['skipped']}."
            )
    else:
        print("Keeping already saved first page data from existing JSON.")

    print(
        f"Saved in memory: {len(by_id)}/{target_count}; "
        f"failed: {len(failed_by_id)}; skipped: {len(skipped_by_id)}"
    )
    
    if start > first_page_step:
        print(f"Resuming from market start={start}")
    
    while start < target_count:
        time.sleep(delay)
        request_count = min(page_size, target_count - start)
        print(f"Fetching {start}-{min(start + first_page_step, target_count)} (request count={request_count})...")
        
        try:
            page = fetch_json(build_market_url(start, request_count), max_retries, retry_delay)
        except Exception as error:
            backgrounds = list(by_id.values())
            failed = list(failed_by_id.values())
            skipped = list(skipped_by_id.values())
            save_market_json(
                output,
                total_count,
                page_size,
                backgrounds,
                failed,
                skipped,
                target_count,
                status="partial",
                next_start=start,
                max_failed_attempts=max_failed_attempts,
                failed_start=start,
                error=str(error),
            )
            print(f"Saved partial progress at start={start} to {output}", file=sys.stderr)
            raise
        
        results = page.get("results", [])
        
        if not results:
            print("No more results returned; stopping.")
            break
        
        page_stats = add_page(page, start)
        if page_stats["failed"] or page_stats["skipped"] or page_stats["duplicates"]:
            print(
                "Page skipped: "
                f"failed={page_stats['failed']}, "
                f"duplicates={page_stats['duplicates']}, "
                f"max-attempt-skipped={page_stats['skipped']}."
            )
        print(
            f"Saved in memory: {len(by_id)}/{target_count}; "
            f"failed: {len(failed_by_id)}; skipped: {len(skipped_by_id)}"
        )
        
        page_step = int(page.get("pagesize") or len(results) or page_size)
        start += max(page_step, 1)
        save_market_json(
            output,
            total_count,
            page_size,
            list(by_id.values()),
            list(failed_by_id.values()),
            list(skipped_by_id.values()),
            target_count,
            "partial",
            start,
            max_failed_attempts,
        )
        
    backgrounds = list(by_id.values())[:target_count]
    failed = list(failed_by_id.values())
    skipped = list(skipped_by_id.values())
    covered_count = len(backgrounds) + len(failed) + len(skipped)
    status = "complete" if start >= target_count or covered_count >= target_count else "partial"
    save_market_json(output, total_count, page_size, backgrounds, failed, skipped, target_count, status, start, max_failed_attempts)
    print(
        f"Wrote {len(backgrounds)} backgrounds, {len(failed)} failed items, "
        f"and {len(skipped)} skipped duplicate rows to {output}"
    )
    
    if covered_count < target_count and start < target_count:
        print(
            f"Warning: only {covered_count} items are covered "
            f"({len(backgrounds)} saved + {len(failed)} failed + {len(skipped)} skipped), "
            f"but {target_count} were expected.",
            file=sys.stderr,
        )

def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Parse Steam market data for profile backgrounds.")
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
        "--max-failed-attempts",
        type=int,
        default=DEFAULT_MAX_FAILED_ATTEMPTS,
        help="Skip already failed market items after this many normalization attempts.",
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
        download_backgrounds(
            output=args.output,
            page_size=args.page_size,
            delay=args.delay,
            force=args.force,
            limit=args.limit,
            max_retries=args.max_retries,
            retry_delay=args.retry_delay,
            max_failed_attempts=args.max_failed_attempts,
        )
    except Exception as error:
        print(f"Error: {error}", file=sys.stderr)
        return 1
    
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
