// Small rolling frame monitor. It measures wall-clock presentation and the fixed-step
// work separately; it never changes simulation state or renderer quality by itself.

export interface PerformanceCounts {
  actors: number;
  enemies: number;
  projectiles: number;
  aiControllers: number;
  stress: boolean;
}

export interface PerformanceTelemetry extends PerformanceCounts {
  /** Zero until at least one positive wall-clock frame sample exists. */
  fps: number;
  frameMs: number;
  simulationMs: number;
  viewMs: number;
  renderMs: number;
  simulationMsPerStep: number;
  samples: number;
  steps: number;
}

export interface FramePerformanceInput {
  frameMs: number;
  simulationMs: number;
  viewMs: number;
  renderMs: number;
  steps: number;
}

interface MutableSample extends FramePerformanceInput {}

/** A bounded ring buffer avoids both unbounded memory and per-frame array allocation. */
export function createPerformanceMonitor(windowSize = 120): {
  record(sample: FramePerformanceInput): void;
  snapshot(counts: PerformanceCounts): PerformanceTelemetry;
  reset(): void;
} {
  const size = Math.max(1, Math.floor(windowSize));
  const samples: MutableSample[] = new Array(size);
  let cursor = 0;
  let count = 0;
  let frameMs = 0;
  let simulationMs = 0;
  let viewMs = 0;
  let renderMs = 0;
  let steps = 0;

  const finite = (value: number): number => Number.isFinite(value) && value >= 0 ? value : 0;

  function record(input: FramePerformanceInput): void {
    // The first rAF callback has no previous timestamp and is not a FPS sample.
    if (!Number.isFinite(input.frameMs) || input.frameMs <= 0) return;
    const sample: MutableSample = {
      frameMs: finite(input.frameMs),
      simulationMs: finite(input.simulationMs),
      viewMs: finite(input.viewMs),
      renderMs: finite(input.renderMs),
      steps: Math.max(0, Math.floor(finite(input.steps))),
    };
    const previous = samples[cursor];
    if (previous) {
      frameMs -= previous.frameMs;
      simulationMs -= previous.simulationMs;
      viewMs -= previous.viewMs;
      renderMs -= previous.renderMs;
      steps -= previous.steps;
    } else {
      count += 1;
    }
    samples[cursor] = sample;
    cursor = (cursor + 1) % size;
    frameMs += sample.frameMs;
    simulationMs += sample.simulationMs;
    viewMs += sample.viewMs;
    renderMs += sample.renderMs;
    steps += sample.steps;
  }

  function snapshot(counts: PerformanceCounts): PerformanceTelemetry {
    const average = (total: number): number => count > 0 ? total / count : 0;
    const averageFrameMs = average(frameMs);
    return {
      ...counts,
      fps: averageFrameMs > 0 ? 1000 / averageFrameMs : 0,
      frameMs: averageFrameMs,
      simulationMs: average(simulationMs),
      viewMs: average(viewMs),
      renderMs: average(renderMs),
      simulationMsPerStep: steps > 0 ? simulationMs / steps : 0,
      samples: count,
      steps,
    };
  }

  function reset(): void {
    samples.length = 0;
    cursor = 0;
    count = 0;
    frameMs = 0;
    simulationMs = 0;
    viewMs = 0;
    renderMs = 0;
    steps = 0;
  }

  return { record, snapshot, reset };
}
