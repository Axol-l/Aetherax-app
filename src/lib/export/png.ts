import { RENDER_BACKGROUND, type CanvasEngine } from '$canvas/engine.js';
import { projectMeta } from '$state/project-meta.svelte.js';

export interface PngOptions {
	/** 分辨率倍数（1、2、4），默认 2。 */
	scale?: number;
}

/** 把当前视图保存成 PNG 文件。返回是否成功生成并触发下载。 */
export async function exportPng(engine: CanvasEngine, options: PngOptions = {}): Promise<boolean> {
	const scale = options.scale ?? 2;

	const offscreen = document.createElement('canvas');
	const width = engine.canvas.width / (window.devicePixelRatio || 1);
	const height = engine.canvas.height / (window.devicePixelRatio || 1);
	offscreen.width = Math.max(1, Math.round(width * scale));
	offscreen.height = Math.max(1, Math.round(height * scale));

	const ctx = offscreen.getContext('2d');
	if (!ctx) return false;
	engine.drawInto(
		{ ctx, width, height, dpr: scale, background: RENDER_BACKGROUND },
		{ include: (layer) => layer.exportable !== false }
	);

	return new Promise((resolve) => {
		offscreen.toBlob((blob) => {
			if (!blob) {
				resolve(false);
				return;
			}
			const url = URL.createObjectURL(blob);
			const a = document.createElement('a');
			const safeName = projectMeta.name
				.replace(/[^a-zA-Z0-9-_]/g, '_')
				.replace(/^_+|_+$/g, '');
			a.href = url;
			a.download = `${safeName || 'aetherax'}.png`;
			a.click();
			setTimeout(() => URL.revokeObjectURL(url), 1000);
			resolve(true);
		}, 'image/png');
	});
}
