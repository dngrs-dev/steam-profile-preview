globalThis.SteamProfilePreview = globalThis.SteamProfilePreview || {};

let steamProfilePreviewCatalogRequest = null;

function steamProfilePreviewSendRuntimeMessage(message) {
  return new Promise((resolve, reject) => {
    if (!globalThis.chrome?.runtime?.sendMessage) {
      reject(new Error("Extension runtime messaging is unavailable."));
      return;
    }

    chrome.runtime.sendMessage(message, (response) => {
      const runtimeError = chrome.runtime.lastError;
      if (runtimeError) {
        reject(new Error(runtimeError.message));
        return;
      }

      if (!response?.ok) {
        reject(new Error(response?.error?.message || "Catalog request failed."));
        return;
      }

      resolve(response);
    });
  });
}

async function steamProfilePreviewRuntimeLoadCatalog(options = {}) {
  const response = await steamProfilePreviewSendRuntimeMessage({
    type: "SPP_LOAD_CATALOG",
    force: Boolean(options.force),
  });
  return response.catalog;
}

async function steamProfilePreviewLoadCatalogState(options = {}) {
  const response = await steamProfilePreviewSendRuntimeMessage({
    type: "SPP_GET_CATALOG_STATE",
    force: Boolean(options.force),
  });
  return response.state;
}

async function steamProfilePreviewGetCatalogItems(params = {}) {
  const response = await steamProfilePreviewSendRuntimeMessage({
    type: "SPP_GET_ITEMS",
    params,
  });
  return response.page;
}

async function steamProfilePreviewGetCatalogItem(id) {
  const response = await steamProfilePreviewSendRuntimeMessage({
    type: "SPP_GET_ITEM",
    id,
  });
  return response.item;
}

function steamProfilePreviewRuntimePreloadCatalog() {
  if (!globalThis.chrome?.runtime?.sendMessage) {
    return;
  }

  chrome.runtime.sendMessage({ type: "SPP_PRELOAD_CATALOG" }, () => {
    const runtimeError = chrome.runtime.lastError;
    if (runtimeError) {
      console.warn("Steam Profile Preview: catalog preload request failed.", runtimeError.message);
    }
  });
}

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
    steamProfilePreviewCatalogRequest = steamProfilePreviewRuntimeLoadCatalog(options)
      .catch((error) => {
        console.warn(
          "Steam Profile Preview: IndexedDB catalog request failed, falling back to direct fetch.",
          error
        );
        return steamProfilePreviewFetchCatalog();
      })
      .finally(() => {
        steamProfilePreviewCatalogRequest = null;
      });
  }

  const catalog = await steamProfilePreviewCatalogRequest;
  await globalThis.SteamProfilePreview.setCachedCatalog(catalog);
  return {
    ...catalog,
    fromCache: Boolean(catalog.fromCache),
  };
}

globalThis.SteamProfilePreview.fetchCatalog = steamProfilePreviewFetchCatalog;
globalThis.SteamProfilePreview.loadCatalog = steamProfilePreviewLoadCatalog;
globalThis.SteamProfilePreview.loadCatalogState = steamProfilePreviewLoadCatalogState;
globalThis.SteamProfilePreview.getCatalogItems = steamProfilePreviewGetCatalogItems;
globalThis.SteamProfilePreview.getCatalogItem = steamProfilePreviewGetCatalogItem;
globalThis.SteamProfilePreview.preloadCatalog = steamProfilePreviewRuntimePreloadCatalog;
