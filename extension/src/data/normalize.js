globalThis.SteamProfilePreview = globalThis.SteamProfilePreview || {};

function steamProfilePreviewNormalizeItem(rawItem, source) {
  const name =
    rawItem.title ||
    rawItem.name ||
    rawItem.market_hash_name ||
    rawItem.type ||
    "Untitled item";
  const previewUrl =
    rawItem.preview_url ||
    rawItem.image_large ||
    rawItem.thumbnail_url ||
    rawItem.thumnail_url ||
    "";
  const thumbnailUrl =
    rawItem.thumbnail_url ||
    rawItem.thumnail_url ||
    rawItem.image_small ||
    rawItem.preview_url ||
    "";
  const stableId = rawItem.id || rawItem.defid || rawItem.classid || `${source.url}-${name}`;

  return {
    id: `${source.type}:${source.source}:${stableId}`,
    type: source.type,
    source: source.source,
    name,
    previewUrl,
    thumbnailUrl,
    pointCost: rawItem.point_cost || "",
    marketPrice: rawItem.sale_price || rawItem.min_sell_price || "",
    animated: Boolean(rawItem.animated || rawItem.movie_webm || rawItem.movie_mp4),
    tiled: Boolean(rawItem.tiled),
    videoWebm: rawItem.movie_webm || rawItem.movie_webm_small || "",
    videoMp4: rawItem.movie_mp4 || rawItem.movie_mp4_small || "",
    searchText: [
      name,
      rawItem.description,
      rawItem.market_hash_name,
      rawItem.type,
      source.source,
      rawItem.point_cost,
      rawItem.sale_price,
      rawItem.min_sell_price,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase(),
  };
}

function steamProfilePreviewEmptyCatalog() {
  return {
    backgrounds: [],
    avatars: [],
    frames: [],
    miniProfiles: [],
  };
}

function steamProfilePreviewNormalizeCatalog(results) {
  const items = steamProfilePreviewEmptyCatalog();
  const errors = [];

  for (const result of results) {
    if (result.error) {
      errors.push({
        url: result.source.url,
        message: result.error.message || String(result.error),
      });
      continue;
    }

    const rawItems = result.data?.[result.source.key];
    if (!Array.isArray(rawItems)) {
      errors.push({
        url: result.source.url,
        message: `Missing array "${result.source.key}".`,
      });
      continue;
    }

    items[result.source.type].push(
      ...rawItems.map((item) => steamProfilePreviewNormalizeItem(item, result.source))
    );
  }

  return { items, errors };
}

globalThis.SteamProfilePreview.emptyCatalog = steamProfilePreviewEmptyCatalog;
globalThis.SteamProfilePreview.normalizeCatalog = steamProfilePreviewNormalizeCatalog;
globalThis.SteamProfilePreview.normalizeItem = steamProfilePreviewNormalizeItem;
