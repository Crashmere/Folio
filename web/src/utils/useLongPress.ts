import { useEffect, useRef } from 'react';
import type { MouseEvent, PointerEvent } from 'react';

const LONG_PRESS_MS = 800;
const MOVE_CANCEL_PX = 10;

export function useLongPress(onShortClick: () => void, onLongPress: () => void) {
  const pressRef = useRef<{
    id: number;
    x: number;
    y: number;
    timer: ReturnType<typeof setTimeout>;
  } | null>(null);
  const suppressClickRef = useRef(false);
  const suppressUntilRef = useRef(0);
  const onLongPressRef = useRef(onLongPress);
  onLongPressRef.current = onLongPress;

  const cancelPress = () => {
    if (pressRef.current) {
      window.clearTimeout(pressRef.current.timer);
      pressRef.current = null;
    }
  };

  useEffect(() => {
    window.addEventListener('blur', cancelPress);
    return () => {
      window.removeEventListener('blur', cancelPress);
      cancelPress();
    };
  }, []);

  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    if (!event.isPrimary || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    cancelPress();
    suppressClickRef.current = false;
    suppressUntilRef.current = 0;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Some synthetic or touch pointer environments disallow capture
    }
    pressRef.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      timer: window.setTimeout(() => {
        pressRef.current = null;
        suppressClickRef.current = true;
        suppressUntilRef.current = Date.now() + 1000;
        onLongPressRef.current();
      }, LONG_PRESS_MS),
    };
  };

  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    const current = pressRef.current;
    if (current?.id !== event.pointerId) return;
    if (Math.hypot(event.clientX - current.x, event.clientY - current.y) > MOVE_CANCEL_PX) {
      suppressClickRef.current = true;
      suppressUntilRef.current = Date.now() + 400;
      cancelPress();
    }
  };

  const onPointerUp = (event: PointerEvent<HTMLElement>) => {
    if (pressRef.current?.id === event.pointerId) {
      cancelPress();
    } else if (suppressClickRef.current) {
      suppressUntilRef.current = Date.now() + 400;
    }
  };

  const onContextMenu = (event: MouseEvent<HTMLElement>) => {
    event.preventDefault();
  };

  const onClick = (event: MouseEvent<HTMLElement>) => {
    // Suppress the trailing pointer click after a completed hold or canceled drag.
    if (suppressClickRef.current && (event.detail > 0 || Date.now() <= suppressUntilRef.current)) {
      suppressClickRef.current = false;
      suppressUntilRef.current = 0;
      return;
    }
    suppressClickRef.current = false;
    suppressUntilRef.current = 0;
    onShortClick();
  };

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel: cancelPress,
    onLostPointerCapture: cancelPress,
    onContextMenu,
    onClick,
  };
}
