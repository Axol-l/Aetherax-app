/**
 * 用户自定义的墙体材质。
 */
import { WALL_MATERIALS, type WallMaterial, type WallMaterialId } from '$lib/domain/materials.js';

export interface CustomMaterial {
	/** 从 100 起编号，避免和内置表撞号。 */
	id: number;
	name: string;
	dbPerCrossing: number;
	thicknessM: number;
	color: [number, number, number];
}

export const CUSTOM_MATERIAL_ID_BASE = 100;

/** 在已占用的编号里找下一个空号。 */
export function nextCustomMaterialId(existing: readonly CustomMaterial[]): number {
	let id = CUSTOM_MATERIAL_ID_BASE;
	const taken = new Set(existing.map((material) => material.id));
	while (taken.has(id)) id++;
	return id;
}

/**
 * 内置表加上用户的材质，拉平成应用其它部分期望的形状。
 */
export function allWallMaterials(custom: readonly CustomMaterial[]): WallMaterial[] {
	return [...WALL_MATERIALS, ...customWallMaterials(custom)];
}

export function customWallMaterials(custom: readonly CustomMaterial[]): WallMaterial[] {
	return custom.map((material) => {
		const loss = material.dbPerCrossing / Math.max(1e-6, material.thicknessM);
		return {
			id: material.id as WallMaterialId,
			name: material.name,
			dbPerMeter: { '2.4ghz': loss, '5ghz': loss, '6ghz': loss },
			typicalThickness: material.thicknessM,
			color: [...material.color]
		};
	});
}

/** 按 id 查材质，先查内置的。 */
export function wallMaterialById(
	id: number,
	custom: readonly CustomMaterial[]
): WallMaterial | null {
	return allWallMaterials(custom).find((material) => material.id === id) ?? null;
}
