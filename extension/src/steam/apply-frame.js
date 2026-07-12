globalThis.SteamProfilePreview = globalThis.SteamProfilePreview || {};

let sppOriginalFrameState = null;

function sppHeaderAvatar() {
  return document.querySelector(globalThis.SteamProfilePreview.SELECTORS.headerAvatar);
}

function sppHeaderAvatarInnerForFrame() {
  return (
    document.querySelector(globalThis.SteamProfilePreview.SELECTORS.headerAvatarInner) ||
    document.querySelector(globalThis.SteamProfilePreview.SELECTORS.headerAvatar)
  );
}

function sppFrameUrl(item) {
  return item?.thumbnailUrl || item?.previewUrl || "";
}

function sppStaticFrameUrl(item) {
  return item?.previewUrl || item?.thumbnailUrl || "";
}

function sppCreateFramePicture(frameUrl, staticUrl) {
  const picture = document.createElement("picture");
  const reducedMotionSource = document.createElement("source");
  reducedMotionSource.media = "(prefers-reduced-motion: reduce)";
  reducedMotionSource.srcset = staticUrl;

  const animatedSource = document.createElement("source");
  animatedSource.srcset = frameUrl;

  const image = document.createElement("img");
  image.src = frameUrl;
  image.alt = "";

  picture.append(reducedMotionSource, animatedSource, image);
  return picture;
}

function sppEnsureAvatarFrame(inner) {
  let frame = inner.querySelector(":scope > .profile_avatar_frame");
  if (!frame) {
    frame = document.createElement("div");
    frame.className = "profile_avatar_frame";
    inner.prepend(frame);
  }
  return frame;
}

function sppCaptureFrameState(avatar, inner) {
  if (sppOriginalFrameState) {
    return;
  }

  const frame = inner.querySelector(":scope > .profile_avatar_frame");
  sppOriginalFrameState = {
    avatarClassName: avatar.className,
    frame: frame?.cloneNode(true) || null,
    hadFrame: Boolean(frame),
  };
}

function sppApplyFrame(item) {
  const avatar = sppHeaderAvatar();
  const inner = sppHeaderAvatarInnerForFrame();
  const frameUrl = sppFrameUrl(item);
  if (!avatar || !inner || !frameUrl) {
    return false;
  }

  sppCaptureFrameState(avatar, inner);
  const frame = sppEnsureAvatarFrame(inner);
  const staticUrl = sppStaticFrameUrl(item);

  frame.replaceChildren(sppCreateFramePicture(frameUrl, staticUrl));

  avatar.classList.add("spp-has-custom-frame");
  return true;
}

function sppResetFrame() {
  const avatar = sppHeaderAvatar();
  const inner = sppHeaderAvatarInnerForFrame();
  if (!avatar || !inner || !sppOriginalFrameState) {
    return false;
  }

  const frame = inner.querySelector(":scope > .profile_avatar_frame");
  if (frame) {
    frame.remove();
  }

  if (sppOriginalFrameState.hadFrame && sppOriginalFrameState.frame) {
    inner.prepend(sppOriginalFrameState.frame.cloneNode(true));
  }

  avatar.className = sppOriginalFrameState.avatarClassName;
  return true;
}

globalThis.SteamProfilePreview.applyFrame = sppApplyFrame;
globalThis.SteamProfilePreview.resetFrame = sppResetFrame;
