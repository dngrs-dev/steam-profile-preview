globalThis.SteamProfilePreview = globalThis.SteamProfilePreview || {};

let steamProfilePreviewMemoryCatalog = null;
let steamProfilePreviewMemoryCatalogSavedAt = 0;

async function steamProfilePreviewGetCachedCatalog() {
  const ttlMs = globalThis.SteamProfilePreview.CATALOG_CACHE_TTL_MS;

  if (!steamProfilePreviewMemoryCatalog || !steamProfilePreviewMemoryCatalogSavedAt) {
    return null;
  }

  if (Date.now() - steamProfilePreviewMemoryCatalogSavedAt > ttlMs) {
    return null;
  }

  return steamProfilePreviewMemoryCatalog;
}

async function steamProfilePreviewSetCachedCatalog(catalog) {
  steamProfilePreviewMemoryCatalog = catalog;
  steamProfilePreviewMemoryCatalogSavedAt = Date.now();
}

globalThis.SteamProfilePreview.getCachedCatalog = steamProfilePreviewGetCachedCatalog;
globalThis.SteamProfilePreview.setCachedCatalog = steamProfilePreviewSetCachedCatalog;
