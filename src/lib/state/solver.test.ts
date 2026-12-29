import { afterEach, describe, expect, it, vi } from 'vitest';
import { SolverBridge } from '../workers/solver-bridge.js';
import { apState } from './ap-state.svelte.js';
import { applyDocument, migrate } from './project-document.js';
import { edgeSignals, runSolver, solverState } from './solver.svelte.js';
import * as optimizer from './optimizer.svelte.js';

afterEach(() => vi.restoreAllMocks());

describe('channel solver integration', () => {
	it('reports final colors, respects valid pins and discards invalid ones', async () => {
		applyDocument(migrate({
			version: 3, floors: [{ id: 'f' }], regulatoryDomain: 'etsi',
			aps: [{ id: 'a', fixedChannel: 36 }, { id: 'b', fixedChannel: 144 }]
		})!);
		const graph = vi.spyOn(optimizer, 'buildAssignmentConflictEdges').mockResolvedValue({
			complete: true, edges: [['a', 'b']], floors: 1, samples: 20, weights: new Map([['a:b', 1]])
		});
		vi.spyOn(SolverBridge.prototype, 'solve').mockResolvedValue({
			assignment: new Map([['a', 36], ['b', 36]]), conflicts: [['a', 'b']], colorCount: 1, timeMs: 1
		});
		await runSolver();
		expect(solverState.error).toBeNull();
		expect(solverState.lastResult).toMatchObject({ colorCount: 2, conflicts: [] });
		expect(apState.aps[0]!.assignedChannel).toBe(36);
		expect([36, 144]).not.toContain(apState.aps[1]!.assignedChannel);
		await runSolver();
		expect(graph).toHaveBeenCalledOnce();
		apState.aps[1]!.polarizationMode = 'dual';
		await runSolver();
		expect(graph).toHaveBeenCalledTimes(2);
	});

	it('uses a common floor scale and ignores same-number channels across bands', async () => {
		applyDocument(migrate({
			version: 3,
			floors: [
				{ id: 'f1', calibration: { worldUnitsPerMeter: 10 } },
				{ id: 'f2', calibration: { worldUnitsPerMeter: 20 } }
			],
			aps: [
				{ id: 'a', floorId: 'f1', band: '2.4ghz', fixedChannel: 1 },
				{ id: 'b', floorId: 'f2', band: '6ghz', fixedChannel: 1, x: 80 }
			]
		})!);
		apState.aps[0]!.interferenceRadius = 20;
		apState.aps[1]!.interferenceRadius = 100;
		vi.spyOn(optimizer, 'buildAssignmentConflictEdges').mockResolvedValue({
			complete: true, edges: [], floors: 2, samples: 20, weights: new Map()
		});
		vi.spyOn(SolverBridge.prototype, 'solve').mockImplementation(async ({ nodes }) => ({
			assignment: new Map([[nodes[0]!, 1]]), conflicts: [], colorCount: 1, timeMs: 1
		}));
		await runSolver();
		expect(solverState.error).toBeNull();
		// 40 horizontal and 30 vertical units, scaled radius 50, slab 15 dB.
		expect(edgeSignals.get('a:b')).toBeCloseTo(0.5 * 10 ** -1.5, 7);
		expect(solverState.throughputEstimates).toHaveLength(2);
		for (const rate of solverState.throughputEstimates) expect(rate.effectiveRate).toBe(rate.baseRate);
	});
});
