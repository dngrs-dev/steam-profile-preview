globalThis.SteamProfilePreview = globalThis.SteamProfilePreview || {};

let steamProfilePreviewCatalogRequest = null;

async function steamProfilePreviewFetchJson(source) {
  const response = await fetch(source.url, {
    cache: "no-store",
    credentials: "omit",
  });

  if (!response.ok) {
    throw new Error(`${source.url}: HTTP ${response.status}`);
  }

  return response.json();
}

async function steamProfilePreviewFetchCatalog() {
  const results = await Promise.all(
    globalThis.SteamProfilePreview.DATA_SOURCES.map(async (source) => {
      try {
        const data = await steamProfilePreviewFetchJson(source);
        return { source, data };
      } catch (error) {
        return { source, error };
      }
    })
  );

  const catalog = globalThis.SteamProfilePreview.normalizeCatalog(results);
  catalog.loadedAt = new Date().toISOString();

  const loadedCount = Object.values(catalog.items).reduce(
    (total, list) => total + list.length,
    0
  );

  if (!loadedCount) {
    throw new Error("Could not load any Steam Profile Preview catalog data.");
  }

  await globalThis.SteamProfilePreview.setCachedCatalog(catalog);
  return catalog;
}

async function steamProfilePreviewLoadCatalog(options = {}) {
  if (!options.force) {
    const cached = await globalThis.SteamProfilePreview.getCachedCatalog();
    if (cached) {
      return {
        ...cached,
        fromCache: true,
      };
    }
  }

  if (!steamProfilePreviewCatalogRequest || options.force) {
    steamProfilePreviewCatalogRequest = steamProfilePreviewFetchCatalog()
      .finally(() => {
        steamProfilePreviewCatalogRequest = null;
      });
  }

  const catalog = await steamProfilePreviewCatalogRequest;
  return {
    ...catalog,
    fromCache: false,
  };
}

globalThis.SteamProfilePreview.fetchCatalog = steamProfilePreviewFetchCatalog;
globalThis.SteamProfilePreview.loadCatalog = steamProfilePreviewLoadCatalog;
