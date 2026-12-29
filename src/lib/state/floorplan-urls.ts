import type { Floor } from './floor-state.svelte.js';

// Live URLs can be shared by copied floors. History retains the immutable Blob
// so undo can recreate a revoked URL without re-reading the original file.
const live = new Map<string, Blob>();

export function createPlanUrl(blob: Blob): string {
	const url = URL.createObjectURL(blob);
	live.set(url, blob);
	return url;
}

function release(url: string): void {
	live.delete(url);
	URL.revokeObjectURL(url);
}

export function releasePlanUrls(previous: readonly Floor[], current: readonly Floor[]): void {
	const kept = new Set(current.map((floor) => floor.floorplanUrl));
	for (const url of new Set(previous.map((floor) => floor.floorplanUrl))) {
		if (url?.startsWith('blob:') && !kept.has(url)) release(url);
	}
}

export function replacePlanUrl(floor: Floor, url: string | null, floors: readonly Floor[]): void {
	const previous = floor.floorplanUrl;
	floor.floorplanUrl = url;
	if (previous?.startsWith('blob:') && !floors.some((f) => f.floorplanUrl === previous)) {
		release(previous);
	}
}

export function snapshotPlanBlobs(): Map<string, Blob> {
	return new Map(live);
}

export function restorePlanUrls(floors: Floor[], blobs: Map<string, Blob>): void {
	const urls = new Map([...live].map(([url, blob]) => [blob, url]));
	for (const floor of floors) {
		const blob = floor.floorplanUrl && blobs.get(floor.floorplanUrl);
		if (!blob) continue;
		const url = urls.get(blob) ?? createPlanUrl(blob);
		urls.set(blob, url);
		floor.floorplanUrl = url;
	}
}
