import { expect, it, vi } from 'vitest';
import { appState } from '$state/app.svelte.js';
import { CanvasGestures, type GestureHost } from './gestures.svelte.js';

it('cancels touches without placing APs and clears long presses on teardown', () => {
	vi.useFakeTimers();
	const contextAction = vi.fn();
	const tool = appState.tool;
	const place = vi.fn();
	const zoomAt = vi.fn();
	const gestures = new CanvasGestures({
		engine: () => ({
			canvas: { style: {}, getBoundingClientRect: () => ({ left: 0, top: 0 }) },
			camera: { zoomAt }, markDirty: vi.fn()
		}),
		contextAction, place,
		drag: () => ({ handlePointerUp: vi.fn() }),
		select: () => ({ cancelSelection: vi.fn() })
	} as unknown as GestureHost);
	const touch = (...xs: number[]) => ({
		touches: xs.map((clientX) => ({ clientX, clientY: 5 })),
		preventDefault: vi.fn()
	}) as unknown as TouchEvent;
	try {
		appState.apPlaceMode = true;
		gestures.handleTouchStart(touch(2));
		gestures.handleTouchCancel();
		gestures.handleTouchEnd(touch());
		expect(place).not.toHaveBeenCalled();
		gestures.handleTouchStart(touch(0, 5));
		gestures.handleTouchMove(touch(0, 6));
		gestures.handleTouchMove(touch(0, 7));
		gestures.handleTouchMove(touch(0, 0));
		expect(zoomAt).not.toHaveBeenCalled();
		gestures.handleTouchCancel();
		gestures.handleTouchStart(touch(3));
		gestures.destroy();
		expect(vi.getTimerCount()).toBe(0);
		vi.advanceTimersByTime(1000);
		expect(contextAction).not.toHaveBeenCalled();
	} finally {
		appState.tool = tool;
		vi.useRealTimers();
	}
});
