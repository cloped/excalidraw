import {
  applyDarkModeFilter,
  COLOR_WHITE,
  FRAME_STYLE,
  isShallowEqual,
  THEME,
  throttleRAF,
} from "@excalidraw/common";
import { isElementLink } from "@excalidraw/element";
import { createPlaceholderEmbeddableLabel } from "@excalidraw/element";
import { getBoundTextElement } from "@excalidraw/element";
import {
  isEmbeddableElement,
  isIframeLikeElement,
  isTextElement,
} from "@excalidraw/element";
import {
  elementOverlapsWithFrame,
  getTargetFrame,
  isFrameClippable,
  shouldApplyFrameClip,
} from "@excalidraw/element";

import {
  getRenderElementWithPositionOverride,
  resolveElementRenderState,
  renderElement,
  withSavedContext,
} from "@excalidraw/element";

import { getRenderEnvironment } from "@excalidraw/element/renderEnvironment";

import { getElementAbsoluteCoords } from "@excalidraw/element";

import type { RenderEnvironment } from "@excalidraw/element/renderEnvironment";

import type { ElementRenderState } from "@excalidraw/element";

import type {
  ElementsMap,
  ExcalidrawElement,
  ExcalidrawFrameLikeElement,
  NonDeletedExcalidrawElement,
} from "@excalidraw/element/types";

import {
  getExternalLinkImg,
  getElementLinkImg,
  getLinkHandleFromCoords,
} from "../components/hyperlink/helpers";
import { frameTime, withShownElements } from "../remoteTransforms";
import { addElementRenderOffsets } from "../renderOverrides";

import {
  bootstrapCanvas,
  getNormalizedCanvasDimensions,
  snapScrollToDevicePixels,
} from "./helpers";

import type {
  StaticCanvasRenderConfig,
  StaticSceneRenderConfig,
} from "../scene/types";
import type { AppState, StaticCanvasAppState, Zoom } from "../types";

/**
 * A render failure is per-element on purpose, on export too: one bad element
 * must not blank the canvas or fail the export, the rest of the scene
 * survives it.
 */
const logElementRenderError = (
  error: unknown,
  element: NonDeletedExcalidrawElement,
) => {
  console.error(
    error,
    element.id,
    element.x,
    element.y,
    element.width,
    element.height,
  );
};

/*const GridLineColor = {
  [THEME.LIGHT]: {
    bold: "#dddddd",
    regular: "#e5e5e5",
  },
  [THEME.DARK]: {
    bold: applyDarkModeFilter("#dddddd"),
    regular: applyDarkModeFilter("#e5e5e5"),
  },
} as const;*/ //zsviczian

const strokeGrid = (
  context: CanvasRenderingContext2D,
  /** grid cell pixel size */
  gridSize: number,
  /** setting to 1 will disble bold lines */
  gridStep: number,
  scrollX: number,
  scrollY: number,
  zoom: Zoom,
  theme: StaticCanvasRenderConfig["theme"],
  width: number,
  height: number,
  gridLineColor: { Bold: string; Regular: string }, //zsviczian
  gridDirection: { horizontal: boolean; vertical: boolean } = {
    horizontal: true,
    vertical: true,
  }, //zsviczian
  scale: number,
) => {
  const bold = //zsviczian
    theme === THEME.DARK
      ? applyDarkModeFilter(gridLineColor.Bold)
      : gridLineColor.Bold;
  const regular = //zsviczian
    theme === THEME.DARK
      ? applyDarkModeFilter(gridLineColor.Regular)
      : gridLineColor.Regular;
  const offsetX = (scrollX % gridSize) - gridSize;
  const offsetY = (scrollY % gridSize) - gridSize;

  const actualGridSize = gridSize * zoom.value;

  const spaceWidth = 1 / zoom.value;

  // scene units → device pixels
  const devicePixels = zoom.value * scale;

  // A line at least a device pixel wide is drawn a whole number of device
  // pixels wide and centered to cover them exactly — on the half pixel when
  // the count is odd. Straddling a pixel boundary renders it as two lighter
  // pixels, which is how the grid looked at every zoom but 100%. Thinner
  // lines (zoomed far out) keep their sub-pixel width: their lightness is
  // the point.
  const snap = (position: number, maxWidthInCssPixels: number) => {
    // a line is `min(1 / zoom, max)` scene units wide; computed straight in
    // device pixels, so `(1 / zoom) × zoom` never lands just under 1
    const widthInDevicePixels = Math.min(
      scale,
      maxWidthInCssPixels * devicePixels,
    );
    if (widthInDevicePixels < 1) {
      return { position, lineWidth: widthInDevicePixels / devicePixels };
    }
    const wholeWidth = Math.round(widthInDevicePixels);
    const center = wholeWidth % 2 ? 0.5 : 0;
    return {
      position:
        (Math.round(position * devicePixels - center) + center) / devicePixels,
      lineWidth: wholeWidth / devicePixels,
    };
  };

  context.save();

  // vertical lines
  if (gridDirection.vertical) {
    //zsviczian
    for (let x = offsetX; x < offsetX + width + gridSize * 2; x += gridSize) {
      const isBold =
        gridStep > 1 && Math.round(x - scrollX) % (gridStep * gridSize) === 0;
      // don't render regular lines when zoomed out and they're barely visible
      if (!isBold && actualGridSize < 10) {
        continue;
      }

      const { position, lineWidth } = snap(x, isBold ? 4 : 1);
      context.lineWidth = lineWidth;
      const lineDash = [lineWidth * 3, spaceWidth + (lineWidth + spaceWidth)];

      context.beginPath();
      context.setLineDash(isBold ? [] : lineDash);
      context.strokeStyle = isBold ? bold : regular; //zsviczian
      context.moveTo(position, offsetY - gridSize);
      context.lineTo(position, Math.ceil(offsetY + height + gridSize * 2));
      context.stroke();
    }
  }

  if (gridDirection.horizontal) {
    //zsviczian
    for (let y = offsetY; y < offsetY + height + gridSize * 2; y += gridSize) {
      const isBold =
        gridStep > 1 && Math.round(y - scrollY) % (gridStep * gridSize) === 0;
      if (!isBold && actualGridSize < 10) {
        continue;
      }

      const { position, lineWidth } = snap(y, isBold ? 4 : 1);
      context.lineWidth = lineWidth;
      const lineDash = [lineWidth * 3, spaceWidth + (lineWidth + spaceWidth)];

      context.beginPath();
      context.setLineDash(isBold ? [] : lineDash);
      context.strokeStyle = isBold ? bold : regular; //zsviczian
      context.moveTo(offsetX - gridSize, position);
      context.lineTo(Math.ceil(offsetX + width + gridSize * 2), position);
      context.stroke();
    }
  }
  context.restore();
};

export const frameClip = (
  frame: ExcalidrawFrameLikeElement,
  context: CanvasRenderingContext2D,
  renderConfig: StaticCanvasRenderConfig,
  appState: StaticCanvasAppState,
) => {
  context.translate(frame.x + appState.scrollX, frame.y + appState.scrollY);
  context.beginPath();
  if (context.roundRect) {
    context.roundRect(
      0,
      0,
      frame.width,
      frame.height,
      FRAME_STYLE.radius / appState.zoom.value,
    );
  } else {
    context.rect(0, 0, frame.width, frame.height);
  }
  context.clip();
  context.translate(
    -(frame.x + appState.scrollX),
    -(frame.y + appState.scrollY),
  );
};

type LinkIconCanvasCacheType = "regularLink" | "elementLink";

const linkIconCanvasCache = new WeakMap<
  RenderEnvironment,
  Map<string, HTMLCanvasElement>
>();
const LINK_ICON_CACHE_MAX_ENTRIES = 8;

const getLinkIconCacheKey = (
  type: LinkIconCanvasCacheType,
  canvasWidth: number,
  canvasHeight: number,
  backgroundColor: string,
  linkOpacity: number, // zsviczian -- baked opacity is editor state, not environment identity
) => `${type}:${canvasWidth}x${canvasHeight}:${backgroundColor}:${linkOpacity}`; // zsviczian -- isolate host opacity variants

const renderLinkIcon = (
  element: NonDeletedExcalidrawElement,
  context: CanvasRenderingContext2D,
  appState: StaticCanvasAppState,
  elementsMap: ElementsMap,
  renderState: ElementRenderState,
  /** backing-store scale, see StaticCanvasRenderConfig["scale"] */
  scale: number,
  renderEnvironment: RenderEnvironment,
) => {
  if (
    (element.link || element.hasTextLink) &&
    !appState.selectedElementIds[element.id]
  ) {
    //zsviczian
    const [x1, y1, x2, y2] = getElementAbsoluteCoords(element, elementsMap);
    const [x, y, width, height] = getLinkHandleFromCoords(
      [
        x1 + renderState.offset.x,
        y1 + renderState.offset.y,
        x2 + renderState.offset.x,
        y2 + renderState.offset.y,
      ],
      element.angle,
      appState,
    );
    const centerX = x + width / 2;
    const centerY = y + height / 2;
    context.save();
    context.translate(appState.scrollX + centerX, appState.scrollY + centerY);
    context.rotate(element.angle);

    const canvasKey: LinkIconCanvasCacheType =
      !!element.link && isElementLink(element.link) // zsviczian -- text-only link affordances
        ? "elementLink"
        : "regularLink";

    const linkImg =
      canvasKey === "elementLink"
        ? getElementLinkImg(renderEnvironment)
        : getExternalLinkImg(renderEnvironment);

    if (linkImg.status !== "decoded") {
      context.restore();
      return;
    }

    const canvasWidth = Math.max(
      1,
      Math.floor(width * scale * appState.zoom.value),
    );
    const canvasHeight = Math.max(
      1,
      Math.floor(height * scale * appState.zoom.value),
    );
    const backgroundColor = appState.viewBackgroundColor || COLOR_WHITE;
    const cacheKey = getLinkIconCacheKey(
      canvasKey,
      canvasWidth,
      canvasHeight,
      backgroundColor,
      appState.linkOpacity, // zsviczian -- preserve the baked icon alpha
    );

    let cache = linkIconCanvasCache.get(renderEnvironment);
    if (!cache) {
      cache = new Map();
      linkIconCanvasCache.set(renderEnvironment, cache);
    }

    let linkCanvas = cache.get(cacheKey);

    if (linkCanvas) {
      cache.delete(cacheKey);
      cache.set(cacheKey, linkCanvas);
    } else {
      linkCanvas = renderEnvironment.createCanvas();
      linkCanvas.width = canvasWidth;
      linkCanvas.height = canvasHeight;
      cache.set(cacheKey, linkCanvas);
      if (cache.size > LINK_ICON_CACHE_MAX_ENTRIES) {
        const lruKey = cache.keys().next().value;
        if (lruKey !== undefined) {
          cache.delete(lruKey);
        }
      }

      const linkCanvasCacheContext = linkCanvas.getContext("2d")!;
      linkCanvasCacheContext.scale(
        scale * appState.zoom.value,
        scale * appState.zoom.value,
      );
      // Seed a sane default so a corrupted color (silently rejected by the
      // canvas) falls back to white instead of a stale fillStyle.
      /*linkCanvasCacheContext.fillStyle = COLOR_WHITE;
      linkCanvasCacheContext.fillStyle = backgroundColor;

      linkCanvasCacheContext.fillRect(0, 0, width, height);*/ //zsviczian

      linkCanvasCacheContext.globalAlpha = appState.linkOpacity; // zsviczian -- preserve host icon compositing
      linkCanvasCacheContext.drawImage(linkImg.img, 0, 0, width, height);

      linkCanvasCacheContext.restore();
    }
    context.globalAlpha = renderState.opacity;
    context.drawImage(linkCanvas, x - centerX, y - centerY, width, height);
    context.restore();
  }
};

type StaticSceneLayer = {
  elements: readonly NonDeletedExcalidrawElement[];
  draw: (element: NonDeletedExcalidrawElement) => void;
};

// Keep one canvas, clip and set of binding maps for the entire draw. The
// preview can pause between elements without changing their paint order.
const prepareStaticScene = (
  {
    canvas,
    rc,
    elementsMap: givenElementsMap,
    allElementsMap: givenAllElementsMap,
    visibleElements: givenVisibleElements,
    renderer,
    scale,
    appState: unsnappedAppState,
    renderConfig: givenRenderConfig,
  }: StaticSceneRenderConfig,
  /** paint over what the canvas shows instead of starting from a blank one */
  onTop = false,
): StaticSceneLayer[] => {
  if (canvas === null) {
    return [];
  }

  // What glides is drawn as it is shown in this frame. Asked for here and not
  // by the caller: a throttled draw runs a frame after it was asked for. And
  // for the elements drawn here, which can be from before the newest step.
  const glides = givenRenderConfig.remoteTransforms?.show(
    frameTime(canvas.ownerDocument),
    givenElementsMap,
  );
  const renderConfig = glides?.offsets.size
    ? {
        ...givenRenderConfig,
        elementRenderOverrides: addElementRenderOffsets(
          givenRenderConfig.elementRenderOverrides,
          glides.offsets,
        ),
      }
    : givenRenderConfig;
  // an element on its way to another size or shape is drawn as another one,
  // and is that one to everything drawn with it: its label, what it clips
  const reshaped = glides?.elements.size ? glides.elements : null;
  const elementsMap = reshaped
    ? withShownElements(givenElementsMap, reshaped)
    : givenElementsMap;
  const allElementsMap = reshaped
    ? withShownElements(givenAllElementsMap, reshaped)
    : givenAllElementsMap;
  // The destination may be off screen while the element is still in view.
  // Recheck only the gliding elements, in their current shape and position,
  // keeping scene order and the host's own render offsets.
  let visibleElements = givenVisibleElements;
  if (renderer && glides && (glides.offsets.size || reshaped)) {
    const offsets = new Map<string, { x: number; y: number }>();
    for (const changed of [glides.offsets, glides.elements]) {
      for (const id of changed.keys()) {
        offsets.set(
          id,
          renderConfig.elementRenderOverrides?.get(id)?.offset ?? {
            x: 0,
            y: 0,
          },
        );
      }
    }
    visibleElements = renderer.getVisibleElementsWithRenderOffsets(
      givenVisibleElements,
      givenElementsMap,
      unsnappedAppState,
      offsets,
      elementsMap,
    );
  }
  if (reshaped) {
    visibleElements = visibleElements.map(
      (element) =>
        (reshaped.get(element.id) as typeof element | undefined) ?? element,
    );
  }

  const { renderGrid = true, isExporting } = renderConfig;
  const isHighlighterPenDrawing = renderConfig.isHighlighterPenDrawing ?? false; // zsviczian -- preserve the transparent highlighter layer
  // export draws vectors, not cached bitmaps — nothing to keep on the grid
  const appState = isExporting
    ? unsnappedAppState
    : snapScrollToDevicePixels(unsnappedAppState, scale);

  const [normalizedWidth, normalizedHeight] = getNormalizedCanvasDimensions(
    canvas,
    scale,
  );

  let context: CanvasRenderingContext2D;
  if (onTop) {
    context = canvas.getContext("2d")!;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.scale(scale, scale);
  } else {
    context = bootstrapCanvas({
      canvas,
      scale,
      normalizedWidth,
      normalizedHeight,
      theme: appState.theme,
      isExporting,
      viewBackgroundColor: isHighlighterPenDrawing
        ? "transparent"
        : appState.viewBackgroundColor, //zsviczian
    });
  }

  // Apply zoom
  context.scale(appState.zoom.value, appState.zoom.value);

  // Grid
  if (renderGrid && !onTop) {
    strokeGrid(
      context,
      appState.gridSize,
      appState.gridStep,
      appState.scrollX,
      appState.scrollY,
      appState.zoom,
      renderConfig.theme,
      normalizedWidth / appState.zoom.value,
      normalizedHeight / appState.zoom.value,
      appState.gridColor, //zsviczian
      appState.gridDirection, //zsviczian
      scale,
    );
  }

  if (renderConfig.clipToFrame) {
    const frame = renderConfig.clipToFrame;
    context.beginPath();
    context.rect(
      frame.x + appState.scrollX,
      frame.y + appState.scrollY,
      frame.width,
      frame.height,
    );
    context.clip();
  }

  const groupsToBeAddedToFrame = new Set<string>();

  visibleElements.forEach((element) => {
    if (
      element.groupIds.length > 0 &&
      appState.frameToHighlight &&
      appState.selectedElementIds[element.id] &&
      (elementOverlapsWithFrame(
        element,
        appState.frameToHighlight,
        elementsMap,
      ) ||
        element.groupIds.find((groupId) => groupsToBeAddedToFrame.has(groupId)))
    ) {
      element.groupIds.forEach((groupId) =>
        groupsToBeAddedToFrame.add(groupId),
      );
    }
  });

  const inFrameGroupsMap = new Map<string, boolean>();

  const getRenderState = (element: ExcalidrawElement) =>
    resolveElementRenderState(
      element,
      elementsMap,
      renderConfig,
      allElementsMap,
    );

  const clipElementToFrame = (
    element: NonDeletedExcalidrawElement,
    renderState: ElementRenderState,
  ) => {
    if (
      !(element.frameId || appState.frameToHighlight?.id) ||
      !appState.frameRendering.enabled ||
      !appState.frameRendering.clip ||
      !isFrameClippable(element, elementsMap)
    ) {
      return;
    }
    const targetFrame = getTargetFrame(element, elementsMap, appState);
    if (!targetFrame) {
      return;
    }
    const frameState = getRenderState(targetFrame);
    const frame = getRenderElementWithPositionOverride(
      targetFrame,
      frameState.offset,
    );
    const isTranslated = (state: ElementRenderState) =>
      state.offset.x !== 0 || state.offset.y !== 0;
    if (
      (element.frameId === frame.id &&
        (isTranslated(renderState) || isTranslated(frameState))) ||
      shouldApplyFrameClip(
        getRenderElementWithPositionOverride(element, renderState.offset),
        frame,
        appState,
        elementsMap,
        inFrameGroupsMap,
      )
    ) {
      frameClip(frame, context, renderConfig, appState);
    }
  };

  const content: StaticSceneLayer = {
    elements: visibleElements.filter((el) => !isIframeLikeElement(el)),
    draw: (element) => {
      try {
        if (
          isTextElement(element) &&
          element.containerId &&
          elementsMap.has(element.containerId)
        ) {
          // will be rendered with the container
          return;
        }

        const boundTextElement = getBoundTextElement(element, elementsMap);

        const renderState = getRenderState(element);
        withSavedContext(context, () => {
          clipElementToFrame(element, renderState);
          renderElement(
            element,
            elementsMap,
            allElementsMap,
            rc,
            context,
            renderConfig,
            appState,
            renderState,
          );

          if (boundTextElement) {
            renderElement(
              boundTextElement,
              elementsMap,
              allElementsMap,
              rc,
              context,
              renderConfig,
              appState,
            );
          }
        });

        if (!isExporting && renderConfig.renderLinks !== false) {
          renderLinkIcon(
            element,
            context,
            appState,
            elementsMap,
            renderState,
            scale,
            getRenderEnvironment(renderConfig.renderEnvironment),
          );
        }
      } catch (error: any) {
        logElementRenderError(error, element);
      }
    },
  };

  // render embeddables on top
  const embeds: StaticSceneLayer = {
    elements: visibleElements.filter(isIframeLikeElement),
    draw: (element) => {
      try {
        const renderState = getRenderState(element);
        withSavedContext(context, () => {
          clipElementToFrame(element, renderState);
          renderElement(
            element,
            elementsMap,
            allElementsMap,
            rc,
            context,
            renderConfig,
            appState,
            renderState,
          );

          if (
            isIframeLikeElement(element) &&
            (isExporting ||
              (isEmbeddableElement(element) &&
                renderConfig.embedsValidationStatus.get(element.id) !==
                  true)) &&
            element.width &&
            element.height
          ) {
            const label = {
              ...createPlaceholderEmbeddableLabel(
                element,
                renderConfig.renderEnvironment,
              ),
              // Synthetic visual: resolve overrides and frame opacity through
              // its owner, without creating another animation target.
              id: element.id,
              frameId: element.frameId,
            };
            renderElement(
              label,
              elementsMap,
              allElementsMap,
              rc,
              context,
              renderConfig,
              appState,
            );
          }
          if (!isExporting && renderConfig.renderLinks !== false) {
            renderLinkIcon(
              element,
              context,
              appState,
              elementsMap,
              renderState,
              scale,
              getRenderEnvironment(renderConfig.renderEnvironment),
            );
          }
        });
      } catch (error: any) {
        logElementRenderError(error, element);
      }
    },
  };

  const pending: StaticSceneLayer = {
    elements: renderConfig.pendingFlowchartNodes ?? [],
    draw: (element) => {
      try {
        renderElement(
          element,
          elementsMap,
          allElementsMap,
          rc,
          context,
          renderConfig,
          appState,
        );
      } catch (error) {
        logElementRenderError(error, element);
      }
    },
  };
  return [content, embeds, pending];
};

/** the app state the static canvas is drawn from */
export const getStaticCanvasAppStateProps = (
  appState: AppState,
): StaticCanvasAppState => {
  const relevantAppStateProps = {
    zoom: appState.zoom,
    scrollX: appState.scrollX,
    scrollY: appState.scrollY,
    width: appState.width,
    height: appState.height,
    viewModeEnabled: appState.viewModeEnabled,
    openDialog: appState.openDialog,
    hoveredElementIds: appState.hoveredElementIds,
    offsetLeft: appState.offsetLeft,
    offsetTop: appState.offsetTop,
    theme: appState.theme,
    shouldCacheIgnoreZoom: appState.shouldCacheIgnoreZoom,
    viewBackgroundColor: appState.viewBackgroundColor,
    exportScale: appState.exportScale,
    selectedElementsAreBeingDragged: appState.selectedElementsAreBeingDragged,
    gridSize: appState.gridSize,
    gridStep: appState.gridStep,
    frameRendering: appState.frameRendering,
    selectedElementIds: appState.selectedElementIds,
    frameToHighlight: appState.frameToHighlight,
    editingGroupId: appState.editingGroupId,
    currentHoveredFontFamily: appState.currentHoveredFontFamily,
    croppingElementId: appState.croppingElementId,
    linkOpacity: appState.linkOpacity, //zsviczian
    gridColor: appState.gridColor, //zsviczian
    gridDirection: appState.gridDirection, //zsviczian
    frameColor: appState.frameColor, //zsviczian
    suggestedBinding: appState.suggestedBinding,
  };

  return relevantAppStateProps;
};

/** What a canvas shows, as of its last complete paint. */
type StaticScenePaint = {
  canvasNonce: string;
  /** every element the paint could draw from, and the version it had */
  elements: readonly NonDeletedExcalidrawElement[];
  versionNonces: readonly number[];
  visibleElements: readonly NonDeletedExcalidrawElement[];
  appState: StaticCanvasAppState;
  renderConfig: StaticCanvasRenderConfig;
  scale: number;
  width: number;
  height: number;
  timesHidden: number;
  /** when, by performance.now() */
  paintedAt: number;
  /** how long painting the scene in full takes, in ms */
  fullPaintDuration: number;
};

const staticScenePaints = new WeakMap<HTMLCanvasElement, StaticScenePaint>();

/**
 * How many times each document went out of view. The system may discard a
 * canvas' picture while the app is in the background, so what was painted
 * before then is not relied upon.
 */
const timesHidden = new WeakMap<Document, { count: number }>();

const getTimesHidden = (ownerDocument: Document) => {
  let hidden = timesHidden.get(ownerDocument);
  if (!hidden) {
    const counter = { count: 0 };
    hidden = counter;
    timesHidden.set(ownerDocument, counter);
    ownerDocument.addEventListener("visibilitychange", () => {
      counter.count++;
    });
  }
  return hidden.count;
};

const recordStaticScenePaint = (
  config: StaticSceneRenderConfig,
  fullPaintDuration: number,
) => {
  const { remoteTransforms, elementRenderOverrides } = config.renderConfig;
  const glides =
    config.canvas &&
    remoteTransforms?.show(
      frameTime(config.canvas.ownerDocument),
      config.elementsMap,
    );
  if (
    !config.canvas ||
    !config.renderer ||
    config.canvasNonce === undefined ||
    config.renderConfig.isExporting ||
    // elements drawn away from where they are: the canvas shows a moment
    // of an animation, not the scene
    elementRenderOverrides?.size ||
    glides?.offsets.size ||
    glides?.elements.size
  ) {
    return;
  }
  const elements = Array.from(config.elementsMap.values());
  staticScenePaints.set(config.canvas, {
    canvasNonce: config.canvasNonce,
    elements,
    versionNonces: elements.map((element) => element.versionNonce),
    visibleElements: config.visibleElements,
    appState: getStaticCanvasAppStateProps(config.appState as AppState),
    renderConfig: config.renderConfig,
    scale: config.scale,
    width: config.canvas.width,
    height: config.canvas.height,
    timesHidden: getTimesHidden(config.canvas.ownerDocument),
    paintedAt: performance.now(),
    fullPaintDuration,
  });
};

/**
 * Handwriting is a run of short strokes, and each one changes the scene
 * twice: when it starts (it is drawn on the new-element canvas until it is
 * done) and when it is finished. Neither changes anything the canvas already
 * shows, so the finished stroke is painted over it rather than every visible
 * element being painted again. Returns whether the paint was done this way.
 *
 * Anything else that may have changed since the last paint, or that paints
 * over the elements, falls back to the full paint.
 */
const paintFinishedStrokesOnTop = (config: StaticSceneRenderConfig) => {
  const { canvas, renderer, canvasNonce, renderConfig } = config;
  const last = canvas && staticScenePaints.get(canvas);
  if (
    !last ||
    !renderer ||
    canvasNonce === undefined ||
    !renderer.isStrokeOnlyChange(last.canvasNonce, canvasNonce) ||
    last.scale !== config.scale ||
    last.width !== canvas.width ||
    last.height !== canvas.height ||
    last.timesHidden !== getTimesHidden(canvas.ownerDocument) ||
    canvas.getContext("2d")?.isContextLost?.() ||
    renderConfig.isExporting ||
    renderConfig.isHighlighterPenDrawing ||
    renderConfig.clipToFrame ||
    renderConfig.elementRenderOverrides?.size ||
    renderConfig.pendingFlowchartNodes?.length ||
    config.appState.frameToHighlight ||
    !isShallowEqual(last.renderConfig, renderConfig) ||
    !isShallowEqual(
      last.appState,
      getStaticCanvasAppStateProps(config.appState as AppState),
    )
  ) {
    return false;
  }

  // elements gliding to where a collaborator moved them are drawn elsewhere
  // on every frame
  const glides = renderConfig.remoteTransforms?.show(
    frameTime(canvas.ownerDocument),
    config.elementsMap,
  );
  if (glides?.offsets.size || glides?.elements.size) {
    return false;
  }

  // every element known at the last paint is still there, in place and
  // unchanged, and only top-level strokes were added above them
  const elements = Array.from(config.elementsMap.values());
  if (elements.length < last.elements.length) {
    return false;
  }
  for (let index = 0; index < last.elements.length; index++) {
    if (
      elements[index] !== last.elements[index] ||
      elements[index].versionNonce !== last.versionNonces[index]
    ) {
      return false;
    }
  }
  const addedStrokes = new Set<NonDeletedExcalidrawElement>();
  for (let index = last.elements.length; index < elements.length; index++) {
    const element = elements[index];
    if (element.type !== "freedraw" || element.frameId) {
      return false;
    }
    addedStrokes.add(element);
  }

  // the visible elements are the ones last painted, then the added strokes
  const { visibleElements } = config;
  const strokesToPaint = visibleElements.slice(last.visibleElements.length);
  if (
    visibleElements.length < last.visibleElements.length ||
    last.visibleElements.some(
      (element, index) => visibleElements[index] !== element,
    ) ||
    strokesToPaint.some((element) => !addedStrokes.has(element))
  ) {
    return false;
  }
  // embeddables are painted above every other element
  if (strokesToPaint.length && visibleElements.some(isIframeLikeElement)) {
    return false;
  }

  if (strokesToPaint.length) {
    const [content] = prepareStaticScene(config, true);
    strokesToPaint.forEach(content.draw);
  }
  recordStaticScenePaint(config, last.fullPaintDuration);
  return true;
};

/**
 * A scene with this many visible elements takes long enough to paint that
 * panning and zooming it stutters.
 */
const MOVE_AS_PICTURE_MIN_ELEMENTS = 300;
/**
 * While the view moves, how often such a scene is painted in full at most,
 * in ms.
 */
const MOVE_AS_PICTURE_PAINT_INTERVAL = 80;
/**
 * A scene that takes long to paint is painted in full less often than that:
 * no more than this part of the time the view moves goes into full paints.
 */
const MOVE_AS_PICTURE_PAINT_SHARE = 1 / 4;
/** How long after the view last moved the scene is painted in full, in ms. */
const MOVE_AS_PICTURE_SETTLE_DELAY = 100;

/** The view state that panning and zooming change. */
const VIEW_MOVE_PROPS: ReadonlySet<string> = new Set([
  "scrollX",
  "scrollY",
  "zoom",
]);

/** A copy of a canvas' last complete paint, moved around while the view is. */
type ScenePicture = {
  copy: HTMLCanvasElement;
  /** the paint the copy was taken of, null once the canvas shows another */
  paint: StaticScenePaint | null;
  /** the scene to paint in full once the view rests */
  latest: StaticSceneRenderConfig | null;
  settleTimer: number | null;
};

const scenePictures = new WeakMap<HTMLCanvasElement, ScenePicture>();

const cancelPictureSettling = (canvas: HTMLCanvasElement) => {
  const picture = scenePictures.get(canvas);
  if (picture && picture.settleTimer !== null) {
    canvas.ownerDocument.defaultView?.clearTimeout(picture.settleTimer);
    picture.settleTimer = null;
  }
};

/**
 * Panning and zooming a crowded scene paints every visible element on every
 * frame. While the view keeps moving, the last complete paint is moved and
 * scaled as a picture instead, and the scene is painted in full a few times
 * a second and once the view rests, which is what fills in what the picture
 * did not hold and sharpens what it scaled. Returns whether the frame was
 * done this way.
 */
const moveSceneAsPicture = (config: StaticSceneRenderConfig) => {
  const { canvas, renderer, canvasNonce, renderConfig, scale } = config;
  const ownerWindow = canvas?.ownerDocument.defaultView;
  if (!canvas || !ownerWindow || !renderer || canvasNonce === undefined) {
    return false;
  }
  // what the canvas shows: a complete paint, or a picture of one
  const complete = staticScenePaints.get(canvas);
  let picture = scenePictures.get(canvas);
  const paint = complete ?? picture?.paint;
  if (
    !paint ||
    ownerWindow.EXCALIDRAW_MOVE_AS_PICTURE === false ||
    paint.visibleElements.length < MOVE_AS_PICTURE_MIN_ELEMENTS ||
    performance.now() - paint.paintedAt >=
      Math.max(
        MOVE_AS_PICTURE_PAINT_INTERVAL,
        paint.fullPaintDuration / MOVE_AS_PICTURE_PAINT_SHARE,
      ) ||
    paint.canvasNonce !== canvasNonce ||
    paint.scale !== scale ||
    paint.width !== canvas.width ||
    paint.height !== canvas.height ||
    paint.timesHidden !== getTimesHidden(canvas.ownerDocument) ||
    canvas.getContext("2d")?.isContextLost?.() ||
    renderConfig.isExporting ||
    renderConfig.elementRenderOverrides?.size ||
    !isShallowEqual(paint.renderConfig, renderConfig)
  ) {
    return false;
  }
  const appState = getStaticCanvasAppStateProps(config.appState as AppState);
  let hasViewMoved = false;
  for (const key of Object.keys(appState) as (keyof typeof appState)[]) {
    if (appState[key] !== paint.appState[key]) {
      if (!VIEW_MOVE_PROPS.has(key)) {
        return false;
      }
      hasViewMoved = true;
    }
  }
  if (!hasViewMoved) {
    return false;
  }
  const glides = renderConfig.remoteTransforms?.show(
    frameTime(canvas.ownerDocument),
    config.elementsMap,
  );
  if (glides?.offsets.size || glides?.elements.size) {
    return false;
  }

  if (!picture) {
    picture = {
      copy: canvas.ownerDocument.createElement("canvas"),
      paint: null,
      latest: null,
      settleTimer: null,
    };
    scenePictures.set(canvas, picture);
  }
  if (complete) {
    // the canvas still shows the paint itself: take the picture of it
    picture.copy.width = canvas.width;
    picture.copy.height = canvas.height;
    const copyContext = picture.copy.getContext("2d");
    if (!copyContext) {
      return false;
    }
    copyContext.drawImage(canvas, 0, 0);
    picture.paint = complete;
    staticScenePaints.delete(canvas);
  }

  // where a point of the picture lands, in device pixels:
  // (point + scroll) * zoom * scale, before and after the move
  const from = snapScrollToDevicePixels(paint.appState, scale);
  const to = snapScrollToDevicePixels(appState, scale);
  const ratio = to.zoom.value / from.zoom.value;
  const [normalizedWidth, normalizedHeight] = getNormalizedCanvasDimensions(
    canvas,
    scale,
  );
  const context = bootstrapCanvas({
    canvas,
    scale,
    normalizedWidth,
    normalizedHeight,
    theme: appState.theme,
    isExporting: false,
    viewBackgroundColor: renderConfig.isHighlighterPenDrawing
      ? "transparent"
      : appState.viewBackgroundColor, //zsviczian
  });
  context.save();
  context.setTransform(
    ratio,
    0,
    0,
    ratio,
    (to.scrollX - from.scrollX) * to.zoom.value * scale,
    (to.scrollY - from.scrollY) * to.zoom.value * scale,
  );
  context.drawImage(picture.copy, 0, 0);
  context.restore();

  picture.latest = config;
  cancelPictureSettling(canvas);
  const moved = picture;
  moved.settleTimer = ownerWindow.setTimeout(() => {
    moved.settleTimer = null;
    const latest = moved.latest;
    moved.latest = null;
    if (latest && canvas.isConnected) {
      paintStaticSceneInFull(latest);
    }
  }, MOVE_AS_PICTURE_SETTLE_DELAY);
  return true;
};

const paintStaticSceneInFull = (config: StaticSceneRenderConfig) => {
  if (config.canvas) {
    cancelPictureSettling(config.canvas);
    const picture = scenePictures.get(config.canvas);
    if (picture) {
      picture.paint = null;
      picture.latest = null;
    }
  }
  // not complete until every layer is drawn
  staticScenePaints.delete(config.canvas);
  const startedAt = performance.now();
  for (const { elements, draw } of prepareStaticScene(config)) {
    elements.forEach(draw);
  }
  recordStaticScenePaint(config, performance.now() - startedAt);
};

const _renderStaticScene = (config: StaticSceneRenderConfig) => {
  if (paintFinishedStrokesOnTop(config)) {
    return;
  }
  if (moveSceneAsPicture(config)) {
    return;
  }
  paintStaticSceneInFull(config);
};

export const renderStaticSceneInBatches = async (
  config: StaticSceneRenderConfig,
  ownerWindow: Window,
  signal: AbortSignal,
) => {
  const { performance } = ownerWindow;
  // Leave time in each frame for input, layout and paint.
  const budget = 10;
  let start = performance.now();
  // a paint in batches may stop half way
  staticScenePaints.delete(config.canvas);
  if (config.canvas) {
    cancelPictureSettling(config.canvas);
    scenePictures.delete(config.canvas);
  }
  for (const { elements, draw } of prepareStaticScene(config)) {
    for (const element of elements) {
      if (performance.now() - start >= budget) {
        await new Promise((resolve) => ownerWindow.setTimeout(resolve, 0));
        if (signal.aborted) {
          return;
        }
        start = performance.now();
      }
      draw(element);
    }
  }
};

type StaticSceneThrottle = ReturnType<typeof throttleRAF>;

const staticSceneThrottles = new WeakMap<
  HTMLCanvasElement,
  { throttle: StaticSceneThrottle; ownerWindow: Window }
>();

const getStaticSceneThrottle = (canvas: HTMLCanvasElement) => {
  const ownerWindow = canvas.ownerDocument.defaultView ?? window;
  let entry = staticSceneThrottles.get(canvas);
  // the owner window is captured when the throttle is built, so a canvas
  // adopted into another document (moved rather than remounted) would keep
  // scheduling on the old window's rAF -- which never fires once that window
  // is closed. rebuild whenever the owner window no longer matches.
  if (entry && entry.ownerWindow !== ownerWindow) {
    entry.throttle.cancel();
    entry = undefined;
  }
  if (!entry) {
    entry = {
      throttle: throttleRAF((config: StaticSceneRenderConfig) => {
        _renderStaticScene(config);
      }, ownerWindow),
      ownerWindow,
    };
    staticSceneThrottles.set(canvas, entry);
  }
  return entry.throttle;
};

/**
 * Throttled to animation framerate, one throttle per canvas. A shared
 * throttle drops all but the last caller's pending frame when multiple
 * editors render in the same frame, and a module-realm scheduler would run
 * popout renders on the main window's rAF, which freezes while that window
 * is hidden.
 */
export const renderStaticSceneThrottled = (config: StaticSceneRenderConfig) => {
  getStaticSceneThrottle(config.canvas)(config);
};

/** Drops the canvas' pending frame; the throttle itself is dropped with the
 * canvas. */
export const cancelStaticSceneThrottle = (canvas: HTMLCanvasElement) => {
  staticSceneThrottles.get(canvas)?.throttle.cancel();
};

/**
 * Static scene is the non-ui canvas where we render elements.
 */
export const renderStaticScene = (
  renderConfig: StaticSceneRenderConfig,
  throttle?: boolean,
) => {
  if (throttle) {
    renderStaticSceneThrottled(renderConfig);
    return;
  }

  // An immediate draw supersedes any queued frame for the same canvas.
  cancelStaticSceneThrottle(renderConfig.canvas);
  _renderStaticScene(renderConfig);
};
