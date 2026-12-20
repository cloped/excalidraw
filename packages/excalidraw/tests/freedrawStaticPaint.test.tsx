import React from "react";
import { createEvent, fireEvent } from "@testing-library/react";
import { vi } from "vitest";

import { Excalidraw } from "../index";

import { API } from "./helpers/api";
import { UI } from "./helpers/ui";
import { act, GlobalTestState, render } from "./test-utils";

import type { LocalPoint } from "@excalidraw/math";
import type { ExcalidrawFreeDrawElement } from "@excalidraw/element/types";

const { h } = window;

const ELEMENT_COUNT = 40;

const canvas = () => GlobalTestState.interactiveCanvas;

const pointer = (clientX: number, clientY: number) => ({
  pointerId: 1,
  pointerType: "pen",
  button: 0,
  buttons: 1,
  pressure: 0.7,
  clientX,
  clientY,
});

const flushFrame = () =>
  act(() => {
    vi.advanceTimersToNextTimer();
  });

/** what the static canvas was asked to draw so far */
const staticPaints = () => {
  const context = h.app.canvas.getContext("2d") as unknown as {
    drawImage: { mock: { calls: unknown[] } };
    fillRect: { mock: { calls: unknown[] } };
  };
  return {
    elements: context.drawImage.mock.calls.length,
    backgrounds: context.fillRect.mock.calls.length,
  };
};

const drawStroke = (x: number, y: number) => {
  fireEvent.pointerDown(canvas(), pointer(x, y));
  const afterDown = staticPaints();
  for (let step = 1; step <= 5; step++) {
    fireEvent.pointerMove(canvas(), pointer(x + step * 5, y + step));
    flushFrame();
  }
  const afterMoves = staticPaints();
  fireEvent.pointerUp(canvas(), pointer(x + 30, y + 5));
  fireEvent.pointerUp(window, pointer(x + 30, y + 5));
  act(() => {
    vi.runOnlyPendingTimers();
  });
  return { afterDown, afterMoves, afterUp: staticPaints() };
};

const onChange = vi.fn();

/** the canvas a stroke in progress is drawn on */
const strokeCanvasPaints = () => {
  const strokeCanvas = Array.from(
    document.querySelectorAll<HTMLCanvasElement>("canvas.excalidraw__canvas"),
  ).find(
    (element) =>
      element !== h.app.canvas && element !== GlobalTestState.interactiveCanvas,
  )!;
  expect(strokeCanvas).toBeTruthy();
  return (
    strokeCanvas.getContext("2d") as unknown as {
      clearRect: { mock: { calls: unknown[] } };
    }
  ).clearRect.mock.calls.length;
};

describe("static canvas during handwriting", () => {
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
    onChange.mockClear();
    await render(<Excalidraw onChange={onChange} />);
    const elements = [];
    for (let index = 0; index < ELEMENT_COUNT; index++) {
      elements.push(
        API.createElement({
          type: "freedraw",
          x: 20 + (index % 10) * 40,
          y: 300 + Math.floor(index / 10) * 30,
          points: [
            [0, 0],
            [10, 5],
            [20, 0],
          ] as unknown as LocalPoint[],
        }),
      );
    }
    API.setElements(elements);
    UI.clickTool("freedraw");
    // the fork applies a tool change on a timeout
    act(() => {
      vi.runOnlyPendingTimers();
    });
    expect(h.state.activeTool.type).toBe("freedraw");
    // settle whatever the first stroke of a session sets up
    drawStroke(50, 50);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("repaints nothing when a stroke starts and only the stroke when it ends", () => {
    const before = staticPaints();
    const { afterDown, afterMoves, afterUp } = drawStroke(100, 100);

    expect(afterDown).toEqual(before);
    expect(afterMoves).toEqual(before);
    // the stroke alone, over what is already there
    expect(afterUp.backgrounds).toBe(before.backgrounds);
    expect(afterUp.elements - before.elements).toBeGreaterThan(0);
    expect(afterUp.elements - before.elements).toBeLessThan(ELEMENT_COUNT);
    expect(h.elements).toHaveLength(ELEMENT_COUNT + 2);
  });

  it("keeps doing so stroke after stroke", () => {
    const before = staticPaints();
    drawStroke(100, 100);
    drawStroke(150, 100);
    const { afterUp } = drawStroke(200, 100);
    expect(afterUp.backgrounds).toBe(before.backgrounds);
    expect(afterUp.elements - before.elements).toBeLessThan(ELEMENT_COUNT);
  });

  it("repaints everything when something else changes", () => {
    drawStroke(100, 100);
    const before = staticPaints();
    API.updateElement(h.elements[0], { x: h.elements[0].x + 15 });
    act(() => {
      vi.runOnlyPendingTimers();
    });
    const afterChange = staticPaints();
    expect(afterChange.backgrounds).toBeGreaterThan(before.backgrounds);
    expect(afterChange.elements - before.elements).toBeGreaterThanOrEqual(
      ELEMENT_COUNT,
    );

    // and a stroke after that is cheap again
    const { afterUp } = drawStroke(200, 100);
    expect(afterUp.backgrounds).toBe(afterChange.backgrounds);
  });

  it("draws the stroke as the pen moves", () => {
    fireEvent.pointerDown(canvas(), pointer(100, 100));
    fireEvent.pointerMove(canvas(), pointer(110, 104));
    flushFrame();
    const paints = strokeCanvasPaints;
    const before = paints();

    const pointCount = () =>
      (h.state.newElement as ExcalidrawFreeDrawElement).points.length;
    const pointsBefore = pointCount();
    fireEvent.pointerMove(canvas(), pointer(130, 112));
    // up to the frame that takes the move in, with nothing React scheduled
    // for later
    for (let timer = 0; timer < 5 && pointCount() === pointsBefore; timer++) {
      vi.advanceTimersByTime(17);
    }
    expect(pointCount()).toBeGreaterThan(pointsBefore);
    expect(paints()).toBeGreaterThan(before);

    fireEvent.pointerUp(canvas(), pointer(130, 112));
    fireEvent.pointerUp(window, pointer(130, 112));
    act(() => {
      vi.runOnlyPendingTimers();
    });
  });

  it("draws the moving stroke without rendering the editor for it", () => {
    fireEvent.pointerDown(canvas(), pointer(100, 100));
    fireEvent.pointerMove(canvas(), pointer(105, 102));
    flushFrame();
    const rendersBefore = onChange.mock.calls.length;
    const paintsBefore = strokeCanvasPaints();
    for (let step = 1; step <= 6; step++) {
      fireEvent.pointerMove(canvas(), pointer(105 + step * 5, 102 + step));
      flushFrame();
    }
    expect(
      (h.state.newElement as ExcalidrawFreeDrawElement).points,
    ).toHaveLength(8);
    expect(strokeCanvasPaints() - paintsBefore).toBe(6);
    expect(onChange.mock.calls.length).toBe(rendersBefore);

    fireEvent.pointerUp(canvas(), pointer(135, 108));
    fireEvent.pointerUp(window, pointer(135, 108));
    act(() => {
      vi.runOnlyPendingTimers();
    });
    // the host hears of the finished stroke
    expect(onChange.mock.calls.length).toBeGreaterThan(rendersBefore);
  });

  it("draws the points predicted for the pen without keeping them", () => {
    fireEvent.pointerDown(canvas(), pointer(100, 100));
    fireEvent.pointerMove(canvas(), pointer(105, 102));
    flushFrame();
    const paintsBefore = strokeCanvasPaints();

    const move = createEvent.pointerMove(canvas(), pointer(120, 110));
    Object.assign(move, {
      getPredictedEvents: () => [pointer(130, 116), pointer(140, 122)],
    });
    fireEvent(canvas(), move);
    flushFrame();
    expect(strokeCanvasPaints()).toBeGreaterThan(paintsBefore);
    expect((h.state.newElement as ExcalidrawFreeDrawElement).points).toEqual([
      [0, 0],
      [5, 2],
      [20, 10],
    ]);

    fireEvent.pointerUp(canvas(), pointer(121, 111));
    fireEvent.pointerUp(window, pointer(121, 111));
    act(() => {
      vi.runOnlyPendingTimers();
    });
    const stroke = h.elements[h.elements.length - 1];
    expect((stroke as ExcalidrawFreeDrawElement).points).toEqual([
      [0, 0],
      [5, 2],
      [20, 10],
      [21, 11],
    ]);
  });

  it("repaints everything when a stroke is undone", () => {
    drawStroke(100, 100);
    const before = staticPaints();
    const count = h.elements.filter((element) => !element.isDeleted).length;
    act(() => {
      h.app.actionManager.executeAction(h.app.actionManager.actions.undo);
    });
    act(() => {
      vi.runOnlyPendingTimers();
    });
    expect(h.elements.filter((element) => !element.isDeleted).length).toBe(
      count - 1,
    );
    const afterUndo = staticPaints();
    expect(afterUndo.backgrounds).toBeGreaterThan(before.backgrounds);
    expect(afterUndo.elements - before.elements).toBeGreaterThanOrEqual(
      ELEMENT_COUNT,
    );
  });

  it("repaints everything for a highlighter stroke, which goes underneath", () => {
    API.setAppState({
      currentStrokeOptions: { highlighter: true } as any,
    });
    const before = staticPaints();
    drawStroke(100, 100);
    const afterStroke = staticPaints();
    expect(h.elements[0].type).toBe("freedraw");
    expect(h.elements[0].customData?.strokeOptions?.highlighter).toBe(true);
    expect(afterStroke.elements - before.elements).toBeGreaterThanOrEqual(
      ELEMENT_COUNT,
    );
  });

  it("repaints everything after the app was in the background", () => {
    drawStroke(100, 100);
    const before = staticPaints();
    document.dispatchEvent(new Event("visibilitychange"));
    const { afterUp } = drawStroke(200, 100);
    expect(afterUp.backgrounds).toBeGreaterThan(before.backgrounds);
    expect(afterUp.elements - before.elements).toBeGreaterThanOrEqual(
      ELEMENT_COUNT,
    );
  });

  it("repaints everything when the view moves between strokes", () => {
    drawStroke(100, 100);
    const before = staticPaints();
    API.setAppState({ scrollX: h.state.scrollX + 30 });
    const afterScroll = staticPaints();
    expect(afterScroll.backgrounds).toBeGreaterThan(before.backgrounds);
    expect(afterScroll.elements - before.elements).toBeGreaterThanOrEqual(
      ELEMENT_COUNT,
    );
  });
});
