import { expect, it } from 'vitest';
import { getFlatAttenuation } from '$lib/domain/materials.js';
import { rasterRayLossDb } from './raster-ray.js';

it('preserves drywall id zero and counts adjacent material runs only once', () => {
	const loss = (materials: Uint8Array | null) => rasterRayLossDb(
		{ x: 0, y: 0 }, { x: 4, y: 0 }, new Uint8Array(5).fill(1),
		materials, 5, 1, 0, 0, '5ghz', 4
	);
	expect(loss(new Uint8Array([0, 0, 1, 1, 0]))).toBeCloseTo(
		2 * getFlatAttenuation(0, '5ghz') + getFlatAttenuation(1, '5ghz')
	);
	expect(loss(null)).toBeCloseTo(getFlatAttenuation(4, '5ghz'));
});
