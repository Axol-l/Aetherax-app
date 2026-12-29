import type { CanvasEngine } from '../engine.js';

export class PanZoomHandler {
	private engine: CanvasEngine;
	private pointerId: number | null = null;
	private lastX = 0;
	private lastY = 0;

	constructor(engine: CanvasEngine) {
		this.engine = engine;
	}

	attach(): void {
		const canvas = this.engine.canvas;
		canvas.addEventListener('wheel', this.onWheel, { passive: false });
		canvas.addEventListener('pointerdown', this.onPointerDown);
		canvas.addEventListener('pointermove', this.onPointerMove);
		canvas.addEventListener('pointerup', this.onPointerUp);
		canvas.addEventListener('pointercancel', this.onPointerUp);
		canvas.addEventListener('pointerleave', this.onPointerUp);
		canvas.addEventListener('lostpointercapture', this.onPointerUp);
		// 触摸事件由 CanvasView 独占处理
	}

	detach(): void {
		const canvas = this.engine.canvas;
		canvas.removeEventListener('wheel', this.onWheel);
		canvas.removeEventListener('pointerdown', this.onPointerDown);
		canvas.removeEventListener('pointermove', this.onPointerMove);
		canvas.removeEventListener('pointerup', this.onPointerUp);
		canvas.removeEventListener('pointercancel', this.onPointerUp);
		canvas.removeEventListener('pointerleave', this.onPointerUp);
		canvas.removeEventListener('lostpointercapture', this.onPointerUp);
		this.finishPan();
	}

	private onWheel = (e: WheelEvent): void => {
		if (e.deltaY === 0) return;
		e.preventDefault();
		const rect = this.engine.canvas.getBoundingClientRect();
		const screenPoint = { x: e.clientX - rect.left, y: e.clientY - rect.top };
		const factor = e.deltaY > 0 ? 0.9 : 1.1;
		this.engine.camera.zoomAt(screenPoint, factor);
		this.engine.markDirty();
	};

	private onPointerDown = (e: PointerEvent): void => {
		if (e.pointerType === 'touch') return; // 触摸事件由 CanvasView 处理
		if (e.button === 1 && this.pointerId === null) {
			this.pointerId = e.pointerId;
			try { this.engine.canvas.setPointerCapture(e.pointerId); } catch { /* pointerleave fallback */ }
			this.lastX = e.clientX;
			this.lastY = e.clientY;
			this.engine.canvas.style.cursor = 'grabbing';
			e.preventDefault();
		}
	};

	private onPointerMove = (e: PointerEvent): void => {
		if (this.pointerId !== e.pointerId) return;
		const dx = (e.clientX - this.lastX) / this.engine.camera.state.zoom;
		const dy = (e.clientY - this.lastY) / this.engine.camera.state.zoom;
		this.engine.camera.pan(dx, dy);
		this.lastX = e.clientX;
		this.lastY = e.clientY;
		this.engine.markDirty();
	};

	private onPointerUp = (e: PointerEvent): void => {
		if (this.pointerId === e.pointerId) this.finishPan();
	};

	private finishPan(): void {
		const id = this.pointerId;
		if (id === null) return;
		this.pointerId = null;
		this.engine.canvas.style.cursor = '';
		try { this.engine.canvas.releasePointerCapture(id); } catch { /* already released */ }
	}
}
