import { describe, expect, it } from 'vitest';
import {
	diffuseLevelDb,
	directiveNormalization,
	directivePatternFactor,
	wallNormal
} from './scattering.js';
import { getScatteringCoefficient, getCrossPolarizationRatio } from '$lib/domain/materials.js';

describe('single-bounce diffuse scattering', () => {
	it('reads the wall normal and the material coefficient', () => {
		const normal = wallNormal({ ax: 0, ay: 0, bx: 0, by: 10 });
		expect(Math.abs(normal.x)).toBeCloseTo(1);
		expect(normal.y).toBeCloseTo(0);
		expect(getScatteringCoefficient(0)).toBeGreaterThan(0);
		expect(getScatteringCoefficient(6)).toBe(0);
		expect(getScatteringCoefficient(4, '6ghz')).toBeCloseTo(0.3, 6);
		expect(getScatteringCoefficient(0)).toBeCloseTo(0.1, 6);
		expect(getScatteringCoefficient(0, '2.4ghz')).toBeCloseTo(0.05, 6);
		expect(getCrossPolarizationRatio(6)).toBe(0);
	});

	it('peaks around the specular direction', () => {
		const wall = { ax: 0, ay: 0, bx: 0, by: 10, material: 0 };
		const specular = directivePatternFactor({
			wall,
			ap: { x: 5, y: 5 },
			hit: { x: 0, y: 5 },
			target: { x: 5, y: 5 }
		});
		const off = directivePatternFactor({
			wall,
			ap: { x: 5, y: 5 },
			hit: { x: 0, y: 5 },
			target: { x: 5, y: 9 }
		});
		expect(directiveNormalization(1)).toBeGreaterThan(0);
		expect(specular).toBeGreaterThan(off);
	});

	it('is a finite, weaker path than the incident reference', () => {
		const wall = { ax: 0, ay: 0, bx: 0, by: 10, material: 0 };
		const level = diffuseLevelDb({
			apRefDb: -26,
			pathLengthM: 10,
			antennaLossDb: 0,
			wallLossDb: 0,
			wall,
			ap: { x: 5, y: 5 },
			hit: { x: 0, y: 5 },
			target: { x: 5, y: 4 },
			material: 0,
			band: '5ghz'
		});
		expect(Number.isFinite(level)).toBe(true);
		expect(level).toBeLessThan(-26);
	});

	it('blocks diffuse scattering from leaking through the back of a wall', () => {
		const wall = { ax: 0, ay: 0, bx: 0, by: 10, material: 5 };
		const through = directivePatternFactor({
			wall,
			ap: { x: 5, y: 5 },
			hit: { x: 0, y: 5 },
			target: { x: -5, y: 5 }
		});
		expect(through).toBe(0);
		const level = diffuseLevelDb({
			apRefDb: -26,
			pathLengthM: 10,
			d1M: 5,
			d2M: 5,
			antennaLossDb: 0,
			wallLossDb: 0,
			wall,
			ap: { x: 5, y: 5 },
			hit: { x: 0, y: 5 },
			target: { x: -5, y: 5 },
			material: 5,
			band: '5ghz'
		});
		expect(level).toBe(-Infinity);
	});

	it('applies bistatic distance spreading so distant tiles scatter less than close ones', () => {
		const wall = { ax: 0, ay: 0, bx: 0, by: 10, material: 4 };
		const near = diffuseLevelDb({
			apRefDb: -26,
			pathLengthM: 4,
			d1M: 2,
			d2M: 2,
			antennaLossDb: 0,
			wallLossDb: 0,
			wall,
			ap: { x: 2, y: 5 },
			hit: { x: 0, y: 5 },
			target: { x: 2, y: 5 },
			material: 4,
			band: '5ghz',
			areaM2: 1
		});
		const far = diffuseLevelDb({
			apRefDb: -26,
			pathLengthM: 40,
			d1M: 20,
			d2M: 20,
			antennaLossDb: 0,
			wallLossDb: 0,
			wall,
			ap: { x: 20, y: 5 },
			hit: { x: 0, y: 5 },
			target: { x: 20, y: 5 },
			material: 4,
			band: '5ghz',
			areaM2: 1
		});
		// Bistatic 1/(d1² d2²) drops faster than 1/(d1+d2)² by an extra 20 dB per 10x distance.
		expect(near - far).toBeGreaterThan(35);
	});
});
