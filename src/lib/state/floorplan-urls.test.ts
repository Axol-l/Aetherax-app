import { expect, it, vi } from 'vitest';
import { createPlanUrl, releasePlanUrls, restorePlanUrls, snapshotPlanBlobs } from './floorplan-urls.js';
import type { Floor } from './floor-state.svelte.js';

it('shares copied underlays, releases the last reference and recreates them for undo', async () => {
	const revoke = vi.spyOn(URL, 'revokeObjectURL');
	const original = createPlanUrl(new Blob(['sample']));
	const floors = [{ floorplanUrl: original }, { floorplanUrl: original }] as Floor[];
	try {
		const snapshot = snapshotPlanBlobs();
		releasePlanUrls(floors, floors.slice(1));
		expect(revoke).not.toHaveBeenCalled();
		releasePlanUrls(floors, []);
		expect(revoke).toHaveBeenCalledExactlyOnceWith(original);
		restorePlanUrls(floors, snapshot);
		expect(floors[0]!.floorplanUrl).not.toBe(original);
		expect(floors[0]!.floorplanUrl).toBe(floors[1]!.floorplanUrl);
		expect(await (await fetch(floors[0]!.floorplanUrl!)).text()).toBe('sample');
	} finally {
		releasePlanUrls(floors, []);
		revoke.mockRestore();
	}
});
