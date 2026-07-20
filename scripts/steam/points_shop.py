import argparse
import json
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import urlencode

from common import (
    DATA_RAW_DIR,
    DEFAULT_DELAY,
    DEFAULT_MAX_RETRIES,
    DEFAULT_RETRY_DELAY,
    fetch_json,
    load_json_object,
    now_iso,
    response_body,
    safe_int,
    write_json_object,
)


POINTS_SHOP_API_URL = "https://api.steampowered.com/ILoyaltyRewardsService/QueryRewardItems/v1/"
COMMUNITY_ASSET_BASE_URL = "https://shared.fastly.steamstatic.com/community_assets/images/items"
DEFAULT_OUTPUT_DIR = DATA_RAW_DIR / "points-shop"
DEFAULT_PAGE_SIZE = 500
CHECKPOINT_EVERY_PAGES = 25
DATA_KEY = "data"

ANIMATED_IMAGE_EXTENSIONS = (".apng", ".gif", ".webp")


@dataclass(frozen=True)
class PointsShopCategory:
    name: str
    filename: str
    community_item_class: int
    aliases: tuple[str, ...] = ()
    legacy_keys: tuple[str, ...] = ()
    include_tiled: bool = False


CATEGORIES = (
    PointsShopCategory(
        name="backgrounds",
        filename="backgrounds.json",
        community_item_class=3,
        aliases=("bg", "profile-backgrounds"),
        legacy_keys=("backgrounds",),
        include_tiled=True,
    ),
    PointsShopCategory(
        name="avatars",
        filename="avatars.json",
        community_item_class=15,
        aliases=("avatar", "animated-avatars"),
        legacy_keys=("avatars",),
    ),
    PointsShopCategory(
        name="frames",
        filename="frames.json",
        community_item_class=14,
        aliases=("frame", "avatar-frames"),
        legacy_keys=("frames",),
    ),
    PointsShopCategory(
        name="mini-profiles",
        filename="mini-profiles.json",
        community_item_class=13,
        aliases=(
            "mini-profile",
            "mini_profiles",
            "mini-profile-backgrounds",
            "mini_profile_backgrounds",
            "miniprofiles",
        ),
        legacy_keys=("mini_profile_backgrounds",),
    ),
)


def build_points_shop_url(community_item_class: int, count: int, cursor: str | None, language: str) -> str:
    request_body: dict[str, Any] = {
        "community_item_classes": [community_item_class],
        "count": count,
        "language": language,
    }

    if cursor:
        request_body["cursor"] = cursor

    query = urlencode({"input_json": json.dumps(request_body), "format": "json"})
    return f"{POINTS_SHOP_API_URL}?{query}"


def community_asset_url(appid: int, filename: Any) -> str:
    if not filename:
        return ""

    text = str(filename)
    if text.startswith("http"):
        return text
    return f"{COMMUNITY_ASSET_BASE_URL}/{appid}/{text}"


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


def is_animated_image_url(url: str) -> bool:
    path = url.split("?", 1)[0].lower()
    return path.endswith(ANIMATED_IMAGE_EXTENSIONS)


def compact_item(item: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in item.items() if value not in (None, "")}


def asset_url_from_assets(
    item: dict[str, Any],
    source_fields: tuple[str, ...],
    asset_keys: tuple[str, ...],
) -> str:
    assets = item.get("assets")
    if not isinstance(assets, dict):
        return ""

    for asset_key in asset_keys:
        asset = assets.get(asset_key)
        if isinstance(asset, dict) and asset.get("url"):
            return str(asset["url"])

    for asset in assets.values():
        if (
            isinstance(asset, dict)
            and asset.get("source_field") in source_fields
            and asset.get("url")
        ):
            return str(asset["url"])

    return ""


def stored_items(payload: dict[str, Any], category: PointsShopCategory) -> list[Any]:
    for key in (DATA_KEY, *category.legacy_keys):
        items = payload.get(key)
        if isinstance(items, list):
            return items
    return []


def existing_url(
    item: dict[str, Any],
    direct_keys: tuple[str, ...],
    source_fields: tuple[str, ...],
    asset_keys: tuple[str, ...],
) -> str:
    direct = first_text(item, *direct_keys)
    if direct:
        return direct
    return asset_url_from_assets(item, source_fields, asset_keys)


def normalize_stored_item(item: dict[str, Any], category: PointsShopCategory) -> dict[str, Any] | None:
    item_id = first_text(item, "id", "defid")
    if not item_id:
        return None
    name = first_text(item, "name", "title", "market_hash_name", "type") or f"Item {item_id}"

    preview_url = existing_url(
        item,
        ("preview_url", "image_large"),
        ("item_image_large",),
        ("static_image",),
    )
    thumbnail_url = existing_url(
        item,
        ("thumbnail_url", "thumnail_url", "image_small"),
        ("item_image_small",),
        ("animated_image", "thumbnail_image"),
    )
    movie_webm = existing_url(
        item,
        ("movie_webm", "movie_webm_small"),
        ("item_movie_webm", "item_movie_webm_small"),
        ("animated_video_webm", "animated_thumbnail_webm"),
    )
    movie_mp4 = existing_url(
        item,
        ("movie_mp4", "movie_mp4_small"),
        ("item_movie_mp4", "item_movie_mp4_small"),
        ("animated_video_mp4", "animated_thumbnail_mp4"),
    )

    preview_url = preview_url or thumbnail_url
    thumbnail_url = thumbnail_url if thumbnail_url and thumbnail_url != preview_url else ""
    animated = bool(
        item.get("animated")
        or item.get("steam_animated")
        or movie_webm
        or movie_mp4
        or is_animated_image_url(thumbnail_url)
        or is_animated_image_url(preview_url)
    )

    normalized: dict[str, Any] = {
        "id": item_id,
        "appid": optional_int(item.get("appid")),
        "name": name,
        "description": first_text(item, "description"),
        "point_cost": optional_int(item.get("point_cost")),
        "thumbnail_url": thumbnail_url,
        "preview_url": preview_url,
        "movie_webm": movie_webm,
        "movie_mp4": movie_mp4,
        "animated": True if animated else None,
    }

    if category.include_tiled and item.get("tiled"):
        normalized["tiled"] = True

    return compact_item(normalized)


def normalize_points_shop_item(definition: dict[str, Any], category: PointsShopCategory) -> dict[str, Any] | None:
    if safe_int(definition.get("community_item_class"), -1) != category.community_item_class:
        return None
    if definition.get("active") is False:
        return None

    item_data = definition.get("community_item_data")
    if not isinstance(item_data, dict):
        return None

    appid = safe_int(definition.get("appid"))
    defid = definition.get("defid")
    if not appid or defid is None:
        return None

    name = first_text(item_data, "item_name", "item_title") or first_text(definition, "internal_description") or f"Item {defid}"

    image_small = community_asset_url(appid, item_data.get("item_image_small"))
    image_large = community_asset_url(appid, item_data.get("item_image_large"))
    movie_webm = community_asset_url(appid, item_data.get("item_movie_webm") or item_data.get("item_movie_webm_small"))
    movie_mp4 = community_asset_url(appid, item_data.get("item_movie_mp4") or item_data.get("item_movie_mp4_small"))

    preview_url = image_large or image_small
    thumbnail_url = image_small if image_small and image_small != preview_url else ""
    animated = bool(
        item_data.get("animated")
        or movie_webm
        or movie_mp4
        or is_animated_image_url(thumbnail_url)
        or is_animated_image_url(preview_url)
    )

    item: dict[str, Any] = {
        "id": str(defid),
        "appid": appid,
        "name": name,
        "description": first_text(item_data, "item_description"),
        "point_cost": optional_int(definition.get("point_cost")),
        "thumbnail_url": thumbnail_url,
        "preview_url": preview_url,
        "movie_webm": movie_webm,
        "movie_mp4": movie_mp4,
        "animated": True if animated else None,
    }

    if category.include_tiled and item_data.get("tiled"):
        item["tiled"] = True

    return compact_item(item)


def target_count_for(total_count: int, limit: int | None) -> int:
    if limit is not None:
        return min(total_count, limit)
    return total_count


def normalized_existing_items(existing: dict[str, Any], category: PointsShopCategory) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for item in stored_items(existing, category):
        if isinstance(item, dict):
            normalized = normalize_stored_item(item, category)
            if normalized:
                items.append(normalized)
    return items


def save_points_shop_json(
    path: Path,
    category: PointsShopCategory,
    total_count: int,
    page_size: int,
    items: list[dict[str, Any]],
    target_count: int,
    status: str,
    next_cursor: str | None,
    language: str,
    failed_cursor: str | None = None,
    error: str | None = None,
) -> None:
    metadata: dict[str, Any] = {
        "category": category.name,
        "community_item_class": category.community_item_class,
        "total_count": total_count,
        "saved_count": len(items),
        "page_size": page_size,
        "language": language,
        "status": status,
        "updated_at": now_iso(),
    }

    if target_count != total_count:
        metadata["target_count"] = target_count
    if next_cursor:
        metadata["next_cursor"] = next_cursor
    if failed_cursor:
        metadata["failed_cursor"] = failed_cursor
    if error:
        metadata["last_error"] = error

    write_json_object(path, {"metadata": metadata, DATA_KEY: items})


def save_existing_normalized(
    output: Path,
    category: PointsShopCategory,
    existing: dict[str, Any],
    page_size: int,
    language: str,
    limit: int | None,
) -> None:
    metadata = existing.get("metadata", {})
    metadata = metadata if isinstance(metadata, dict) else {}
    items = normalized_existing_items(existing, category)
    total_count = safe_int(metadata.get("total_count"), len(items)) or len(items)
    target_count = target_count_for(total_count, limit)
    items = items[:target_count]
    status = "complete" if len(items) >= target_count else "partial"
    next_cursor = str(metadata.get("next_cursor") or "") or None

    if status == "complete":
        next_cursor = None

    save_points_shop_json(
        output,
        category,
        total_count,
        page_size,
        items,
        target_count,
        status,
        next_cursor,
        str(metadata.get("language") or language),
    )
    print(f"Normalized {len(items)} {category.name} in {output}")


def download_category(
    category: PointsShopCategory,
    output: Path,
    page_size: int,
    delay: float,
    force: bool,
    limit: int | None,
    max_retries: int,
    retry_delay: float,
    language: str,
) -> None:
    existing = {} if force else load_json_object(output) or {}
    metadata = existing.get("metadata", {}) if isinstance(existing.get("metadata"), dict) else {}
    existing_items = [] if force else normalized_existing_items(existing, category)
    by_id = {item["id"]: item for item in existing_items if item.get("id")}
    existing_order = [item["id"] for item in existing_items if item.get("id")]
    download_order: list[str] = []

    total_count = safe_int(metadata.get("total_count"))
    target_count = target_count_for(total_count, limit) if total_count else (limit or 0)

    if limit is not None and target_count and len(by_id) >= target_count:
        items = ordered_items(by_id, existing_order, target_count)
        save_points_shop_json(output, category, total_count, page_size, items, target_count, "complete", None, language)
        print(f"{output} already contains {len(items)}/{target_count} {category.name}; normalized without requests.")
        return

    next_cursor = str(metadata.get("next_cursor") or "") or None
    can_resume = (
        bool(by_id)
        and bool(next_cursor)
        and total_count > 0
        and metadata.get("status") == "partial"
        and str(metadata.get("language") or language) == language
    )

    if can_resume:
        print(f"Resuming {category.name} from saved cursor with {len(by_id)}/{target_count} items.")
    else:
        print(f"Fetching first page for {category.name}...")
        first_page = response_body(
            fetch_json(
                build_points_shop_url(category.community_item_class, page_size, None, language),
                max_retries,
                retry_delay,
            )
        )
        total_count = safe_int(first_page.get("total_count"))
        if total_count <= 0:
            raise RuntimeError(f"{category.name}: returned total count is zero or invalid.")

        target_count = target_count_for(total_count, limit)
        next_cursor = first_page.get("next_cursor")
        add_page_items(first_page, category, by_id, download_order)
        print(f"Loaded {len(by_id)}/{target_count} {category.name}.")

    pages_since_checkpoint = 0
    while next_cursor and len(by_id) < target_count:
        time.sleep(delay)
        print(f"Fetching {category.name} after cursor; saved {len(by_id)}/{target_count}...")

        try:
            page = response_body(
                fetch_json(
                    build_points_shop_url(category.community_item_class, page_size, next_cursor, language),
                    max_retries,
                    retry_delay,
                )
            )
        except Exception as error:
            items = items_for_save(by_id, existing_order, download_order, can_resume, target_count)
            save_points_shop_json(
                output,
                category,
                total_count,
                page_size,
                items,
                target_count,
                "partial",
                next_cursor,
                language,
                failed_cursor=next_cursor,
                error=str(error),
            )
            print(f"Saved partial progress for {category.name} at cursor={next_cursor} to {output}", file=sys.stderr)
            raise

        definitions = page.get("definitions", [])
        if not definitions:
            print("No more definitions returned; stopping.")
            next_cursor = None
            break

        add_page_items(page, category, by_id, existing_order if can_resume else download_order)
        next_cursor = page.get("next_cursor")
        pages_since_checkpoint += 1
        print(f"Loaded {len(by_id)}/{target_count} {category.name}.")

        if pages_since_checkpoint >= CHECKPOINT_EVERY_PAGES:
            items = items_for_save(by_id, existing_order, download_order, can_resume, target_count)
            save_points_shop_json(output, category, total_count, page_size, items, target_count, "partial", next_cursor, language)
            pages_since_checkpoint = 0

    items = items_for_save(by_id, existing_order, download_order, can_resume, target_count)
    status = "complete" if len(items) >= target_count or not next_cursor else "partial"
    save_points_shop_json(output, category, total_count, page_size, items, target_count, status, next_cursor, language)
    print(f"Wrote {len(items)} {category.name} to {output}")

    if len(items) < target_count:
        print(f"Warning: only {len(items)} {category.name} were saved, but {target_count} were expected.", file=sys.stderr)


def add_page_items(
    page: dict[str, Any],
    category: PointsShopCategory,
    by_id: dict[str, dict[str, Any]],
    ordered_ids: list[str],
) -> None:
    definitions = page.get("definitions", [])
    if not isinstance(definitions, list):
        return

    ordered_seen = set(ordered_ids)
    for definition in definitions:
        if not isinstance(definition, dict):
            continue
        item = normalize_points_shop_item(definition, category)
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


def category_help() -> str:
    return ", ".join(category.name for category in CATEGORIES)


def normalize_category_name(name: str) -> str:
    return name.strip().lower().replace("_", "-")


CATEGORY_BY_NAME: dict[str, PointsShopCategory] = {}
for category in CATEGORIES:
    for name in (category.name, *category.aliases):
        CATEGORY_BY_NAME[normalize_category_name(name)] = category


def resolve_categories(names: list[str]) -> list[PointsShopCategory]:
    if not names:
        return list(CATEGORIES)

    normalized = [normalize_category_name(name) for name in names]
    if "all" in normalized:
        return list(CATEGORIES)

    selected: list[PointsShopCategory] = []
    seen: set[str] = set()
    for name in normalized:
        category = CATEGORY_BY_NAME.get(name)
        if not category:
            raise ValueError(f"Unknown Points Shop category '{name}'. Supported categories: {category_help()}.")
        if category.name in seen:
            continue
        selected.append(category)
        seen.add(category.name)

    return selected


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Fetch Steam Points Shop data. Pass categories such as 'backgrounds frames', "
            "or pass no categories to fetch all supported categories."
        )
    )
    parser.add_argument("categories", nargs="*", help=f"Categories to fetch. Supported: {category_help()}.")
    parser.add_argument("-o", "--output", type=Path, help="Output JSON path when fetching exactly one category.")
    parser.add_argument("--output-dir", type=Path, default=DEFAULT_OUTPUT_DIR, help="Directory for category JSON files.")
    parser.add_argument("-p", "--page-size", type=int, default=DEFAULT_PAGE_SIZE, help="Number of items per page.")
    parser.add_argument("-d", "--delay", type=float, default=DEFAULT_DELAY, help="Delay in seconds between requests.")
    parser.add_argument("--retry-delay", type=float, default=DEFAULT_RETRY_DELAY, help="Base delay in seconds after HTTP 429.")
    parser.add_argument("--max-retries", type=int, default=DEFAULT_MAX_RETRIES, help="Maximum retries for each request.")
    parser.add_argument("--language", default="english", help="Steam localization language.")
    parser.add_argument("--normalize-existing", action="store_true", help="Rewrite existing files to the current schema without network requests.")
    parser.add_argument("-f", "--force", action="store_true", default=False, help="Force re-download.")
    parser.add_argument("-l", "--limit", type=int, help="Limit the number of items per category for testing.")
    parser.add_argument("--list-categories", action="store_true", help="Print supported categories and exit.")
    return parser.parse_args()


def main() -> int:
    args = parse_args()

    if args.list_categories:
        print(category_help())
        return 0

    try:
        categories = resolve_categories(args.categories)
    except ValueError as error:
        print(f"Error: {error}", file=sys.stderr)
        return 2

    if args.output and len(categories) != 1:
        print("Error: --output can only be used when fetching one category.", file=sys.stderr)
        return 2

    failures: list[tuple[str, Exception]] = []
    for category in categories:
        output = args.output if args.output else args.output_dir / category.filename
        try:
            if args.normalize_existing:
                existing = load_json_object(output)
                if not existing:
                    print(f"{output} does not exist or is not a JSON object; skipping.")
                    continue
                save_existing_normalized(output, category, existing, args.page_size, args.language, args.limit)
                continue

            download_category(
                category=category,
                output=output,
                page_size=args.page_size,
                delay=args.delay,
                force=args.force,
                limit=args.limit,
                max_retries=args.max_retries,
                retry_delay=args.retry_delay,
                language=args.language,
            )
        except Exception as error:
            failures.append((category.name, error))
            print(f"Error fetching {category.name}: {error}", file=sys.stderr)

    if failures:
        print("Points Shop fetch completed with failures:", file=sys.stderr)
        for category_name, error in failures:
            print(f"- {category_name}: {error}", file=sys.stderr)
        return 1

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
