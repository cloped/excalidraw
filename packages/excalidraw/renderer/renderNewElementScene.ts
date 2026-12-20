import { throttleRAF } from "@excalidraw/common";

import {
  getTargetFrame,
  isInvisiblySmallElement,
  renderElement,
  shouldApplyFrameClip,
} from "@excalidraw/element";

import {
  bootstrapCanvas,
  getNormalizedCanvasDimensions,
  snapScrollToDevicePixels,
} from "./helpers";

import { frameClip } from "./staticScene";

import type { NewElementSceneRenderConfig } from "../scene/types";

const _renderNewElementScene = ({
  canvas,
  rc,
  newElement,
  elementsMap,
  allElementsMap,
  scale,
  appState: unsnappedAppState,
  renderConfig,
}: NewElementSceneRenderConfig) => {
  if (canvas) {
    // the same whole-device-pixel scroll the static scene draws at
    const appState = snapScrollToDevicePixels(unsnappedAppState, scale);
    const [normalizedWidth, normalizedHeight] = getNormalizedCanvasDimensions(
      canvas,
      scale,
    );

    const { isHighlighterPenDrawing = false } = renderConfig; //zsviczian

    const context = bootstrapCanvas({
      canvas,
      scale,
      normalizedWidth,
      normalizedHeight,
      theme: appState.theme, //zsviczian
      viewBackgroundColor: isHighlighterPenDrawing
        ? appState.viewBackgroundColor
        : "transparent", //zsviczian
    });

    context.save();

    // Apply zoom
    context.scale(appState.zoom.value, appState.zoom.value);

    if (newElement && newElement.type !== "selection") {
      // e.g. when creating arrows and we're still below the arrow drag distance
      // threshold
      // (for now we skip render only with elements while we're creating to be
      // safe)
      if (isInvisiblySmallElement(newElement)) {
        return;
      }

      const frameId = newElement.frameId || appState.frameToHighlight?.id;

      if (
        frameId &&
        appState.frameRendering.enabled &&
        appState.frameRendering.clip
      ) {
        const frame = getTargetFrame(newElement, elementsMap, appState);

        if (
          frame &&
          shouldApplyFrameClip(newElement, frame, appState, elementsMap)
        ) {
          frameClip(frame, context, renderConfig, appState);
        }
      }

      const renderTargetElement = newElement;

      renderElement(
        renderTargetElement,
        elementsMap,
        allElementsMap,
        rc,
        context,
        renderConfig,
        appState,
      );
    } else {
      context.clearRect(0, 0, normalizedWidth, normalizedHeight);
    }

    context.restore();
  }
};

export const renderNewElementSceneThrottled = throttleRAF(
  (config: NewElementSceneRenderConfig) => {
    _renderNewElementScene(config);
  },
);

/** What each element in progress was last drawn with, and where. */
const newElementScenes = new WeakMap<object, NewElementSceneRenderConfig>();

/** Called once the canvas an element in progress was drawn on is let go. */
export const forgetNewElementScene = (
  newElement: NonNullable<NewElementSceneRenderConfig["newElement"]>,
) => {
  newElementScenes.delete(newElement);
};

/**
 * Draws an element in progress again where it was last drawn, as `shown`:
 * the element as it is now, or a copy of it to show in its place. A pen
 * stroke grows on every frame, and this spares rendering the editor for it.
 *
 * @returns false when there is nothing to draw it on yet
 */
export const repaintNewElement = (
  newElement: NonNullable<NewElementSceneRenderConfig["newElement"]>,
  shown: NonNullable<NewElementSceneRenderConfig["newElement"]> = newElement,
) => {
  const scene = newElementScenes.get(newElement);
  if (!scene?.canvas?.isConnected) {
    return false;
  }
  renderNewElementSceneThrottled.cancel();
  _renderNewElementScene({ ...scene, newElement: shown });
  return true;
};

export const renderNewElementScene = (
  renderConfig: NewElementSceneRenderConfig,
  throttle?: boolean,
) => {
  if (renderConfig.newElement) {
    newElementScenes.set(renderConfig.newElement, renderConfig);
  }
  if (throttle) {
    renderNewElementSceneThrottled(renderConfig);
    return;
  }

  _renderNewElementScene(renderConfig);
};
