/**
 * 单次镜面反射，按功率项计入传播模型：镜像法求反射点，系数取自 `rf/material-itu.ts` 的 P.2040 平板模型。
 * 只处理单次反射，不做多次反射与衍射。
 */
import type { Band } from '@aetherax/channels';
import type { Complex, JonesMatrix } from './field.js';
import { diagonalJones } from './field.js';
import { getMaterial, getScatteringCoefficient, type WallMaterialId } from '$lib/domain/materials.js';
import {
	BAND_FREQUENCY_GHZ,
	ituEpsilon,
	slabTransmission
} from './material-itu.js';

export interface ReflectingWall {
	ax: number;
	ay: number;
	bx: number;
	by: number;
	material: number;
}

export interface Reflection {
	/** 射线与墙面的交点，单位是世界坐标单位。 */
	x: number;
	y: number;
	/** 路径总长：接入点 → 墙面 → 目标点。 */
	length: number;
	/** 墙面处入射角的余弦（1 表示正对墙面）。 */
	cosTheta: number;
	/** 反射功率占入射功率的比例，不超过 1。 */
	powerRatio: number;
	/** 产生这次反射的墙在 `walls` 数组中的下标，用于排除反射面自身的墙损。 */
	wallIndex: number;
	/** 墙面材质，供漫散射使用。 */
	material: number;
}

/**
 * `from` 经 `wall` 镜面反射后到达 `to` 的路径；不存在时返回 null。
 */
export function specularReflection(
	from: { x: number; y: number },
	to: { x: number; y: number },
	wall: ReflectingWall
): { x: number; y: number; length: number; cosTheta: number } | null {
	const dx = wall.bx - wall.ax;
	const dy = wall.by - wall.ay;
	const lenSq = dx * dx + dy * dy;
	if (lenSq < 1e-9) return null;

	const len = Math.sqrt(lenSq);
	const nx = -dy / len;
	const ny = dx / len;
	const sideFrom = (from.x - wall.ax) * nx + (from.y - wall.ay) * ny;
	const sideTo = (to.x - wall.ax) * nx + (to.y - wall.ay) * ny;
	/* 两端必须位于墙面直线的同一侧。 */
	if (sideFrom * sideTo <= 0) return null;

	// f' = f − 2·(f·n̂)n̂
	const imageX = from.x - 2 * sideFrom * nx;
	const imageY = from.y - 2 * sideFrom * ny;

	// 求镜像点→目标点连线与墙面直线的交点。
	const ix = to.x - imageX;
	const iy = to.y - imageY;
	const denom = ix * dy - iy * dx;
	let hitX: number;
	let hitY: number;
	if (Math.abs(denom) < 1e-9) {
		/* 正对情形：镜像点、目标点与墙面共线，交点不唯一，取源点到墙面的垂足。 */
		if (Math.abs(ix) > 1e-9 || Math.abs(iy) > 1e-9) return null;
		hitX = from.x - sideFrom * nx;
		hitY = from.y - sideFrom * ny;
	} else {
		const t = ((wall.ax - imageX) * dy - (wall.ay - imageY) * dx) / denom;
		if (t <= 0 || t >= 1) return null;
		hitX = imageX + ix * t;
		hitY = imageY + iy * t;
	}

	// 交点须落在墙段上，不能落在线段延长线上。
	const along = ((hitX - wall.ax) * dx + (hitY - wall.ay) * dy) / lenSq;
	if (along < 0 || along > 1) return null;

	const d1 = Math.hypot(hitX - from.x, hitY - from.y);
	const d2 = Math.hypot(to.x - hitX, to.y - hitY);
	if (d1 < 1e-9) return null;
	const incident = Math.abs(((hitX - from.x) * nx + (hitY - from.y) * ny) / d1);
	return {
		x: hitX,
		y: hitY,
		length: d1 + d2,
		cosTheta: Math.min(1, Math.max(0, incident))
	};
}

/**
 * ITU-R P.2040 平板反射系数，保留幅度和相位。
 *
 * `te` 对应垂直极化，`tm` 对应水平极化（当前二维平面模型中的近似）。
 */
const coefficientFieldCache = new Map<string, { te: Complex; tm: Complex }>();
export function reflectionCoefficients(
	wall: ReflectingWall,
	band: Band,
	cosTheta: number
): { te: Complex; tm: Complex } {
	const material = getMaterial(wall.material as WallMaterialId);
	if (!material.itu) {
		return { te: { re: 0, im: 0 }, tm: { re: 0, im: 0 } };
	}
	const bucket = Math.round(Math.min(1, Math.max(0, cosTheta)) * 40);
	const key = `${wall.material}:${band}:${bucket}`;
	const cached = coefficientFieldCache.get(key);
	if (cached) return cached;

	const frequencyGhz = BAND_FREQUENCY_GHZ[band];
	const { epsR, sigma } = ituEpsilon(material.itu, frequencyGhz);
	const { rTe, rTm } = slabTransmission(
		epsR,
		sigma,
		frequencyGhz,
		material.typicalThickness,
		bucket / 40
	);
	// Both coefficients are already expressed in the fixed V/H basis.
	const result = { te: rTe, tm: rTm };
	coefficientFieldCache.set(key, result);
	return result;
}

/** 平滑平板的反射 Jones 矩阵；TE/TM 不耦合，因此是对角矩阵。 */
export function reflectionJones(
	wall: ReflectingWall,
	band: Band,
	cosTheta: number
): JonesMatrix {
	const { te, tm } = reflectionCoefficients(wall, band, cosTheta);
	return diagonalJones(te, tm);
}

/**
 * 由材质系数算出的反射功率占入射功率的比例。
 */
const coefficientCache = new Map<string, number>();
export function reflectionPowerRatio(
	wall: ReflectingWall,
	band: Band,
	cosTheta: number
): number {
	const material = getMaterial(wall.material as WallMaterialId);
	if (!material.itu) return 0;
	const bucket = Math.round(Math.min(1, Math.max(0, cosTheta)) * 40);
	const key = `${wall.material}:${band}:${bucket}`;
	const cached = coefficientCache.get(key);
	if (cached !== undefined) return cached;

	const { te, tm } = reflectionCoefficients(wall, band, bucket / 40);
	const power = (te.re * te.re + te.im * te.im + tm.re * tm.re + tm.im * tm.im) / 2;
	const result = Math.min(1, Math.max(0, power));
	coefficientCache.set(key, result);
	return result;
}

/**
 * 到达 `to` 的全部反射，按强度降序排列，只保留 `minRatio` 以上的项。
 */
export function reflections(
	from: { x: number; y: number },
	to: { x: number; y: number },
	walls: readonly ReflectingWall[],
	band: Band,
	maxDistance = Infinity,
	minRatio = 1e-4,
	wallIndices?: readonly number[],
	candidateIndices?: readonly number[]
): Reflection[] {
	const out: Reflection[] = [];
	const midX = (from.x + to.x) / 2;
	const midY = (from.y + to.y) / 2;
	const count = candidateIndices ? candidateIndices.length : walls.length;

	for (let k = 0; k < count; k++) {
		const localIndex = candidateIndices ? candidateIndices[k]! : k;
		const wall = walls[localIndex];
		if (!wall) continue;
		// A long wall can reflect near either end, far from its centre.
		const dx = Math.max(0, Math.min(wall.ax, wall.bx) - midX, midX - Math.max(wall.ax, wall.bx));
		const dy = Math.max(0, Math.min(wall.ay, wall.by) - midY, midY - Math.max(wall.ay, wall.by));
		if (dx * dx + dy * dy > maxDistance * maxDistance) continue;

		const hit = specularReflection(from, to, wall);
		if (!hit) continue;
		const ratio = reflectionPowerRatio(wall, band, hit.cosTheta);
		// 镜面反射很弱但材质有漫散射时，仍要保留这条墙面路径给散射项使用。
		if (
			ratio <= minRatio &&
			getScatteringCoefficient(wall.material as WallMaterialId) <= 0
		) {
			continue;
		}
		out.push({
			...hit,
			powerRatio: ratio,
			wallIndex: wallIndices?.[localIndex] ?? localIndex,
			material: wall.material
		});
	}
	out.sort((a, b) => b.powerRatio - a.powerRatio);
	return out;
}

/**
 * 从接入点到达 `to` 的最强单次反射；没有时返回 null。
 */
export function bestReflection(
	from: { x: number; y: number },
	to: { x: number; y: number },
	walls: readonly ReflectingWall[],
	band: Band,
	maxDistance = Infinity
): Reflection | null {
	const all = reflections(from, to, walls, band, maxDistance);
	return all.length > 0 ? all[0]! : null;
}

/** 二次反射的墙对；第一个是靠近 AP 的反射面，第二个是靠近客户端的。 */
export interface ReflectionPair {
	first: number;
	second: number;
}

/** 二次反射路径的额外几何和功率。 */
export interface SecondOrderReflection extends Reflection {
	x2: number;
	y2: number;
	wallIndex2: number;
	material2: number;
	/** 第二次反射的入射角余弦。 */
	cosTheta2: number;
	/** 两次反射的功率比乘积。 */
	powerRatio2: number;
}

/**
 * 一次二次镜面反射：AP → 墙 first → 墙 second → 客户端。
 *
 * 镜像法：先把 AP 对 first 镜像，再对 second 镜像；从客户端反推两个反射点。
 * 只返回两段反射点都落在线段内的路径，墙损计算仍由调用方完成。
 */
export function secondOrderReflection(
	from: { x: number; y: number },
	to: { x: number; y: number },
	walls: readonly ReflectingWall[],
	pair: ReflectionPair,
	band: Band
): SecondOrderReflection | null {
	const wall1 = walls[pair.first];
	const wall2 = walls[pair.second];
	if (!wall1 || !wall2 || pair.first === pair.second) return null;

	const image1 = imageOf(from, wall1);
	if (!image1) return null;
	// 从 image1 经第二面墙到客户端，得到第二个反射点。
	const hit2 = specularReflection(image1, to, wall2);
	if (!hit2) return null;
	// 再从第一面墙反推第一个反射点。
	const hit1 = specularReflection(from, { x: hit2.x, y: hit2.y }, wall1);
	if (!hit1) return null;

	const r1 = reflectionPowerRatio(wall1, band, hit1.cosTheta);
	const r2 = reflectionPowerRatio(wall2, band, hit2.cosTheta);
	if (r1 <= 1e-4 || r2 <= 1e-4) return null;
	const length =
		Math.hypot(hit1.x - from.x, hit1.y - from.y) +
		Math.hypot(hit2.x - hit1.x, hit2.y - hit1.y) +
		Math.hypot(to.x - hit2.x, to.y - hit2.y);
	return {
		x: hit1.x,
		y: hit1.y,
		length,
		cosTheta: hit1.cosTheta,
		powerRatio: r1,
		wallIndex: pair.first,
		material: wall1.material,
		x2: hit2.x,
		y2: hit2.y,
		wallIndex2: pair.second,
		material2: wall2.material,
		cosTheta2: hit2.cosTheta,
		powerRatio2: r2
	};
}

/** 点关于墙所在直线的镜像点。 */
function imageOf(
	point: { x: number; y: number },
	wall: ReflectingWall
): { x: number; y: number } | null {
	const dx = wall.bx - wall.ax;
	const dy = wall.by - wall.ay;
	const lenSq = dx * dx + dy * dy;
	if (lenSq < 1e-9) return null;
	const len = Math.sqrt(lenSq);
	const nx = -dy / len;
	const ny = dx / len;
	const side = (point.x - wall.ax) * nx + (point.y - wall.ay) * ny;
	return { x: point.x - 2 * side * nx, y: point.y - 2 * side * ny };
}
