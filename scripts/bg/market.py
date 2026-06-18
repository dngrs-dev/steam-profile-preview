import argparse
import sys
import json
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen

MARKET_ORIGIN = "https://steamcommunity.com"
MARKET_RENDER_URL = f"{MARKET_ORIGIN}/market/search/render/"
DEFAULT_OUTPUT = Path(__file__).resolve().parents[2] / "data" / "bg" / "market.json"
DEFAULT_PAGE_SIZE = 100
DEFAULT_DELAY = 0.4
MAX_RETRIES = 3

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

def fetch_json(url: str) -> dict[str, Any]:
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
    
    for attempt in range(1, MAX_RETRIES + 1):
        try:
            with urlopen(request, timeout=30) as response:
                charset = response.headers.get_content_charset() or "utf-8"
                return json.loads(response.read().decode(charset))
        except (HTTPError, URLError, TimeoutError, json.JSONDecodeError) as error:
            last_error = error
            if attempt == MAX_RETRIES:
                break
            time.sleep(attempt * 1.5)
            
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
        "thumnail_url": economy_image_url(icon_url, "96fx96f"),
        "preview_url": economy_image_url(icon_url, "360fx360f"),
        "market_url": market_listing_url(market_hash_name),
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
    
    return (
        metadata.get("total_count") == total_count
        and isinstance(backgrounds, list)
        and len(backgrounds) >= total_count
    )
    
def save_market_json(path: Path, total_count: int, page_size: int, backgrounds: list[dict[str, Any]]) -> None:
    payload = {
        "metadata": {
            "source": MARKET_RENDER_URL,
            "category": "tag_item_class_3",
            "appid": 753,
            "total_count": total_count,
            "saved_count": len(backgrounds),
            "page_size": page_size,
            "last_updated": datetime.now(timezone.utc).isoformat(),
        },
        "backgrounds": backgrounds,
    }
    
    with path.open("w", encoding="utf-8", newline="\n") as file:
        json.dump(payload, file, ensure_ascii=False, indent=2)
        file.write("\n")
        
def download_backgrounds(output: Path, page_size: int, delay: float, force: bool, limit: int | None) -> None:
    print("Fetching first page...")
    first_page = fetch_json(build_market_url(0, page_size))
    total_count = int(first_page.get("total_count") or first_page.get("searchdata", {}).get("total_count") or 0)
    
    if total_count <= 0:
        raise RuntimeError("Returned total count is zero or invalid.")
    
    print(f"Tryint to load {total_count} backgrounds.")
    
    existing = load_existing(output) or {}
    if not force and existing_is_complete(existing, total_count):
        saved_count = len(existing.get("backgrounds", []))
        print(f"{output} already contains {saved_count}/{total_count} backgrounds; skipping download.")
        return
    
    target_count = min(total_count, limit) if limit else total_count
    by_id: dict[str, dict[str, Any]] = {}
    
    def add_page(data: dict[str, Any]) -> None:
        for result in data.get("results", []):
            background = normalize_background(result)
            if background:
                by_id[background["id"]] = background
                
    add_page(first_page)
    print(f"Saved in memory: {len(by_id)}/{target_count}")
    
    start = int(first_page.get("pagesize") or len(first_page.get("results", [])) or page_size)
    
    while start < target_count:
        time.sleep(delay)
        print(f"Fetching {start}-{min(start + page_size, target_count)}...")
        page = fetch_json(build_market_url(start, page_size))
        results = page.get("results", [])
        
        if not results:
            print("No more results returned; stopping.")
            break
        
        add_page(page)
        print(f"Saved in memory: {len(by_id)}/{target_count}")
        
        page_step = int(page.get("pagesize") or len(results) or page_size)
        start += max(page_step, 1)
        
    backgrounds = list(by_id.values())
    save_market_json(output, total_count, page_size, backgrounds)
    print(f"Wrote {len(backgrounds)} backgrounds to {output}")
    
    if len(backgrounds) < target_count:
        print(f"Warning: only {len(backgrounds)} backgrounds were saved, but {target_count} were expected.", file=sys.stderr)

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
        )
    except Exception as error:
        print(f"Error: {error}", file=sys.stderr)
        return 1
    
    return 0

if __name__ == "__main__":
    raise SystemExit(main())