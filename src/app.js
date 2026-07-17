(function () {
  const SPP = globalThis.SteamProfilePreview = globalThis.SteamProfilePreview || {};

  if (SPP.createRawCatalogClient) {
    Object.assign(SPP, SPP.createRawCatalogClient());
  }

  SPP.installCustomizerModal?.();

  document.querySelector("[data-open-customizer]")?.addEventListener("click", () => {
    SPP.openModal?.();
  });
})();
