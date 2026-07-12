globalThis.SteamProfilePreview = globalThis.SteamProfilePreview || {};

let sppOriginalBackgroundState = null;

function sppCssUrl(value) {
  return `url("${String(value).replace(/"/g, "%22")}")`;
}

function sppProfilePage() {
  return (
    document.querySelector(globalThis.SteamProfilePreview.SELECTORS.profilePage) ||
    document.querySelector("div.profile_page") ||
    document.querySelector(".profile_page")
  );
}

function sppEnsureAnimatedBackground(profilePage) {
  let layer = profilePage.querySelector(globalThis.SteamProfilePreview.SELECTORS.animatedBackground);

  if (!layer) {
    layer = document.createElement("div");
    layer.className = "profile_animated_background";
    profilePage.prepend(layer);
  }

  layer.classList.add("spp-applied-background-video");
  return layer;
}

function sppClearAnimatedBackground(profilePage) {
  const layers = profilePage.querySelectorAll(globalThis.SteamProfilePreview.SELECTORS.animatedBackground);
  layers.forEach((layer) => {
    layer.remove();
  });
}

function sppPlayAnimatedBackground(profilePage) {
  profilePage.querySelectorAll(`${globalThis.SteamProfilePreview.SELECTORS.animatedBackground} video`).forEach((video) => {
    video.play().catch(() => {});
  });
}

function sppCaptureBackgroundState(profilePage) {
  if (sppOriginalBackgroundState) {
    return;
  }

  sppOriginalBackgroundState = {
    className: profilePage.className,
    style: profilePage.getAttribute("style"),
    animatedLayers: Array.from(
      profilePage.querySelectorAll(globalThis.SteamProfilePreview.SELECTORS.animatedBackground)
    ).map((layer) => layer.cloneNode(true)),
    profileContentClassName: document.querySelector(
      globalThis.SteamProfilePreview.SELECTORS.profileContent
    )?.className,
  };
}

function sppApplyBackground(item) {
  const profilePage = sppProfilePage();
  if (!profilePage || !item?.previewUrl) {
    return false;
  }

  sppCaptureBackgroundState(profilePage);
  profilePage.classList.add("has_profile_background");
  profilePage.classList.toggle("full_width_background", !item.tiled);
  profilePage.style.backgroundImage = sppCssUrl(item.previewUrl);
  profilePage.style.backgroundPosition = "center top";
  profilePage.style.backgroundRepeat = item.tiled ? "repeat" : "no-repeat";
  profilePage.style.backgroundSize = item.tiled ? "auto" : "max(1920px, 100%) auto";

  const profileContent = document.querySelector(globalThis.SteamProfilePreview.SELECTORS.profileContent);
  if (profileContent) {
    profileContent.classList.add("has_profile_background");
  }

  if (item.videoWebm || item.videoMp4) {
    const layer = sppEnsureAnimatedBackground(profilePage);
    const video = document.createElement("video");
    video.playsInline = true;
    video.autoplay = true;
    video.muted = true;
    video.loop = true;
    video.poster = item.previewUrl;

    if (item.videoWebm) {
      const source = document.createElement("source");
      source.src = item.videoWebm;
      source.type = "video/webm";
      video.append(source);
    }

    if (item.videoMp4) {
      const source = document.createElement("source");
      source.src = item.videoMp4;
      source.type = "video/mp4";
      video.append(source);
    }

    layer.replaceChildren(video);
    video.play().catch(() => {});
  } else {
    sppClearAnimatedBackground(profilePage);
  }

  return true;
}

function sppResetBackground() {
  const profilePage = sppProfilePage();
  if (!profilePage || !sppOriginalBackgroundState) {
    return false;
  }

  sppClearAnimatedBackground(profilePage);
  profilePage.className = sppOriginalBackgroundState.className;

  if (sppOriginalBackgroundState.style === null) {
    profilePage.removeAttribute("style");
  } else {
    profilePage.setAttribute("style", sppOriginalBackgroundState.style);
  }

  for (const layer of sppOriginalBackgroundState.animatedLayers) {
    profilePage.prepend(layer.cloneNode(true));
  }
  sppPlayAnimatedBackground(profilePage);

  const profileContent = document.querySelector(globalThis.SteamProfilePreview.SELECTORS.profileContent);
  if (profileContent && sppOriginalBackgroundState.profileContentClassName !== undefined) {
    profileContent.className = sppOriginalBackgroundState.profileContentClassName;
  }

  return true;
}

globalThis.SteamProfilePreview.applyBackground = sppApplyBackground;
globalThis.SteamProfilePreview.resetBackground = sppResetBackground;
