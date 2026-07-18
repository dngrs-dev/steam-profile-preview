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
    DATA_SCHEMA_VERSION,
    DEFAULT_DELAY,
    DEFAULT_MAX_RETRIES,
    DEFAULT_RETRY_DELAY,
    fetch_json,
    image_url_can_animate,
    load_json_object,
    media_asset,
    now_iso,
    response_body,
    safe_int,
    write_json_object,
)


POINTS_SHOP_API_URL = "https://api.steampowered.com/ILoyaltyRewardsService/QueryRewardItems/v1/"
COMMUNITY_ASSET_BASE_URL = "https://shared.fastly.steamstatic.com/community_assets/images/items"
DEFAULT_OUTPUT_DIR = DATA_RAW_DIR / "points-shop"
DEFAULT_PAGE_SIZE = 100
SOURCE_ASSET_FIELDS = {
    "item_image_small": {
        "kind": "image",
        "role": "thumbnail",
        "legacy_fields": ("image_small", "thumbnail_url"),
    },
    "item_image_large": {
        "kind": "image",
        "role": "static_preview",
        "legacy_fields": ("image_large", "preview_url"),
    },
    "item_movie_webm": {
        "kind": "video",
        "role": "animated_preview",
        "legacy_fields": ("movie_webm",),
    },
    "item_movie_mp4": {
        "kind": "video",
        "role": "animated_preview",
        "legacy_fields": ("movie_mp4",),
    },
    "item_movie_webm_small": {
        "kind": "video",
        "role": "animated_thumbnail",
        "legacy_fields": ("movie_webm_small",),
    },
    "item_movie_mp4_small": {
        "kind": "video",
        "role": "animated_thumbnail",
        "legacy_fields": ("movie_mp4_small",),
    },
}


@dataclass(frozen=True)
class PointsShopCategory:
    name: str
    filename: str
    item_key: str
    title: str
    source_url: str
    metadata_category: str
    community_item_class: int
    aliases: tuple[str, ...] = ()
    include_tiled: bool = False
    animated_image_field: str | None = None


CATEGORIES = (
    PointsShopCategory(
        name="backgrounds",
        filename="backgrounds.json",
        item_key="backgrounds",
        title="Points Shop backgrounds",
        source_url="https://store.steampowered.com/points/shop/c/backgrounds/cluster/0",
        metadata_category="backgrounds",
        community_item_class=3,
        aliases=("bg", "profile-backgrounds"),
        include_tiled=True,
    ),
    PointsShopCategory(
        name="avatars",
        filename="avatars.json",
        item_key="avatars",
        title="Points Shop animated avatars",
        source_url="https://store.steampowered.com/points/shop/c/avatar/cluster/0",
        metadata_category="animated_avatars",
        community_item_class=15,
        aliases=("avatar", "animated-avatars"),
        animated_image_field="item_image_small",
    ),
    PointsShopCategory(
        name="frames",
        filename="frames.json",
        item_key="frames",
        title="Points Shop avatar frames",
        source_url="https://store.steampowered.com/points/shop/c/avatar",
        metadata_category="avatar_frames",
        community_item_class=14,
        aliases=("frame", "avatar-frames"),
        animated_image_field="item_image_small",
    ),
    PointsShopCategory(
        name="mini-profiles",
        filename="mini-profiles.json",
        item_key="mini_profile_backgrounds",
        title="Points Shop mini-profile backgrounds",
        source_url="https://store.steampowered.com/points/shop/c/backgrounds/cluster/2",
        metadata_category="animated_mini_profile_backgrounds",
        community_item_class=13,
        aliases=("mini-profile", "mini_profiles", "mini-profile-backgrounds", "mini_profile_backgrounds", "miniprofiles"),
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


def community_asset_url(appid: int, filename: str | None) -> str:
    if not filename:
        return ""
    if filename.startswith("http"):
        return filename
    return f"{COMMUNITY_ASSET_BASE_URL}/{appid}/{filename}"


def first_asset_key(assets: dict[str, dict[str, Any]], keys: tuple[str, ...]) -> str | None:
    return next((key for key in keys if key in assets), None)


def first_static_image_key(assets: dict[str, dict[str, Any]]) -> str | None:
    for key in ("static_image", "thumbnail_image", "animated_image"):
        asset = assets.get(key)
        if asset and not asset.get("animated"):
            return key

    return first_asset_key(assets, ("static_image", "thumbnail_image", "animated_image"))


def first_animated_asset_key(assets: dict[str, dict[str, Any]]) -> str | None:
    movie_key = first_asset_key(
        assets,
        (
            "animated_video_webm",
            "animated_video_mp4",
            "animated_thumbnail_webm",
            "animated_thumbnail_mp4",
        ),
    )
    if movie_key:
        return movie_key

    for key in ("animated_image", "thumbnail_image", "static_image"):
        asset = assets.get(key)
        if asset and asset.get("animated"):
            return key

    return None


def semantic_asset_key(source_field: str, category: PointsShopCategory) -> str:
    if source_field == category.animated_image_field:
        return "animated_image"
    if source_field == "item_image_small":
        return "thumbnail_image"
    if source_field == "item_image_large":
        return "static_image"
    if source_field == "item_movie_webm":
        return "animated_video_webm"
    if source_field == "item_movie_mp4":
        return "animated_video_mp4"
    if source_field == "item_movie_webm_small":
        return "animated_thumbnail_webm"
    if source_field == "item_movie_mp4_small":
        return "animated_thumbnail_mp4"

    return source_field


def asset_role(source_field: str, category: PointsShopCategory) -> str:
    if source_field == category.animated_image_field:
        return "animated_preview"

    source = SOURCE_ASSET_FIELDS[source_field]
    return str(source["role"])


def build_assets_from_urls(
    urls: dict[str, str],
    category: PointsShopCategory,
    steam_animated: bool,
) -> dict[str, dict[str, Any]]:
    assets: dict[str, dict[str, Any]] = {}

    for source_field, source in SOURCE_ASSET_FIELDS.items():
        url = urls.get(source_field, "")
        kind = str(source["kind"])
        if kind == "video":
            animated = True
        else:
            animated = (
                source_field == category.animated_image_field
                and steam_animated
            ) or image_url_can_animate(url)

        asset = media_asset(url, kind, source_field, animated, asset_role(source_field, category))
        if asset:
            assets[semantic_asset_key(source_field, category)] = asset

    return assets


def build_assets(appid: int, item_data: dict[str, Any], category: PointsShopCategory) -> dict[str, dict[str, Any]]:
    urls = {
        source_field: community_asset_url(appid, item_data.get(source_field))
        for source_field in SOURCE_ASSET_FIELDS
    }
    return build_assets_from_urls(urls, category, bool(item_data.get("animated")))


def preferred_asset_keys(assets: dict[str, dict[str, Any]]) -> dict[str, str | None]:
    return {
        "thumbnail": first_asset_key(assets, ("animated_image", "thumbnail_image", "static_image")),
        "static_preview": first_static_image_key(assets),
        "animated_preview": first_animated_asset_key(assets),
    }


def legacy_asset_url(item: dict[str, Any], source_field: str, category: PointsShopCategory) -> str:
    assets = item.get("assets", {})
    if isinstance(assets, dict):
        semantic_key = semantic_asset_key(source_field, category)
        for asset_key in (semantic_key, source_field):
            asset = assets.get(asset_key, {})
            if isinstance(asset, dict) and asset.get("source_field") == source_field and asset.get("url"):
                return str(asset["url"])

        for asset in assets.values():
            if isinstance(asset, dict) and asset.get("source_field") == source_field and asset.get("url"):
                return str(asset["url"])

    for legacy_field in SOURCE_ASSET_FIELDS[source_field]["legacy_fields"]:
        if item.get(legacy_field):
            return str(item[legacy_field])

    return ""


def normalize_stored_item(item: dict[str, Any], category: PointsShopCategory) -> dict[str, Any]:
    steam_animated = bool(item.get("steam_animated", item.get("animated")))
    assets = build_assets_from_urls(
        {source_field: legacy_asset_url(item, source_field, category) for source_field in SOURCE_ASSET_FIELDS},
        category,
        steam_animated,
    )
    removed_fields = {
        "thumbnail_url",
        "preview_url",
        "image_small",
        "image_large",
        "movie_webm",
        "movie_mp4",
        "movie_webm_small",
        "movie_mp4_small",
    }
    normalized = {key: value for key, value in item.items() if key not in removed_fields}
    normalized["animated"] = steam_animated or any(asset.get("animated") for asset in assets.values())
    normalized["steam_animated"] = steam_animated
    normalized["assets"] = assets
    normalized["preferred_asset_keys"] = preferred_asset_keys(assets)
    return normalized


def normalize_points_shop_item(definition: dict[str, Any], category: PointsShopCategory) -> dict[str, Any] | None:
    if safe_int(definition.get("community_item_class")) != category.community_item_class:
        return None

    item_data = definition.get("community_item_data", {})
    if not isinstance(item_data, dict):
        return None

    appid = safe_int(definition.get("appid"))
    defid = definition.get("defid")
    item_type = definition.get("community_item_type")
    if not appid or defid is None or item_type is None:
        return None

    assets = build_assets(appid, item_data, category)
    steam_animated = bool(item_data.get("animated"))
    item = {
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
        "animated": steam_animated or any(asset.get("animated") for asset in assets.values()),
        "steam_animated": steam_animated,
        "assets": assets,
        "preferred_asset_keys": preferred_asset_keys(assets),
        "timestamp_created": definition.get("timestamp_created"),
        "timestamp_updated": definition.get("timestamp_updated"),
        "timestamp_available": definition.get("timestamp_available"),
        "timestamp_available_end": definition.get("timestamp_available_end"),
    }

    if category.include_tiled:
        item["tiled"] = bool(item_data.get("tiled"))

    return item


def existing_is_complete(existing: dict[str, Any] | None, category: PointsShopCategory, total_count: int) -> bool:
    if not existing:
        return False

    metadata = existing.get("metadata", {})
    items = existing.get(category.item_key)

    return (
        metadata.get("schema_version") == DATA_SCHEMA_VERSION
        and metadata.get("total_count") == total_count
        and metadata.get("status") == "complete"
        and isinstance(items, list)
        and len(items) >= total_count
    )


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
        "schema_version": DATA_SCHEMA_VERSION,
        "source": category.source_url,
        "api_source": POINTS_SHOP_API_URL,
        "category": category.metadata_category,
        "community_item_class": category.community_item_class,
        "total_count": total_count,
        "target_count": target_count,
        "saved_count": len(items),
        "animated_count": sum(1 for item in items if item.get("animated")),
        "page_size": page_size,
        "next_cursor": next_cursor,
        "language": language,
        "status": status,
        "last_updated": now_iso(),
    }

    if category.include_tiled:
        metadata["tiled_count"] = sum(1 for item in items if item.get("tiled"))
    if failed_cursor is not None:
        metadata["failed_cursor"] = failed_cursor
    if error:
        metadata["last_error"] = error

    write_json_object(
        path,
        {
            "metadata": metadata,
            category.item_key: items,
        },
    )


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

    print(f"Trying to load {total_count} {category.title}.")

    existing = load_json_object(output) or {}
    if not force and existing_is_complete(existing, category, total_count):
        saved_count = len(existing.get(category.item_key, []))
        print(f"{output} already contains {saved_count}/{total_count} {category.name}; skipping download.")
        return

    target_count = min(total_count, limit) if limit else total_count
    by_id: dict[str, dict[str, Any]] = {}
    metadata = existing.get("metadata", {}) if not force and isinstance(existing, dict) else {}
    same_total_count = metadata.get("total_count") == total_count

    if not force:
        for item in existing.get(category.item_key, []):
            if isinstance(item, dict) and item.get("id"):
                by_id[item["id"]] = normalize_stored_item(item, category)

        if by_id:
            print(f"Loaded existing items: {len(by_id)}/{target_count}")

    def add_page(page: dict[str, Any]) -> None:
        for definition in page.get("definitions", []):
            item = normalize_points_shop_item(definition, category)
            if item:
                by_id[item["id"]] = item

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
            save_points_shop_json(
                output,
                category,
                total_count,
                page_size,
                list(by_id.values()),
                target_count,
                status="partial",
                next_cursor=next_cursor,
                language=language,
                failed_cursor=next_cursor,
                error=str(error),
            )
            print(f"Saved partial progress for {category.name} at cursor={next_cursor} to {output}", file=sys.stderr)
            raise

        definitions = page.get("definitions", [])
        if not definitions:
            print("No more definitions returned; stopping.")
            break

        add_page(page)
        next_cursor = page.get("next_cursor")
        print(f"Saved in memory: {len(by_id)}/{target_count}")
        save_points_shop_json(
            output,
            category,
            total_count,
            page_size,
            list(by_id.values()),
            target_count,
            "partial",
            next_cursor,
            language,
        )

    items = list(by_id.values())[:target_count]
    status = "complete" if len(items) >= target_count or not next_cursor else "partial"
    save_points_shop_json(output, category, total_count, page_size, items, target_count, status, next_cursor, language)
    print(f"Wrote {len(items)} {category.name} to {output}")

    if len(items) < target_count:
        print(f"Warning: only {len(items)} {category.name} were saved, but {target_count} were expected.", file=sys.stderr)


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
