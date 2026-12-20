import React from "react";
import { createEvent, fireEvent } from "@testing-library/react";
import { vi } from "vitest";

import { Excalidraw } from "../index";
import {
  configureObsidianExcalidrawHost,
  OBSIDIAN_EXCALIDRAW_HOST_PROTOCOL_VERSION,
} from "../obsidianExcalidrawHost";

import { API } from "./helpers/api";
import { UI } from "./helpers/ui";
import { act, GlobalTestState, render } from "./test-utils";

import type { ExcalidrawFreeDrawElement } from "@excalidraw/element/types";

const { h } = window;

const canvas = () => GlobalTestState.interactiveCanvas;

const pen = (clientX: number, clientY: number) => ({
  pointerId: 10,
  pointerType: "pen",
  button: 0,
  buttons: 1,
  pressure: 0.7,
  clientX,
  clientY,
});

const touch = (pointerId: number, clientX: number, clientY: number) => ({
  pointerId,
  pointerType: "touch",
  button: 0,
  buttons: 1,
  clientX,
  clientY,
});

/** moves during a press are throttled to the animation frame */
const flushFrame = () =>
  act(() => {
    vi.advanceTimersToNextTimer();
  });

const freedrawElements = () =>
  h.elements.filter(
    (element) => element.type === "freedraw" && !element.isDeleted,
  ) as ExcalidrawFreeDrawElement[];

const getViewport = () => ({
  scrollX: h.state.scrollX,
  scrollY: h.state.scrollY,
  zoom: h.state.zoom.value,
});

/** scene-space extent of a stroke along x */
const maxAbsX = (element: ExcalidrawFreeDrawElement) =>
  Math.max(...element.points.map((point) => Math.abs(point[0])));

describe("pen mode palm rejection", () => {
  let dispose: (() => void) | undefined;
  let singleFingerPanning = true;

  beforeEach(async () => {
    vi.useFakeTimers({
      toFake: [
        "requestAnimationFrame",
        "cancelAnimationFrame",
        "setTimeout",
        "clearTimeout",
        "Date",
      ],
    });
    singleFingerPanning = true;
    dispose = configureObsidianExcalidrawHost({
      protocolVersion: OBSIDIAN_EXCALIDRAW_HOST_PROTOCOL_VERSION,
      getZoomMin: () => 0.1,
      getZoomMax: () => 30,
      isDoubleTapEraserEnabled: () => true,
      getZoomToFitMaxLevel: () => 1,
      isPenModeCrosshairVisible: () => false,
      isSingleFingerPanningEnabled: () => singleFingerPanning,
      isDoubleClickTextEditingDisabled: () => false,
      getZoomStep: () => 0.05,
      isContextMenuDisabled: () => false,
      shouldSyncElementLinkWithText: () => false,
      loadFontFromFile: async () => undefined,
      getMermaid: async () => ({
        loaded: false,
        api: new Promise<never>(() => {}),
      }),
      runAction: () => {},
      prepareMermaidSVGInsert: async (_editorId, diagram) => diagram,
      getLabel: (key) => key,
      attachInlineLinkSuggester: () => ({
        isBlockingKeys: () => false,
        close: () => {},
      }),
    });
    await render(<Excalidraw />);
    API.setAppState({ penMode: true, penDetected: true });
    UI.clickTool("freedraw");
    // the fork applies a tool change on a timeout
    act(() => {
      vi.runOnlyPendingTimers();
    });
    expect(h.state.activeTool.type).toBe("freedraw");
  });

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    vi.useRealTimers();
  });

  it("a palm landing mid-stroke neither cuts nor bends the pen stroke", () => {
    const start = getViewport();
    fireEvent.pointerDown(canvas(), pen(100, 100));
    for (let x = 110; x <= 160; x += 10) {
      fireEvent.pointerMove(canvas(), pen(x, 100));
      flushFrame();
    }

    // the palm lands far from the pen, slides and lifts while the pen is
    // still down
    fireEvent.pointerDown(canvas(), touch(21, 600, 500));
    fireEvent.pointerMove(canvas(), touch(21, 610, 520));
    flushFrame();
    fireEvent.pointerMove(canvas(), pen(170, 100));
    flushFrame();
    fireEvent.pointerUp(canvas(), touch(21, 610, 520));
    fireEvent.pointerUp(window, touch(21, 610, 520));

    // the stroke is still being drawn
    expect(h.state.newElement?.type).toBe("freedraw");

    fireEvent.pointerMove(canvas(), pen(180, 100));
    flushFrame();
    fireEvent.pointerUp(canvas(), pen(190, 100));
    fireEvent.pointerUp(window, pen(190, 100));

    const strokes = freedrawElements();
    expect(strokes).toHaveLength(1);
    // 100 -> 190: nothing reaches out to the palm at x=600
    expect(maxAbsX(strokes[0])).toBeLessThanOrEqual(90);
    expect(getViewport()).toEqual(start);
  });

  it("a canceled palm touch does not end the pen stroke", () => {
    fireEvent.pointerDown(canvas(), pen(100, 100));
    fireEvent.pointerMove(canvas(), pen(120, 100));
    flushFrame();

    fireEvent.pointerDown(canvas(), touch(22, 600, 500));
    fireEvent.pointerCancel(canvas(), touch(22, 600, 500));
    expect(h.state.newElement?.type).toBe("freedraw");

    fireEvent.pointerMove(canvas(), pen(140, 100));
    flushFrame();
    fireEvent.pointerUp(canvas(), pen(150, 100));
    fireEvent.pointerUp(window, pen(150, 100));

    const strokes = freedrawElements();
    expect(strokes).toHaveLength(1);
    expect(maxAbsX(strokes[0])).toBeLessThanOrEqual(50);
  });

  it("draws no predicted points while the palm is down or has just lifted", () => {
    const shown = vi.spyOn(h.app as any, "withPredictedPoints");
    const pointsShown = () =>
      (
        shown.mock.results[shown.mock.results.length - 1]
          .value as ExcalidrawFreeDrawElement
      ).points.length;
    const penMove = (x: number) => {
      const move = createEvent.pointerMove(canvas(), pen(x, 100));
      Object.assign(move, {
        getPredictedEvents: () => [pen(x + 4, 100)],
      });
      fireEvent(canvas(), move);
      // one frame, and no further into the future than that
      act(() => {
        vi.advanceTimersByTime(17);
      });
    };
    const strokePoints = () =>
      (h.state.newElement as ExcalidrawFreeDrawElement).points.length;

    fireEvent.pointerDown(canvas(), pen(100, 100));
    penMove(110);
    penMove(120);
    // the pen alone: the predicted point is drawn
    expect(pointsShown()).toBe(strokePoints() + 1);

    // the palm lands and slides
    fireEvent.pointerDown(canvas(), touch(41, 600, 500));
    penMove(130);
    expect(pointsShown()).toBe(strokePoints());
    fireEvent.pointerMove(canvas(), touch(41, 610, 505));
    penMove(140);
    expect(pointsShown()).toBe(strokePoints());

    // and lifts: the pen's samples take a moment to settle
    const liftedAt = performance.now();
    const clock = vi.spyOn(performance, "now").mockReturnValue(liftedAt);
    fireEvent.pointerUp(canvas(), touch(41, 610, 505));
    fireEvent.pointerUp(window, touch(41, 610, 505));
    clock.mockReturnValue(liftedAt + 100);
    penMove(150);
    expect(pointsShown()).toBe(strokePoints());

    clock.mockReturnValue(liftedAt + 200);
    penMove(160);
    expect(pointsShown()).toBe(strokePoints() + 1);

    fireEvent.pointerUp(canvas(), pen(170, 100));
    fireEvent.pointerUp(window, pen(170, 100));
    expect(freedrawElements()).toHaveLength(1);
    shown.mockRestore();
    clock.mockRestore();
  });

  it.each([true, false])(
    "the pen draws while the palm is already resting (singleFingerPanning=%s)",
    (panning) => {
      singleFingerPanning = panning;
      // two palm contacts rest on the screen before the pen comes down
      fireEvent.pointerDown(canvas(), touch(31, 600, 500));
      fireEvent.pointerDown(canvas(), touch(32, 640, 520));
      const start = getViewport();

      fireEvent.pointerDown(canvas(), pen(100, 100));
      for (let x = 110; x <= 150; x += 10) {
        fireEvent.pointerMove(canvas(), pen(x, 100));
        // the resting palm shifts as the hand writes
        fireEvent.pointerMove(canvas(), touch(31, 600 + x / 10, 500));
        flushFrame();
      }
      fireEvent.pointerUp(canvas(), pen(160, 100));
      fireEvent.pointerUp(window, pen(160, 100));

      const strokes = freedrawElements();
      expect(strokes).toHaveLength(1);
      expect(strokes[0].points.length).toBeGreaterThan(3);
      expect(maxAbsX(strokes[0])).toBeLessThanOrEqual(60);
      // the pen never pinches or pans against the palm
      expect(getViewport()).toEqual(start);

      fireEvent.pointerUp(canvas(), touch(31, 615, 500));
      fireEvent.pointerUp(window, touch(31, 615, 500));
      fireEvent.pointerUp(canvas(), touch(32, 640, 520));
      fireEvent.pointerUp(window, touch(32, 640, 520));
      expect(freedrawElements()).toHaveLength(1);
      expect(getViewport()).toEqual(start);
    },
  );

  it("a touch right after the pen lifts is the palm, a later one pans", () => {
    fireEvent.pointerDown(canvas(), pen(100, 100));
    fireEvent.pointerMove(canvas(), pen(120, 100));
    flushFrame();
    fireEvent.pointerUp(canvas(), pen(130, 100));
    fireEvent.pointerUp(window, pen(130, 100));
    const start = getViewport();

    // between two strokes the hand slides
    vi.setSystemTime(Date.now() + 100);
    fireEvent.pointerDown(canvas(), touch(41, 600, 500));
    fireEvent.pointerMove(canvas(), touch(41, 650, 540));
    flushFrame();
    fireEvent.pointerUp(canvas(), touch(41, 650, 540));
    fireEvent.pointerUp(window, touch(41, 650, 540));
    expect(getViewport()).toEqual(start);

    // a deliberate finger pan once the pen is gone
    vi.setSystemTime(Date.now() + 2000);
    fireEvent.pointerDown(canvas(), touch(42, 600, 500));
    fireEvent.pointerMove(canvas(), touch(42, 650, 540));
    flushFrame();
    fireEvent.pointerUp(canvas(), touch(42, 650, 540));
    fireEvent.pointerUp(window, touch(42, 650, 540));
    expect(getViewport().scrollX).toBe(start.scrollX + 50);
    expect(getViewport().scrollY).toBe(start.scrollY + 40);
  });

  it("a pen whose release was lost does not block the fingers", () => {
    fireEvent.pointerDown(canvas(), pen(100, 100));
    fireEvent.pointerMove(canvas(), pen(120, 100));
    flushFrame();
    // no pointerup arrives; the pen is next seen hovering
    fireEvent.pointerMove(canvas(), { ...pen(130, 100), buttons: 0 });
    vi.setSystemTime(Date.now() + 1000);

    // the first touch ends the stroke left dangling
    fireEvent.pointerDown(canvas(), touch(70, 600, 500));
    fireEvent.pointerUp(canvas(), touch(70, 600, 500));
    fireEvent.pointerUp(window, touch(70, 600, 500));
    expect(h.state.newElement).toBe(null);
    const start = getViewport();

    fireEvent.pointerDown(canvas(), touch(71, 600, 500));
    fireEvent.pointerMove(canvas(), touch(71, 630, 500));
    flushFrame();
    fireEvent.pointerUp(canvas(), touch(71, 630, 500));
    fireEvent.pointerUp(window, touch(71, 630, 500));
    expect(getViewport().scrollX).toBe(start.scrollX + 30);
  });

  it("two fingers pinch with single-finger panning on", () => {
    API.setAppState({ allowPinchZoom: true });
    vi.setSystemTime(Date.now() + 5000);
    const zoom = h.state.zoom.value;
    fireEvent.pointerDown(canvas(), touch(81, 300, 300));
    fireEvent.pointerDown(canvas(), touch(82, 400, 300));
    fireEvent.pointerMove(canvas(), touch(81, 250, 300));
    fireEvent.pointerMove(canvas(), touch(82, 450, 300));
    flushFrame();
    fireEvent.pointerUp(canvas(), touch(81, 250, 300));
    fireEvent.pointerUp(window, touch(81, 250, 300));
    fireEvent.pointerUp(canvas(), touch(82, 450, 300));
    fireEvent.pointerUp(window, touch(82, 450, 300));
    expect(h.state.zoom.value).toBeCloseTo(zoom * 2);
    expect(freedrawElements()).toHaveLength(0);
  });

  it("a hovering pen does not drag a finger pan around", () => {
    vi.setSystemTime(Date.now() + 5000);
    const start = getViewport();
    fireEvent.pointerDown(canvas(), touch(51, 600, 500));
    fireEvent.pointerMove(canvas(), touch(51, 620, 500));
    flushFrame();
    // the pen hovers in the other hand
    fireEvent.pointerMove(canvas(), { ...pen(100, 100), buttons: 0 });
    flushFrame();
    fireEvent.pointerUp(canvas(), touch(51, 620, 500));
    fireEvent.pointerUp(window, touch(51, 620, 500));
    expect(getViewport().scrollX).toBe(start.scrollX + 20);
    expect(getViewport().scrollY).toBe(start.scrollY);
  });
});

describe("pen mode pinch zoom", () => {
  beforeEach(async () => {
    vi.useFakeTimers({
      toFake: [
        "requestAnimationFrame",
        "cancelAnimationFrame",
        "setTimeout",
        "clearTimeout",
        "Date",
      ],
    });
    await render(<Excalidraw />);
    API.setAppState({ penMode: true, penDetected: true });
    UI.clickTool("freedraw");
    // the fork applies a tool change on a timeout
    act(() => {
      vi.runOnlyPendingTimers();
    });
    expect(h.state.activeTool.type).toBe("freedraw");
    vi.setSystemTime(Date.now() + 5000);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const pinch = () => {
    fireEvent.pointerDown(canvas(), touch(61, 300, 300));
    fireEvent.pointerDown(canvas(), touch(62, 400, 300));
    fireEvent.pointerMove(canvas(), touch(61, 250, 300));
    fireEvent.pointerMove(canvas(), touch(62, 450, 300));
    fireEvent.pointerUp(canvas(), touch(61, 250, 300));
    fireEvent.pointerUp(canvas(), touch(62, 450, 300));
  };

  it("two fingers zoom with the freedraw tool when pinch zoom is allowed", () => {
    API.setAppState({ allowPinchZoom: true });
    const zoom = h.state.zoom.value;
    pinch();
    expect(h.state.zoom.value).toBeCloseTo(zoom * 2);
    expect(freedrawElements()).toHaveLength(0);
  });

  it("keeps the zoom locked while pinch zoom is not allowed", () => {
    API.setAppState({ allowPinchZoom: false });
    const zoom = h.state.zoom.value;
    pinch();
    expect(h.state.zoom.value).toBe(zoom);
  });
});
