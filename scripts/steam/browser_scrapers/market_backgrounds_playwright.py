from __future__ import annotations

import argparse
import json
import os
import random
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlsplit, urlunsplit


PROJECT_ROOT = Path(__file__).resolve().parents[3]
DATA_RAW_DIR = PROJECT_ROOT / "data" / "raw"
DATA_KEY = "data"

MARKET_APP_ID = 753
PROFILE_BACKGROUND_CLASS = 3
DEFAULT_SEARCH_URL = (
    "https://steamcommunity.com/market/search"
    "?category_item_class=item_class_3&appid=753&sort=1&dir=1"
)
DEFAULT_OUTPUT = DATA_RAW_DIR / "market-playwright" / "backgrounds.json"
DEFAULT_DELAY_MIN = 10.0
DEFAULT_DELAY_MAX = 20.0
DEFAULT_CHECKPOINT_EVERY_SCROLLS = 5
DEFAULT_LONG_BREAK_EVERY_SCROLLS = 100
DEFAULT_LONG_BREAK_MIN = 300.0
DEFAULT_LONG_BREAK_MAX = 900.0
DEFAULT_STABLE_SCROLLS = 3

MARKET_LISTING_PATH_RE = re.compile(r"/market/listings/753/(.+)$")
PROFILE_BACKGROUND_SUFFIX_RE = re.compile(
    r"\s+(?:Common|Uncommon|Rare|Mythical|Legendary|Ancient|Immortal)?\s*Profile Background$",
    re.IGNORECASE,
)


ROW_EXTRACTOR = r"""
() => {
  const clean = (value) => String(value || "").replace(/\s+/g, " ").trim();

  const listingIdFromUrl = (href) => {
    try {
      const path = new URL(href).pathname;
      const marker = "/market/listings/753/";
      const index = path.indexOf(marker);
      if (index < 0) {
        return "";
      }
      return decodeURIComponent(path.slice(index + marker.length));
    } catch (_) {
      return "";
    }
  };

  const directText = (element) => {
    if (!element) {
      return "";
    }

    return clean(
      Array.from(element.childNodes)
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.textContent)
        .join(" ")
    );
  };

  const imageUrlFromStyle = (element) => {
    if (!element) {
      return "";
    }

    const inlineStyle = element.getAttribute("style") || "";
    const inlineMatch = inlineStyle.match(/(?:--bg-image|background-image)\s*:\s*url\((['"]?)(.*?)\1\)/i);
    if (inlineMatch?.[2]) {
      return inlineMatch[2];
    }

    const computed = window.getComputedStyle(element);
    const customBackground = computed.getPropertyValue("--bg-image");
    const customMatch = customBackground.match(/url\((['"]?)(.*?)\1\)/i);
    if (customMatch?.[2]) {
      return customMatch[2];
    }

    const backgroundImage = computed.backgroundImage;
    const backgroundMatch = backgroundImage.match(/url\((['"]?)(.*?)\1\)/i);
    return backgroundMatch?.[2] || "";
  };

  const cardTexts = (card) =>
    Array.from(card.querySelectorAll("span"))
      .map((span) => ({
        text: directText(span) || clean(span.textContent),
        style: span.getAttribute("style") || "",
      }))
      .filter((entry) => entry.text);

  const legacyLinks = Array.from(
    document.querySelectorAll("#searchResultsRows .market_listing_row_link")
  );
  const listingLinks = Array.from(
    document.querySelectorAll("a[href*='/market/listings/753/']")
  );
  const seenUrls = new Set();
  const links = [...legacyLinks, ...listingLinks].filter((link) => {
    const href = link.href || link.getAttribute("href") || "";
    if (!href || seenUrls.has(href)) {
      return false;
    }
    seenUrls.add(href);
    return true;
  });

  const generatedCards = Array.from(
    document.querySelectorAll("a[href*='/market/listings/753/'] > div")
  );

  const cardFor = (link, index) =>
    link.querySelector(":scope > .market_listing_row") ||
    link.querySelector(":scope > div") ||
    link.closest(".market_listing_row") ||
    generatedCards[index] ||
    link;

  const bestText = (card, link, listingId) => {
    const spans = cardTexts(card);
    const generatedName = spans.find((entry) =>
      /font-weight-heavy|line-clamp\s*:\s*2/i.test(entry.style)
    )?.text;
    if (generatedName) {
      return generatedName;
    }

    const direct =
      clean(card.querySelector(".market_listing_item_name")?.textContent) ||
      clean(card.querySelector("[data-testid*='name' i]")?.textContent) ||
      clean(card.querySelector("[class*='name' i]")?.textContent) ||
      clean(link.getAttribute("aria-label")) ||
      clean(link.getAttribute("title")) ||
      clean(link.querySelector("img")?.getAttribute("alt"));

    if (direct) {
      return direct;
    }

    const lines = clean(card.innerText)
      .split(/\s{2,}|\n+/)
      .map(clean)
      .filter(Boolean);
    const rejected = /^(starting at:|from|quantity:|\d+$|[\d,.]+\s*(usd|eur|uah|pln)?|[$]|\-)/i;
    return lines.find((line) => !rejected.test(line)) || listingId;
  };

  const typeText = (card) =>
    cardTexts(card).find((entry) => /profile background$/i.test(entry.text))?.text || "";

  const priceText = (card) =>
    cardTexts(card)
      .map((entry) => entry.text)
      .find((text) => /^(from|starting at:)\s+/i.test(text)) || "";

  const quantityText = (card) => {
    const text = clean(card.innerText);
    const match = text.match(/quantity\s+for\s+sale\s*:\s*([\d,.]+)/i);
    return match?.[1] || "";
  };

  return links
    .map((link, index) => {
      const card = cardFor(link, index);
      const imageEl = card.querySelector("img") || link.querySelector("img");
      const backgroundEl =
        card.querySelector("[style*='--bg-image']") ||
        card.querySelector("[style*='background-image']");
      const priceEl =
        card.querySelector("[data-price]") ||
        card.querySelector(".normal_price") ||
        card.querySelector(".sale_price") ||
        card.querySelector(".market_listing_price") ||
        card.querySelector("[class*='price' i]");
      const listingEl =
        card.querySelector(".market_listing_num_listings_qty") ||
        card.querySelector("[class*='quantity' i]") ||
        card.querySelector("[class*='listing' i]");

      const listingUrl = link.href || "";
      const listingId =
        card.getAttribute("data-hash-name") ||
        link.getAttribute("data-hash-name") ||
        listingIdFromUrl(listingUrl);
      const name = bestText(card, link, listingId);
      const imageUrl =
        imageEl?.currentSrc ||
        imageEl?.src ||
        imageUrlFromStyle(backgroundEl) ||
        imageUrlFromStyle(card);
      const visiblePriceText =
        clean(priceEl?.textContent) ||
        priceText(card);

      return {
        listing_id: listingId || listingUrl || `row-${index}`,
        name,
        description: typeText(card),
        game_name: clean(card.querySelector(".market_listing_game_name")?.textContent),
        listing_url: listingUrl,
        preview_url: imageUrl,
        sale_price: visiblePriceText,
        sell_listings_text: clean(listingEl?.textContent) || quantityText(card),
      };
    })
    .filter((item) => item.name && item.listing_url);
}
"""


PAGE_INFO_EXTRACTOR = r"""
() => {
  const text = (selector) => {
    const element = document.querySelector(selector);
    return element ? String(element.textContent || "").trim() : "";
  };

  const bodyText = String(document.body?.textContent || "");
  const rateLimited =
    /too many requests|rate limit|rate-limited|429/i.test(bodyText);
  const root = document.scrollingElement || document.documentElement;
  const rowCount =
    document.querySelectorAll("#searchResultsRows .market_listing_row_link").length ||
    document.querySelectorAll("a[href*='/market/listings/753/']").length;

  return {
    total_text: text("#searchResults_total"),
    row_count: rowCount,
    rate_limited: rateLimited,
    scroll_top: root.scrollTop,
    scroll_height: root.scrollHeight,
    client_height: root.clientHeight,
    near_bottom: root.scrollTop + root.clientHeight >= root.scrollHeight - 8,
    url: window.location.href,
  };
}
"""


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def local_app_data_dir() -> Path:
    if os.name == "nt":
        root = os.environ.get("LOCALAPPDATA") or os.environ.get("APPDATA")
        if root:
            return Path(root)

    xdg_state = os.environ.get("XDG_STATE_HOME")
    if xdg_state:
        return Path(xdg_state)

    return Path.home() / ".local" / "state"


def default_user_data_dir() -> Path:
    return local_app_data_dir() / "steam-profile-preview" / "market-playwright-profile"


def safe_int(value: Any, default: int = 0) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def optional_int(value: Any) -> int | None:
    if value in (None, ""):
        return None

    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def compact_item(item: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in item.items() if value not in (None, "")}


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


def stored_items(payload: dict[str, Any]) -> list[Any]:
    items = payload.get(DATA_KEY)
    return items if isinstance(items, list) else []


def parse_int_text(value: Any) -> int | None:
    text = re.sub(r"[^\d]", "", str(value or ""))
    return optional_int(text)


def clean_price_text(value: Any) -> str:
    text = str(value or "").strip()
    return re.sub(r"^(Starting at:|From)\s*", "", text, flags=re.IGNORECASE).strip()


def listing_id_from_url(url: str) -> str:
    match = MARKET_LISTING_PATH_RE.search(urlsplit(url).path)
    if not match:
        return ""
    return unquote(match.group(1))


def appid_from_listing_id(listing_id: str) -> int | None:
    appid, _, _ = listing_id.partition("-")
    return optional_int(appid)


def game_name_from_description(value: str) -> str:
    text = value.strip()
    if not PROFILE_BACKGROUND_SUFFIX_RE.search(text):
        return ""
    return PROFILE_BACKGROUND_SUFFIX_RE.sub("", text).strip()


def normalized_search_url(url: str) -> str:
    parts = urlsplit(url)
    return urlunsplit((parts.scheme, parts.netloc, parts.path, parts.query, ""))


def normalize_saved_item(item: dict[str, Any]) -> dict[str, Any] | None:
    listing_url = str(item.get("listing_url") or "").strip()
    listing_id = str(item.get("listing_id") or listing_id_from_url(listing_url)).strip()
    if not listing_id:
        return None

    name = str(item.get("name") or listing_id).strip()
    description = str(item.get("description") or "").strip()
    game_name = str(item.get("game_name") or "").strip() or game_name_from_description(description)
    preview_url = str(item.get("preview_url") or "").strip()
    price_text = clean_price_text(item.get("sale_price"))

    return compact_item(
        {
            "appid": optional_int(item.get("appid")) or appid_from_listing_id(listing_id),
            "listing_id": listing_id,
            "name": name,
            "preview_url": preview_url,
            "listing_url": listing_url,
            "description": description,
            "game_name": game_name,
            "sale_price": price_text,
            "sell_listings": optional_int(item.get("sell_listings")),
        }
    )


def normalize_browser_item(item: dict[str, Any]) -> dict[str, Any] | None:
    listing_url = str(item.get("listing_url") or "").strip()
    listing_id = str(item.get("listing_id") or listing_id_from_url(listing_url)).strip()
    if not listing_id:
        return None

    name = str(item.get("name") or listing_id).strip()
    description = str(item.get("description") or "").strip()
    game_name = str(item.get("game_name") or "").strip() or game_name_from_description(description)
    preview_url = str(item.get("preview_url") or "").strip()
    price_text = clean_price_text(item.get("sale_price"))

    return compact_item(
        {
            "appid": appid_from_listing_id(listing_id),
            "listing_id": listing_id,
            "name": name,
            "preview_url": preview_url,
            "listing_url": listing_url,
            "description": description,
            "game_name": game_name,
            "sale_price": price_text,
            "sell_listings": parse_int_text(item.get("sell_listings_text")),
        }
    )


def ordered_items(by_id: dict[str, dict[str, Any]], ordered_ids: list[str], target_count: int | None) -> list[dict[str, Any]]:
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

    return items[:target_count] if target_count is not None else items


def target_count_for(total_count: int, limit: int | None) -> int | None:
    if limit is not None:
        return min(limit, total_count) if total_count else limit
    return total_count or None


def request_matches(metadata: dict[str, Any], search_url: str) -> bool:
    return (
        str(metadata.get("search_url") or "") == normalized_search_url(search_url)
        and safe_int(metadata.get("market_appid"), MARKET_APP_ID) == MARKET_APP_ID
        and safe_int(metadata.get("community_item_class")) == PROFILE_BACKGROUND_CLASS
    )


def save_browser_json(
    path: Path,
    items: list[dict[str, Any]],
    total_count: int,
    target_count: int | None,
    status: str,
    search_url: str,
    scrolls_scraped: int,
    stable_scrolls: int,
    last_error: str | None = None,
    page_size: int = 0,
) -> None:
    metadata: dict[str, Any] = {
        "category": "backgrounds",
        "community_item_class": PROFILE_BACKGROUND_CLASS,
        "total_count": total_count,
        "saved_count": len(items),
        "page_size": page_size,
        "status": status,
        "updated_at": now_iso(),
        "search_url": normalized_search_url(search_url),
        "scrolls_scraped": scrolls_scraped,
        "stable_scrolls": stable_scrolls,
    }

    if target_count is not None and target_count != total_count:
        metadata["target_count"] = target_count
    if last_error:
        metadata["last_error"] = last_error

    write_json_object(path, {"metadata": metadata, DATA_KEY: items})


def load_existing(path: Path, force: bool) -> tuple[dict[str, dict[str, Any]], list[str], dict[str, Any]]:
    if force:
        return {}, [], {}

    payload = load_json_object(path) or {}
    metadata = payload.get("metadata", {}) if isinstance(payload.get("metadata"), dict) else {}
    by_id: dict[str, dict[str, Any]] = {}
    ordered_ids: list[str] = []

    for item in stored_items(payload):
        if not isinstance(item, dict):
            continue
        normalized = normalize_saved_item(item)
        if not normalized:
            continue
        listing_id = normalized["listing_id"]
        if listing_id not in by_id:
            ordered_ids.append(listing_id)
        by_id[listing_id] = normalized

    return by_id, ordered_ids, metadata


def wait_for_results(page: Any, timeout: float) -> None:
    timeout_ms = int(timeout * 1000)
    page.wait_for_function(
        """
        () => {
          const rows =
            document.querySelectorAll("#searchResultsRows .market_listing_row_link").length ||
            document.querySelectorAll("a[href*='/market/listings/753/']").length;
          const bodyText = String(document.body?.textContent || "");
          const total = document.querySelector("#searchResults_total")?.textContent?.trim();
          return rows > 0 || total === "0" || /too many requests|rate limit|rate-limited|429/i.test(bodyText);
        }
        """,
        timeout=timeout_ms,
    )


def scroll_to_bottom(page: Any) -> None:
    page.evaluate(
        """
        () => {
          const root = document.scrollingElement || document.documentElement;
          root.scrollTo({ top: root.scrollHeight, behavior: "smooth" });
        }
        """
    )


def add_page_items(
    rows: list[Any],
    by_id: dict[str, dict[str, Any]],
    ordered_ids: list[str],
    loaded_ids: set[str],
) -> tuple[int, int]:
    added_to_catalog = 0
    added_to_page = 0
    for row in rows:
        if not isinstance(row, dict):
            continue

        item = normalize_browser_item(row)
        if not item:
            continue

        listing_id = item["listing_id"]
        if listing_id not in loaded_ids:
            loaded_ids.add(listing_id)
            added_to_page += 1

        if listing_id not in by_id:
            ordered_ids.append(listing_id)
            added_to_catalog += 1
        by_id[listing_id] = item

    return added_to_catalog, added_to_page


def random_sleep(min_seconds: float, max_seconds: float) -> None:
    if max_seconds <= 0:
        return
    time.sleep(random.uniform(max(0, min_seconds), max(min_seconds, max_seconds)))


def scrape_market_backgrounds(args: argparse.Namespace) -> int:
    try:
        from playwright.sync_api import TimeoutError as PlaywrightTimeoutError
        from playwright.sync_api import sync_playwright
    except ImportError:
        print(
            "Playwright is not installed. Install it with:\n"
            "  python -m pip install playwright\n"
            "  python -m playwright install chromium",
            file=sys.stderr,
        )
        return 2

    by_id, ordered_ids, existing_metadata = load_existing(args.output, args.force)
    matching_existing = request_matches(existing_metadata, args.search_url)
    total_count = safe_int(existing_metadata.get("total_count")) if matching_existing else 0
    target_count = target_count_for(total_count, args.limit)

    if not args.force and matching_existing and existing_metadata.get("status") == "partial":
        print(f"Resuming with {len(by_id)} saved backgrounds; visible cards will be deduped while scrolling.")
    elif by_id and not matching_existing:
        by_id = {}
        ordered_ids = []

    scrolls_scraped = 0
    stable_scrolls = 0
    loaded_ids: set[str] = set()

    with sync_playwright() as playwright:
        context = playwright.chromium.launch_persistent_context(
            user_data_dir=str(args.user_data_dir),
            channel=args.channel,
            headless=args.headless,
            slow_mo=args.slow_mo,
            viewport={"width": args.viewport_width, "height": args.viewport_height},
            locale=args.locale,
        )
        page = context.pages[0] if context.pages else context.new_page()
        page.set_default_timeout(int(args.timeout * 1000))

        try:
            page.goto(
                args.search_url,
                wait_until="domcontentloaded",
                timeout=int(args.timeout * 1000),
            )

            if args.manual_start:
                print("Browser is ready. Log in or adjust the page if needed, then press Enter here to start scraping.", flush=True)
                input()

            wait_for_results(page, args.timeout)

            while True:
                info = page.evaluate(PAGE_INFO_EXTRACTOR)
                rows = page.evaluate(ROW_EXTRACTOR)
                page_size = len(rows)

                if info.get("rate_limited") and not rows:
                    items = ordered_items(by_id, ordered_ids, target_count)
                    save_browser_json(
                        args.output,
                        items,
                        total_count,
                        target_count,
                        "partial",
                        args.search_url,
                        scrolls_scraped,
                        stable_scrolls,
                        "Steam displayed a rate-limit response before rendering cards.",
                        page_size=page_size,
                    )
                    print(f"Rate limited; saved {len(items)} backgrounds to {args.output}.", file=sys.stderr)
                    return 1

                parsed_total_count = parse_int_text(info.get("total_text")) or 0
                total_count = max(total_count, parsed_total_count)
                target_count = target_count_for(total_count, args.limit)

                added_to_catalog, added_to_page = add_page_items(rows, by_id, ordered_ids, loaded_ids)
                items = ordered_items(by_id, ordered_ids, target_count)
                stable_scrolls = stable_scrolls + 1 if added_to_page == 0 else 0
                print(
                    f"Scroll {scrolls_scraped}: {len(rows)} visible cards, "
                    f"{added_to_page} newly loaded, {added_to_catalog} new to file, "
                    f"{len(items)}/{target_count or '?'} saved, stable={stable_scrolls}/{args.stable_scrolls}."
                )

                reached_limit = args.limit is not None and len(items) >= args.limit
                reached_scroll_limit = args.max_scrolls is not None and scrolls_scraped >= args.max_scrolls
                reached_end = stable_scrolls >= args.stable_scrolls
                status = "complete" if reached_limit or reached_end else "partial"

                if scrolls_scraped % args.checkpoint_every_scrolls == 0 or reached_limit or reached_scroll_limit or reached_end:
                    save_browser_json(
                        args.output,
                        items,
                        total_count,
                        target_count,
                        status,
                        args.search_url,
                        scrolls_scraped,
                        stable_scrolls,
                        page_size=page_size,
                    )

                if reached_limit:
                    print(f"Limit reached; wrote {len(items)} backgrounds to {args.output}.")
                    break

                if reached_scroll_limit:
                    save_browser_json(
                        args.output,
                        items,
                        total_count,
                        target_count,
                        "partial",
                        args.search_url,
                        scrolls_scraped,
                        stable_scrolls,
                        page_size=page_size,
                    )
                    print(f"Max scrolls reached; saved partial progress to {args.output}.")
                    break

                if reached_end:
                    save_browser_json(
                        args.output,
                        items,
                        total_count,
                        target_count,
                        "complete",
                        args.search_url,
                        scrolls_scraped,
                        stable_scrolls,
                        page_size=page_size,
                    )
                    print(f"No new cards after {stable_scrolls} scrolls; wrote {len(items)} market backgrounds to {args.output}.")
                    break

                scrolls_scraped += 1
                scroll_to_bottom(page)
                random_sleep(args.delay_min, args.delay_max)

                if args.long_break_every_scrolls and scrolls_scraped % args.long_break_every_scrolls == 0:
                    print("Taking a long break before continuing...")
                    random_sleep(args.long_break_min, args.long_break_max)

        except PlaywrightTimeoutError as error:
            items = ordered_items(by_id, ordered_ids, target_count)
            save_browser_json(
                args.output,
                items,
                total_count,
                target_count,
                "partial",
                args.search_url,
                scrolls_scraped,
                stable_scrolls,
                f"Timed out waiting for Steam Market page state: {error}",
            )
            print(f"Timed out; saved partial progress to {args.output}.", file=sys.stderr)
            return 1
        finally:
            context.close()

    return 0


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Scrape Steam Market profile backgrounds by opening the real market page in Playwright "
            "and scrolling the result grid until no new cards load."
        )
    )
    parser.add_argument("-o", "--output", type=Path, default=DEFAULT_OUTPUT, help="Output JSON path.")
    parser.add_argument("--search-url", default=DEFAULT_SEARCH_URL, help="Steam Market search URL to open.")
    parser.add_argument("--user-data-dir", type=Path, default=default_user_data_dir(), help="Persistent browser profile path.")
    parser.add_argument("--channel", default=None, help="Optional browser channel, for example 'chrome'.")
    parser.add_argument("--headless", action="store_true", default=False, help="Run without a visible browser window.")
    parser.add_argument("--manual-start", action="store_true", default=False, help="Pause after opening the page.")
    parser.add_argument("--slow-mo", type=float, default=0, help="Playwright slow motion delay in milliseconds.")
    parser.add_argument("--locale", default="en-US", help="Browser locale.")
    parser.add_argument("--viewport-width", type=int, default=1366, help="Browser viewport width.")
    parser.add_argument("--viewport-height", type=int, default=900, help="Browser viewport height.")
    parser.add_argument("--timeout", type=float, default=60.0, help="Seconds to wait for page updates.")
    parser.add_argument("--max-scrolls", type=int, help="Maximum scroll attempts in this run.")
    parser.add_argument("--max-pages", dest="max_scrolls", type=int, help="Alias for --max-scrolls.")
    parser.add_argument("-l", "--limit", type=int, help="Maximum number of backgrounds to save.")
    parser.add_argument("--delay-min", type=float, default=DEFAULT_DELAY_MIN, help="Minimum delay before each scroll.")
    parser.add_argument("--delay-max", type=float, default=DEFAULT_DELAY_MAX, help="Maximum delay before each scroll.")
    parser.add_argument(
        "--stable-scrolls",
        type=int,
        default=DEFAULT_STABLE_SCROLLS,
        help="Stop after this many consecutive scrolls load no new visible listing ids.",
    )
    parser.add_argument(
        "--checkpoint-every-scrolls",
        type=int,
        default=DEFAULT_CHECKPOINT_EVERY_SCROLLS,
        help="Save progress after this many scrolls.",
    )
    parser.add_argument(
        "--long-break-every-scrolls",
        type=int,
        default=DEFAULT_LONG_BREAK_EVERY_SCROLLS,
        help="Take a longer break after this many scrolls. Use 0 to disable.",
    )
    parser.add_argument("--long-break-min", type=float, default=DEFAULT_LONG_BREAK_MIN, help="Minimum long break seconds.")
    parser.add_argument("--long-break-max", type=float, default=DEFAULT_LONG_BREAK_MAX, help="Maximum long break seconds.")
    parser.add_argument("-f", "--force", action="store_true", default=False, help="Ignore saved progress.")
    return parser.parse_args()


def main() -> int:
    args = parse_args()

    if args.delay_max < args.delay_min:
        print("Error: --delay-max must be greater than or equal to --delay-min.", file=sys.stderr)
        return 2
    if args.long_break_max < args.long_break_min:
        print("Error: --long-break-max must be greater than or equal to --long-break-min.", file=sys.stderr)
        return 2
    if args.checkpoint_every_scrolls <= 0:
        print("Error: --checkpoint-every-scrolls must be positive.", file=sys.stderr)
        return 2
    if args.stable_scrolls <= 0:
        print("Error: --stable-scrolls must be positive.", file=sys.stderr)
        return 2

    return scrape_market_backgrounds(args)


if __name__ == "__main__":
    raise SystemExit(main())
