import argparse
import re
import sys
import time
from html import unescape
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlencode

from common import (
    DATA_KEY,
    DATA_RAW_DIR,
    DEFAULT_MAX_RETRIES,
    compact_item,
    fetch_json,
    first_text,
    load_json_object,
    now_iso,
    optional_int,
    safe_int,
    stored_items,
    write_json_object,
)


MARKET_SEARCH_RENDER_URL = "https://steamcommunity.com/market/search/render/"
ECONOMY_IMAGE_BASE_URL = "https://community.fastly.steamstatic.com/economy/image"
MARKET_APP_ID = 753
PROFILE_BACKGROUND_CLASS = 3
PROFILE_BACKGROUND_TAG = "tag_item_class_3"
DEFAULT_OUTPUT = DATA_RAW_DIR / "market" / "backgrounds.json"
DEFAULT_REQUESTED_PAGE_SIZE = 100
DEFAULT_MARKET_DELAY = 3.5
DEFAULT_MARKET_RETRY_DELAY = 120.0
CHECKPOINT_EVERY_PAGES = 100
PROGRESS_EVERY_PAGES = 25
ANIMATED_IMAGE_EXTENSIONS = (".apng", ".gif", ".webp")

HTML_BREAK_RE = re.compile(r"<br\s*/?>", re.IGNORECASE)
HTML_TAG_RE = re.compile(r"<[^>]+>")
GAME_APP_RE = re.compile(r"^app_(\d+)$")


def build_market_search_url(
    start: int,
    count: int,
    query: str,
    sort_column: str,
    sort_dir: str,
    language: str,
    currency: int,
    search_descriptions: bool,
) -> str:
    params: list[tuple[str, Any]] = [
        ("query", query),
        ("start", start),
        ("count", count),
        ("search_descriptions", 1 if search_descriptions else 0),
        ("sort_column", sort_column),
        ("sort_dir", sort_dir),
        ("appid", MARKET_APP_ID),
        ("category_753_item_class[]", PROFILE_BACKGROUND_TAG),
        ("norender", 1),
        ("l", language),
        ("currency", currency),
    ]
    return f"{MARKET_SEARCH_RENDER_URL}?{urlencode(params)}"


def fetch_market_page(
    start: int,
    count: int,
    query: str,
    sort_column: str,
    sort_dir: str,
    language: str,
    currency: int,
    search_descriptions: bool,
    max_retries: int,
    retry_delay: float,
) -> dict[str, Any]:
    url = build_market_search_url(
        start=start,
        count=count,
        query=query,
        sort_column=sort_column,
        sort_dir=sort_dir,
        language=language,
        currency=currency,
        search_descriptions=search_descriptions,
    )
    data = fetch_json(url, max_retries, retry_delay)

    if data.get("success") is False:
        message = first_text(data, "message", "error") or "Steam reported an unsuccessful market search."
        raise RuntimeError(f"{message} start={start}")

    return data


def market_image_url(value: Any) -> str:
    if not value:
        return ""

    text = str(value)
    if text.startswith("http"):
        return text
    return f"{ECONOMY_IMAGE_BASE_URL}/{quote(text, safe='/')}"


def clean_price_text(value: Any) -> str:
    if value in (None, ""):
        return ""

    text = str(value).strip()
    lowered = text.lower()
    prefix = "starting at:"
    if lowered.startswith(prefix):
        return text[len(prefix) :].strip()
    return text


def is_animated_image_url(url: str) -> bool:
    path = url.split("?", 1)[0].lower()
    return path.endswith(ANIMATED_IMAGE_EXTENSIONS)


def plain_text(value: Any) -> str:
    if value in (None, ""):
        return ""

    text = HTML_BREAK_RE.sub("\n", str(value))
    text = HTML_TAG_RE.sub("", text)
    text = unescape(text)
    text = re.sub(r"[ \t\r\f\v]+", " ", text)
    text = re.sub(r"\n\s*\n+", "\n", text)
    return text.strip()


def description_text(asset: dict[str, Any]) -> str:
    descriptions = asset.get("descriptions")
    if not isinstance(descriptions, list):
        return ""

    values: list[str] = []
    seen: set[str] = set()
    for description in descriptions:
        if not isinstance(description, dict):
            continue

        text = plain_text(description.get("value"))
        if text and text not in seen:
            values.append(text)
            seen.add(text)

    return "\n".join(values)


def asset_tags(asset: dict[str, Any]) -> list[dict[str, Any]]:
    tags = asset.get("tags")
    if not isinstance(tags, list):
        return []
    return [tag for tag in tags if isinstance(tag, dict)]


def tag_for_category(asset: dict[str, Any], category: str) -> dict[str, Any] | None:
    for tag in asset_tags(asset):
        if tag.get("category") == category:
            return tag
    return None


def game_tag(asset: dict[str, Any]) -> dict[str, Any] | None:
    return tag_for_category(asset, "Game")


def game_appid_from_asset(asset: dict[str, Any]) -> int | None:
    tag = game_tag(asset)
    if not tag:
        return None

    match = GAME_APP_RE.match(str(tag.get("internal_name") or ""))
    if not match:
        return None

    return optional_int(match.group(1))


def game_name_from_asset(asset: dict[str, Any]) -> str:
    tag = game_tag(asset)
    if not tag:
        return ""
    return first_text(tag, "localized_tag_name", "name", "internal_name")


def page_results(page: dict[str, Any]) -> list[Any]:
    results = page.get("results")
    return results if isinstance(results, list) else []


def page_total_count(page: dict[str, Any]) -> int:
    total_count = safe_int(page.get("total_count"))
    if total_count > 0:
        return total_count

    searchdata = page.get("searchdata")
    if isinstance(searchdata, dict):
        return safe_int(searchdata.get("total_count"))

    return 0


def actual_page_size(page: dict[str, Any]) -> int:
    results = page_results(page)
    page_size = safe_int(page.get("pagesize"))
    if page_size <= 0:
        searchdata = page.get("searchdata")
        if isinstance(searchdata, dict):
            page_size = safe_int(searchdata.get("pagesize"))

    return max(page_size, len(results), 1)


def next_start_for(page: dict[str, Any], requested_start: int) -> int:
    response_start = safe_int(page.get("start"), requested_start)
    return max(requested_start, response_start) + actual_page_size(page)


def normalize_saved_market_item(item: dict[str, Any]) -> dict[str, Any] | None:
    item_id = first_text(item, "id", "classid", "market_hash_name")
    if not item_id:
        return None

    name = first_text(item, "name", "market_name", "market_hash_name") or f"Item {item_id}"
    preview_url = first_text(item, "preview_url", "image_large", "thumbnail_url")
    thumbnail_url = first_text(item, "thumbnail_url", "image_small")
    market_hash_name = first_text(item, "market_hash_name")
    price_text = clean_price_text(first_text(item, "sale_price", "min_sell_price", "sell_price_text"))
    animated = bool(
        item.get("animated")
        or is_animated_image_url(thumbnail_url)
        or is_animated_image_url(preview_url)
    )

    normalized: dict[str, Any] = {
        "id": item_id,
        "classid": first_text(item, "classid"),
        "instanceid": first_text(item, "instanceid"),
        "appid": optional_int(item.get("appid")),
        "name": name,
        "description": first_text(item, "description"),
        "thumbnail_url": thumbnail_url,
        "preview_url": preview_url,
        "market_hash_name": market_hash_name,
        "market_name": first_text(item, "market_name"),
        "type": first_text(item, "type"),
        "game_name": first_text(item, "game_name"),
        "sale_price": price_text,
        "min_sell_price": price_text,
        "sell_price": optional_int(item.get("sell_price")),
        "sell_listings": optional_int(item.get("sell_listings")),
        "animated": True if animated else None,
    }

    return compact_item(normalized)


def normalize_market_result(result: dict[str, Any]) -> dict[str, Any] | None:
    asset = result.get("asset_description")
    if not isinstance(asset, dict):
        asset = {}

    market_hash_name = first_text(asset, "market_hash_name") or first_text(result, "hash_name")
    classid = first_text(asset, "classid")
    item_id = classid or market_hash_name
    if not item_id:
        return None

    name = first_text(result, "name") or first_text(asset, "name", "market_name") or market_hash_name
    icon_small = market_image_url(asset.get("icon_url"))
    icon_large = market_image_url(asset.get("icon_url_large"))
    preview_url = icon_large or icon_small
    thumbnail_url = icon_small if icon_small and icon_small != preview_url else ""
    community_appid = optional_int(asset.get("appid"))
    appid = game_appid_from_asset(asset)
    if appid is None and community_appid and community_appid != MARKET_APP_ID:
        appid = community_appid

    price_text = clean_price_text(first_text(result, "sale_price_text", "sell_price_text"))
    animated = bool(is_animated_image_url(thumbnail_url) or is_animated_image_url(preview_url))

    item: dict[str, Any] = {
        "id": item_id,
        "classid": classid,
        "instanceid": first_text(asset, "instanceid"),
        "appid": appid,
        "name": name,
        "description": description_text(asset),
        "thumbnail_url": thumbnail_url,
        "preview_url": preview_url,
        "market_hash_name": market_hash_name,
        "market_name": first_text(asset, "market_name"),
        "type": first_text(asset, "type"),
        "game_name": game_name_from_asset(asset),
        "sale_price": price_text,
        "min_sell_price": price_text,
        "sell_price": optional_int(result.get("sell_price")),
        "sell_listings": optional_int(result.get("sell_listings")),
        "animated": True if animated else None,
    }

    return compact_item(item)


def target_count_for(total_count: int, limit: int | None) -> int:
    if limit is not None:
        return min(total_count, limit)
    return total_count


def normalized_existing_items(existing: dict[str, Any]) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for item in stored_items(existing):
        if isinstance(item, dict):
            normalized = normalize_saved_market_item(item)
            if normalized:
                items.append(normalized)
    return items


def save_market_json(
    path: Path,
    total_count: int,
    page_size: int,
    requested_page_size: int,
    items: list[dict[str, Any]],
    target_count: int,
    status: str,
    next_start: int | None,
    query: str,
    sort_column: str,
    sort_dir: str,
    language: str,
    currency: int,
    search_descriptions: bool,
    failed_start: int | None = None,
    error: str | None = None,
) -> None:
    metadata: dict[str, Any] = {
        "category": "backgrounds",
        "source": "steam-market",
        "market_appid": MARKET_APP_ID,
        "community_item_class": PROFILE_BACKGROUND_CLASS,
        "total_count": total_count,
        "saved_count": len(items),
        "page_size": page_size,
        "requested_page_size": requested_page_size,
        "query": query,
        "search_descriptions": search_descriptions,
        "sort_column": sort_column,
        "sort_dir": sort_dir,
        "language": language,
        "currency": currency,
        "status": status,
        "updated_at": now_iso(),
    }

    if target_count != total_count:
        metadata["target_count"] = target_count
    if next_start is not None:
        metadata["next_start"] = next_start
    if failed_start is not None:
        metadata["failed_start"] = failed_start
    if error:
        metadata["last_error"] = error

    write_json_object(path, {"metadata": metadata, DATA_KEY: items})


def metadata_matches_request(
    metadata: dict[str, Any],
    query: str,
    sort_column: str,
    sort_dir: str,
    language: str,
    currency: int,
    search_descriptions: bool,
) -> bool:
    return (
        safe_int(metadata.get("market_appid")) == MARKET_APP_ID
        and safe_int(metadata.get("community_item_class")) == PROFILE_BACKGROUND_CLASS
        and str(metadata.get("query") or "") == query
        and bool(metadata.get("search_descriptions")) == search_descriptions
        and str(metadata.get("sort_column") or "") == sort_column
        and str(metadata.get("sort_dir") or "") == sort_dir
        and str(metadata.get("language") or language) == language
        and safe_int(metadata.get("currency"), currency) == currency
    )


def download_market_backgrounds(
    output: Path,
    page_size: int,
    delay: float,
    force: bool,
    limit: int | None,
    max_retries: int,
    retry_delay: float,
    query: str,
    sort_column: str,
    sort_dir: str,
    language: str,
    currency: int,
    search_descriptions: bool,
    reuse_complete: bool,
) -> None:
    existing = {} if force else load_json_object(output) or {}
    metadata = existing.get("metadata", {}) if isinstance(existing.get("metadata"), dict) else {}
    existing_items = [] if force else normalized_existing_items(existing)
    by_id = {item["id"]: item for item in existing_items if item.get("id")}
    existing_order = [item["id"] for item in existing_items if item.get("id")]
    download_order: list[str] = []

    total_count = safe_int(metadata.get("total_count"))
    saved_page_size = safe_int(metadata.get("page_size"), page_size)
    target_count = target_count_for(total_count, limit) if total_count else (limit or 0)
    matching_request = metadata_matches_request(
        metadata,
        query=query,
        sort_column=sort_column,
        sort_dir=sort_dir,
        language=language,
        currency=currency,
        search_descriptions=search_descriptions,
    )

    if (
        reuse_complete
        and matching_request
        and metadata.get("status") == "complete"
        and target_count
        and len(by_id) >= target_count
    ):
        items = ordered_items(by_id, existing_order, target_count)
        save_market_json(
            output,
            total_count,
            saved_page_size,
            page_size,
            items,
            target_count,
            "complete",
            None,
            query,
            sort_column,
            sort_dir,
            language,
            currency,
            search_descriptions,
        )
        print(f"{output} already contains {len(items)}/{target_count} market backgrounds; normalized without requests.")
        return

    if limit is not None and matching_request and target_count and len(by_id) >= target_count:
        items = ordered_items(by_id, existing_order, target_count)
        save_market_json(
            output,
            total_count,
            saved_page_size,
            page_size,
            items,
            target_count,
            "complete",
            None,
            query,
            sort_column,
            sort_dir,
            language,
            currency,
            search_descriptions,
        )
        print(f"{output} already contains {len(items)}/{target_count} market backgrounds; normalized without requests.")
        return

    next_start = optional_int(metadata.get("next_start"))
    can_resume = (
        bool(by_id)
        and next_start is not None
        and total_count > 0
        and metadata.get("status") == "partial"
        and matching_request
    )

    if can_resume:
        print(f"Resuming market backgrounds from start={next_start} with {len(by_id)}/{target_count} items.")
        actual_size = saved_page_size
    else:
        next_start = None
        print("Fetching first market background page...")
        first_page = fetch_market_page(
            start=0,
            count=page_size,
            query=query,
            sort_column=sort_column,
            sort_dir=sort_dir,
            language=language,
            currency=currency,
            search_descriptions=search_descriptions,
            max_retries=max_retries,
            retry_delay=retry_delay,
        )
        total_count = page_total_count(first_page)
        if total_count <= 0:
            raise RuntimeError("Market search returned a zero or invalid total count.")

        actual_size = actual_page_size(first_page)
        target_count = target_count_for(total_count, limit)
        add_page_items(first_page, by_id, download_order)
        next_start = next_start_for(first_page, 0)
        print(f"Loaded {len(by_id)}/{target_count} market backgrounds; Steam page size is {actual_size}.")

    pages_since_checkpoint = 0
    pages_since_progress = 0
    while next_start is not None and next_start < total_count and len(by_id) < target_count:
        time.sleep(delay)
        page_start = next_start

        try:
            page = fetch_market_page(
                start=page_start,
                count=page_size,
                query=query,
                sort_column=sort_column,
                sort_dir=sort_dir,
                language=language,
                currency=currency,
                search_descriptions=search_descriptions,
                max_retries=max_retries,
                retry_delay=retry_delay,
            )
        except Exception as error:
            items = items_for_save(by_id, existing_order, download_order, can_resume, target_count)
            save_market_json(
                output,
                total_count,
                actual_size,
                page_size,
                items,
                target_count,
                "partial",
                page_start,
                query,
                sort_column,
                sort_dir,
                language,
                currency,
                search_descriptions,
                failed_start=page_start,
                error=str(error),
            )
            print(f"Saved partial market progress at start={page_start} to {output}", file=sys.stderr)
            raise

        results = page_results(page)
        if not results:
            print("No more market results returned; stopping.")
            next_start = None
            break

        actual_size = actual_page_size(page)
        add_page_items(page, by_id, existing_order if can_resume else download_order)
        next_start = next_start_for(page, page_start)
        pages_since_checkpoint += 1
        pages_since_progress += 1

        if pages_since_progress >= PROGRESS_EVERY_PAGES:
            print(f"Loaded {len(by_id)}/{target_count} market backgrounds; next start={next_start}.")
            pages_since_progress = 0

        if pages_since_checkpoint >= CHECKPOINT_EVERY_PAGES:
            items = items_for_save(by_id, existing_order, download_order, can_resume, target_count)
            save_market_json(
                output,
                total_count,
                actual_size,
                page_size,
                items,
                target_count,
                "partial",
                next_start,
                query,
                sort_column,
                sort_dir,
                language,
                currency,
                search_descriptions,
            )
            pages_since_checkpoint = 0

    items = items_for_save(by_id, existing_order, download_order, can_resume, target_count)
    status = "complete" if len(items) >= target_count or next_start is None or next_start >= total_count else "partial"
    save_market_json(
        output,
        total_count,
        actual_size,
        page_size,
        items,
        target_count,
        status,
        next_start if status == "partial" else None,
        query,
        sort_column,
        sort_dir,
        language,
        currency,
        search_descriptions,
    )
    print(f"Wrote {len(items)} market backgrounds to {output}")

    if len(items) < target_count:
        print(
            f"Warning: only {len(items)} market backgrounds were saved, but {target_count} were expected.",
            file=sys.stderr,
        )


def add_page_items(
    page: dict[str, Any],
    by_id: dict[str, dict[str, Any]],
    ordered_ids: list[str],
) -> None:
    ordered_seen = set(ordered_ids)
    for result in page_results(page):
        if not isinstance(result, dict):
            continue
        item = normalize_market_result(result)
        if item:
            if item["id"] not in ordered_seen:
                ordered_ids.append(item["id"])
                ordered_seen.add(item["id"])
            by_id[item["id"]] = item


def ordered_items(
    by_id: dict[str, dict[str, Any]],
    ordered_ids: list[str],
    target_count: int,
) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    seen: set[str] = set()

    for item_id in ordered_ids:
        item = by_id.get(item_id)
        if item and item_id not in seen:
            items.append(item)
            seen.add(item_id)

    for item_id, item in by_id.items():
        if item_id not in seen:
            items.append(item)
            seen.add(item_id)

    return items[:target_count]


def items_for_save(
    by_id: dict[str, dict[str, Any]],
    existing_order: list[str],
    download_order: list[str],
    resumed: bool,
    target_count: int,
) -> list[dict[str, Any]]:
    if resumed:
        return ordered_items(by_id, existing_order, target_count)
    return ordered_items(by_id, [*download_order, *existing_order], target_count)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Fetch Steam Community Market profile backgrounds using the market search endpoint. "
            "Steam currently returns 10 rows per market page even when a larger count is requested."
        )
    )
    parser.add_argument("-o", "--output", type=Path, default=DEFAULT_OUTPUT, help="Output JSON path.")
    parser.add_argument(
        "-p",
        "--page-size",
        type=int,
        default=DEFAULT_REQUESTED_PAGE_SIZE,
        help="Requested rows per page. Steam may return a smaller pagesize.",
    )
    parser.add_argument(
        "-d",
        "--delay",
        type=float,
        default=DEFAULT_MARKET_DELAY,
        help="Delay in seconds between market page requests.",
    )
    parser.add_argument("--retry-delay", type=float, default=DEFAULT_MARKET_RETRY_DELAY, help="Base delay in seconds after HTTP 429.")
    parser.add_argument("--max-retries", type=int, default=DEFAULT_MAX_RETRIES, help="Maximum retries for each request.")
    parser.add_argument("--language", default="english", help="Steam localization language.")
    parser.add_argument("--currency", type=int, default=1, help="Steam currency id for market prices. 1 is USD.")
    parser.add_argument("--query", default="", help="Optional market query for testing or partial scrapes.")
    parser.add_argument(
        "--search-descriptions",
        action="store_true",
        default=False,
        help="Allow the optional query to match descriptions.",
    )
    parser.add_argument(
        "--sort-column",
        default="name",
        choices=("name", "price", "quantity", "popular"),
        help="Market sort column. Name sorting is the most stable for full scrapes.",
    )
    parser.add_argument("--sort-dir", default="asc", choices=("asc", "desc"), help="Market sort direction.")
    parser.add_argument("-f", "--force", action="store_true", default=False, help="Ignore saved progress and re-download.")
    parser.add_argument("-l", "--limit", type=int, help="Limit the number of market backgrounds for testing.")
    parser.add_argument(
        "--reuse-complete",
        action="store_true",
        default=False,
        help="Skip requests when the output already has a complete matching scrape.",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()

    try:
        download_market_backgrounds(
            output=args.output,
            page_size=args.page_size,
            delay=args.delay,
            force=args.force,
            limit=args.limit,
            max_retries=args.max_retries,
            retry_delay=args.retry_delay,
            query=args.query,
            sort_column=args.sort_column,
            sort_dir=args.sort_dir,
            language=args.language,
            currency=args.currency,
            search_descriptions=args.search_descriptions,
            reuse_complete=args.reuse_complete,
        )
    except Exception as error:
        print(f"Error fetching market backgrounds: {error}", file=sys.stderr)
        return 1

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
