import { expect, it, vi } from 'vitest';
import { PanZoomHandler } from './pan-zoom.js';
import type { CanvasEngine } from '../engine.js';

it('ignores horizontal wheel input and releases cancelled middle-button pans', () => {
	const canvas = Object.assign(new EventTarget(), {
		style: { cursor: '' },
		setPointerCapture: vi.fn(),
		releasePointerCapture: vi.fn(),
		getBoundingClientRect: () => ({ left: 0, top: 0 })
	});
	const camera = { state: { zoom: 1 }, zoomAt: vi.fn(), pan: vi.fn() };
	const pan = new PanZoomHandler({ canvas, camera, markDirty: vi.fn() } as unknown as CanvasEngine);
	const send = (type: string) => canvas.dispatchEvent(Object.assign(new Event(type), {
		pointerId: 5, button: 1, clientX: 10, clientY: 10, deltaY: 0
	}));
	pan.attach();
	send('wheel');
	expect(camera.zoomAt).not.toHaveBeenCalled();
	send('pointerdown');
	expect(canvas.setPointerCapture).toHaveBeenCalledWith(5);
	send('pointermove');
	send('pointercancel');
	expect(canvas.releasePointerCapture).toHaveBeenCalledWith(5);
	expect(canvas.style.cursor).toBe('');
	send('pointermove');
	expect(camera.pan).toHaveBeenCalledOnce();
	canvas.setPointerCapture.mockImplementation(() => { throw new Error('no capture'); });
	send('pointerdown');
	send('pointerleave');
	send('pointermove');
	expect(camera.pan).toHaveBeenCalledOnce();
	pan.detach();
});
