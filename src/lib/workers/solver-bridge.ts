/**
 * 主线程和信道分配求解器 Worker 之间的桥接。
 *
 * 求解在 Worker 里跑，主线程这边把图发过去、等结果。Worker 只能传结构化克隆的数据，
 * `Map` 传不了，所以结果里的 assignment 用数组传输，收到后再转成 `Map`。
 */
import type { SolverResult, ComparisonResult } from '@aetherax/solver';

type Algorithm = 'greedy' | 'dsatur' | 'welsh-powell' | 'backtracking';

interface SerializedGraph {
	nodes: string[];
	edges: [string, string[]][];
}

interface SerializedSolverResult {
	assignment: [string, number][];
	colorCount: number;
	conflicts: [string, string][];
	timeMs: number;
}

function deserializeResult(data: SerializedSolverResult): SolverResult {
	return {
		...data,
		assignment: new Map(data.assignment)
	};
}

export class SolverBridge {
	private worker: Worker | null = null;
	private nextRequestId = 1;
	private activeRequestId: number | null = null;
	private expectedType: 'result' | 'comparison' | null = null;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	private pendingResolve: ((value: any) => void) | null = null;
	private pendingReject: ((reason: unknown) => void) | null = null;

	private clearPending(): void {
		this.activeRequestId = null;
		this.expectedType = null;
		this.pendingResolve = null;
		this.pendingReject = null;
	}

	private getWorker(): Worker {
		if (!this.worker) {
			this.worker = new Worker(
				new URL('../../../packages/solver/src/worker.ts', import.meta.url),
				{ type: 'module' }
			);
			this.worker.onmessage = (event) => {
				const { data } = event;
				// 丢弃已被新请求覆盖的过期回复，避免乱序或 solve/compare 类型错配。
				if (this.activeRequestId === null || data.requestId !== this.activeRequestId) {
					return;
				}
				const resolve = this.pendingResolve;
				const reject = this.pendingReject;
				const expected = this.expectedType;
				this.clearPending();

				if (data.type === 'error') {
					reject?.(new Error(data.error ?? 'Solver worker failed'));
					return;
				}
				if (data.type === 'result' && expected === 'result' && resolve) {
					resolve(deserializeResult(data.data));
				} else if (data.type === 'comparison' && expected === 'comparison' && resolve) {
					const results: ComparisonResult = {
						results: data.data.results.map((r: SerializedSolverResult & { algorithm: string }) => ({
							...deserializeResult(r),
							algorithm: r.algorithm
						}))
					};
					resolve(results);
				} else {
					reject?.(new Error(`Unexpected solver reply type: ${String(data.type)}`));
				}
			};
			this.worker.onerror = (err) => {
				const reject = this.pendingReject;
				this.clearPending();
				this.worker?.terminate();
				this.worker = null;
				reject?.(err);
			};
			this.worker.onmessageerror = () => {
				const reject = this.pendingReject;
				this.clearPending();
				reject?.(new Error('Solver worker message could not be deserialized'));
			};
		}
		return this.worker;
	}

	solve(
		graph: SerializedGraph,
		options: {
			algorithm: Algorithm;
			availableColors: number[];
			fixedAssignments?: [string, number][];
			timeout?: number;
		}
	): Promise<SolverResult> {
		return new Promise((resolve, reject) => {
			if (this.pendingReject) {
				this.pendingReject(new Error('Superseded by new request'));
			}
			const requestId = this.nextRequestId++;
			this.activeRequestId = requestId;
			this.expectedType = 'result';
			this.pendingResolve = resolve;
			this.pendingReject = reject;
			try {
				this.getWorker().postMessage({ type: 'solve', requestId, graph, options });
			} catch (err) {
				this.clearPending();
				reject(err);
			}
		});
	}

	compare(
		graph: SerializedGraph,
		options: {
			availableColors: number[];
			fixedAssignments?: [string, number][];
			timeout?: number;
		}
	): Promise<ComparisonResult> {
		return new Promise((resolve, reject) => {
			if (this.pendingReject) {
				this.pendingReject(new Error('Superseded by new request'));
			}
			const requestId = this.nextRequestId++;
			this.activeRequestId = requestId;
			this.expectedType = 'comparison';
			this.pendingResolve = resolve;
			this.pendingReject = reject;
			try {
				this.getWorker().postMessage({ type: 'compare', requestId, graph, options });
			} catch (err) {
				this.clearPending();
				reject(err);
			}
		});
	}

	terminate(): void {
		const reject = this.pendingReject;
		this.clearPending();
		this.worker?.terminate();
		this.worker = null;
		reject?.(new Error('Solver worker terminated'));
	}
}
