import WheelGestures from 'wheel-gestures';

export interface InteractiveSwipeHooks {
  isEnabled: () => boolean;
  onStart: () => boolean;
  onMove: (deltaX: number) => void;
  onEnd: (velocityX: number) => void;
}

export interface WheelControllerOptions {
  onNext: () => void;
  onPrev: () => void;
  shouldIgnore?: (e: WheelEvent) => boolean;
  interactiveSwipe?: InteractiveSwipeHooks;
}

type GesturePhase = 'idle' | 'dragging' | 'discrete-done' | 'cooldown-momentum';

/**
 * Wraps `wheel-gestures` for macOS Apple Books–style paginated navigation:
 * - Horizontal trackpad swipes (`deltaMode === 0`) drive real-time 1:1 sheet tracking
 *   while fingers stay on the trackpad, with instant momentum-based commit/cancel on
 *   flick release and mid-air catch if fingers re-engage during spring-back.
 * - Vertical swipes and discrete mouse wheels trigger clean single-step turns without
 *   inertia double-flipping.
 */
export function createPaginatedWheelController(options: WheelControllerOptions) {
  const wg = WheelGestures({
    preventWheelAction: false,
    reverseSign: false,
  });

  let phase: GesturePhase = 'idle';
  let lockedAxis: 'x' | 'y' | null = null;
  let lastTurnAt = 0;
  let dragDirSign = 0;
  let idleTimer: number | null = null;
  let recentSamples: Array<{ dx: number; t: number }> = [];

  const clearIdleTimer = () => {
    if (idleTimer !== null) {
      window.clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  const recordSample = (dx: number, now: number) => {
    if (dx !== 0) {
      dragDirSign = Math.sign(dx);
      recentSamples.push({ dx, t: now });
    }
    const cutoff = now - 85;
    while (recentSamples.length > 0 && recentSamples[0].t < cutoff) {
      recentSamples.shift();
    }
  };

  const computeVelocity = (now: number): number => {
    const cutoff = now - 85;
    const active = recentSamples.filter((s) => s.t >= cutoff);
    if (active.length === 0) return 0;
    const latest = active[active.length - 1];
    if (now - latest.t > 70) return 0;
    const sumDx = active.reduce((acc, s) => acc + s.dx, 0);
    const span = Math.max(16, latest.t - active[0].t);
    return sumDx / span;
  };

  const armIdleRelease = () => {
    clearIdleTimer();
    idleTimer = window.setTimeout(() => {
      idleTimer = null;
      if (phase !== 'dragging') return;
      const vx = computeVelocity(performance.now());
      phase = 'idle';
      lockedAxis = null;
      dragDirSign = 0;
      recentSamples = [];
      options.interactiveSwipe?.onEnd(vx);
    }, 165);
  };

  wg.on('wheel', (state) => {
    const rawEvent = state.event as WheelEvent | undefined;
    const now = performance.now();
    const [dx, dy] = state.axisDelta;
    const [mx, my] = state.axisMovement;

    if (rawEvent && options.shouldIgnore?.(rawEvent)) {
      if (phase === 'dragging') {
        clearIdleTimer();
        phase = 'idle';
        lockedAxis = null;
        dragDirSign = 0;
        recentSamples = [];
        options.interactiveSwipe?.onEnd(0);
      }
      return;
    }

    if (!state.isEnding && rawEvent?.cancelable) {
      rawEvent.preventDefault();
    }

    if (state.isEnding && !state.isMomentumCancel) {
      // Keep active drag governed by our own 165ms idle timer so brief pauses mid-drag don't snap prematurely
      if (phase !== 'dragging') {
        phase = 'idle';
        lockedAxis = null;
        dragDirSign = 0;
      }
      return;
    }

    if (phase === 'cooldown-momentum') {
      const signReversed =
        dx !== 0 && dragDirSign !== 0 && Math.sign(dx) === -dragDirSign && Math.abs(dx) >= 2;
      if (state.isStart || state.isMomentumCancel || !state.isMomentum || signReversed) {
        phase = 'idle';
        lockedAxis = null;
        dragDirSign = 0;
        recentSamples = [];
      } else {
        return;
      }
    }

    if (phase === 'discrete-done') {
      if (state.isStart || state.isMomentumCancel) {
        phase = 'idle';
        lockedAxis = null;
      } else {
        return;
      }
    }

    if (phase === 'dragging') {
      if (state.isMomentum) {
        clearIdleTimer();
        const vx = computeVelocity(now);
        recentSamples = [];
        phase = 'cooldown-momentum';
        lockedAxis = null;
        options.interactiveSwipe?.onEnd(vx);
        return;
      }
      recordSample(dx, now);
      options.interactiveSwipe?.onMove(dx);
      armIdleRelease();
      return;
    }

    // phase === 'idle'
    if (state.isMomentum) {
      return;
    }

    const canInteractive =
      Boolean(options.interactiveSwipe?.isEnabled()) && (!rawEvent || rawEvent.deltaMode === 0);

    if (!lockedAxis) {
      if (canInteractive) {
        if (
          (Math.abs(mx) >= 3 && Math.abs(mx) >= Math.abs(my) * 1.1) ||
          (Math.abs(dx) >= 3 && Math.abs(dx) >= Math.abs(dy) * 1.1)
        ) {
          lockedAxis = 'x';
        } else if (Math.abs(my) >= 12 && Math.abs(my) > Math.abs(mx) * 1.2) {
          lockedAxis = 'y';
        }
      } else if (Math.abs(mx) >= 10 || Math.abs(my) >= 10) {
        lockedAxis = Math.abs(mx) >= Math.abs(my) ? 'x' : 'y';
      }
    }
    if (!lockedAxis) return;

    if (lockedAxis === 'x' && canInteractive && options.interactiveSwipe) {
      if (options.interactiveSwipe.onStart()) {
        phase = 'dragging';
        recentSamples = [];
        const initialDelta = Math.abs(mx) >= Math.abs(dx) && Math.abs(mx) <= 80 ? mx : dx;
        recordSample(initialDelta, now);
        options.interactiveSwipe.onMove(initialDelta);
        armIdleRelease();
        return;
      }
    }

    const travel = lockedAxis === 'x' ? mx : my;
    if (Math.abs(travel) < 30) return;

    if (now - lastTurnAt < 120) return;

    phase = 'discrete-done';
    lastTurnAt = now;

    if (travel > 0) {
      options.onNext();
    } else {
      options.onPrev();
    }
  });

  return {
    observe: (target: EventTarget) => wg.observe(target),
    disconnect: () => {
      clearIdleTimer();
      wg.disconnect();
    },
  };
}
