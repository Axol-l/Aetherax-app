<script lang="ts">
	import Button from '$components/shared/Button.svelte';
	import { fade, fly } from 'svelte/transition';
	import { motionDuration } from '$lib/motion.js';
	
	import { clearHistory } from '$state/history.svelte';
	import { clearSavedState } from '$state/persistence.svelte';
	import { resetFloors } from '$state/floor-state.svelte';
	import { t } from '$state/i18n.svelte';
	import { floorplanState } from '$state/floorplan-state.svelte.js';
	import { projectMeta, resetProjectSettings } from '$state/project-meta.svelte.js';
	import { floorCoverage, optimizerState, resetRunHistory } from '$state/optimizer-state.svelte.js';
	import { apState, resetApNumbering } from '$state/ap-state.svelte.js';
	import { canvasState, clearSelection } from '$state/canvas.svelte.js';
	import { resetSolverState } from '$state/solver.svelte.js';
	import { cancelOptimizer } from '$state/optimizer.svelte.js';

	let {
		open = $bindable(false),
		onconfirm
	}: {
		open: boolean;
		onconfirm?: () => void;
	} = $props();

	let projectName = $state('Untitled Project');

	function handleConfirm() {
		if (optimizerState.isRunning) cancelOptimizer();
		floorCoverage.clear();
		clearSelection();
		canvasState.hoveredApId = null;
		canvasState.reviewHighlight = null;
		resetSolverState();
		resetApNumbering();
		projectMeta.name = projectName;
		apState.band = '5ghz';
		apState.channelWidth = 20;
		apState.regulatoryDomain = 'fcc';
		apState.aps = [];
		floorplanState.importNotice = null;
		projectMeta.ispSpeed = 0;
		projectMeta.targetThroughput = 25;
		// 规划参数一次性归位。以前这里手抄了六个字段，漏掉的（覆盖率下限、传播环境、
		// 客户端高度）会从上个工程跟过来；默认值只在 `project-settings.ts` 里写一份。
		resetProjectSettings();
		// 上一次运行的标记属于上一个工程；留着它，新工程一打开就会误报“设置已改”。
		resetRunHistory();
		// 重跑次数不属于工程文档，新建工程也回到默认，免得跟着上一次会话走。
		Object.assign(optimizerState, {
			restarts: 1, coverage: 0, interference: 0, contention: 0, interferenceMeasured: false,
			interferenceKnown: true, score: 0, progress: 0, error: null, status: ''
		});

		resetFloors();
		clearHistory();
		void clearSavedState();

		open = false;
		onconfirm?.();
	}

	function handleCancel() {
		open = false;
	}

	function handleOverlayClick(e: MouseEvent) {
		if (e.target === e.currentTarget) {
			open = false;
		}
	}

	function handleKeyDown(e: KeyboardEvent) {
		if (!open) return;
		if (e.key === 'Escape') {
			e.preventDefault();
			open = false;
		} else if (e.key === 'Enter') {
			const active = document.activeElement;
			if (active instanceof HTMLButtonElement || active instanceof HTMLInputElement) return;
			e.preventDefault();
			handleConfirm();
		}
	}

	$effect(() => {
		if (open) {
			projectName = 'Untitled Project';
		}
	});
</script>

<svelte:window onkeydown={handleKeyDown} />

{#if open}
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions a11y_interactive_supports_focus -->
	<div
		class="overlay"
		role="dialog"
		aria-modal="true"
		aria-label={t('New Project')}
		onclick={handleOverlayClick}
		transition:fade={{ duration: motionDuration(120) }}
	>
		<form
			class="dialog"
			onsubmit={(e) => { e.preventDefault(); handleConfirm(); }}
			transition:fly={{ y: 8, duration: motionDuration(160), opacity: 0 }}
		>
			<h2 class="heading">{t('New Project')}</h2>
			<p class="warning">{t('This will clear the current layout.')}</p>

			<label class="field">
				<span class="field-label">{t('Project name')}</span>
				<input
					type="text"
					class="field-input"
					bind:value={projectName}
					placeholder={t('Untitled Project')}
				/>
			</label>

			<div class="actions">
				<Button variant="ghost" onclick={handleCancel}>{t('Cancel')}</Button>
				<button class="submit-btn" type="submit">{t('Create')}</button>
			</div>
		</form>
	</div>
{/if}

<style>
	.overlay {
		position: fixed;
		inset: 0;
		background: rgba(var(--bg-primary-rgb, 10, 12, 16), 0.8);
		display: flex;
		align-items: center;
		justify-content: center;
		z-index: 9999;
	}

	.dialog {
		background: var(--bg-surface);
		border: 1px solid var(--border-default);
		border-radius: var(--radius-lg, 8px);
		padding: var(--space-5, 20px);
		max-width: 400px;
		width: 90%;
		display: flex;
		flex-direction: column;
		gap: var(--space-3, 12px);
	}

	.heading {
		margin: 0;
		font-family: var(--font-sans);
		font-size: var(--text-lg, 18px);
		font-weight: 600;
		color: var(--text-primary);
	}

	.warning {
		margin: 0;
		font-size: var(--text-sm);
		color: var(--text-tertiary);
	}

	.field {
		display: flex;
		flex-direction: column;
		gap: var(--space-1, 4px);
	}

	.field-label {
		font-size: var(--text-sm);
		color: var(--text-secondary);
	}

	.field-input {
		background: var(--bg-primary);
		color: var(--text-primary);
		border: 1px solid var(--border-default);
		border-radius: var(--radius-md);
		padding: var(--space-1) var(--space-2);
		font-family: var(--font-sans);
		font-size: var(--text-sm);
		height: 32px;
	}

	.field-input:focus {
		outline: none;
		border-color: var(--accent-primary);
	}

	.actions {
		display: flex;
		justify-content: flex-end;
		gap: var(--space-2, 8px);
		margin-top: var(--space-2, 8px);
	}

	.submit-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		height: 32px;
		padding: 0 14px;
		background: var(--accent-primary);
		color: var(--bg-primary);
		border: 1px solid var(--accent-primary);
		border-radius: var(--radius-md);
		font-family: var(--font-sans);
		font-size: var(--text-base);
		font-weight: 500;
		cursor: pointer;
		transition: all var(--transition-fast);
		white-space: nowrap;
		line-height: 1;
	}

	.submit-btn:hover {
		background: color-mix(in srgb, var(--accent-primary) 85%, white);
		border-color: color-mix(in srgb, var(--accent-primary) 85%, white);
	}

	.submit-btn:focus-visible {
		outline: 2px solid var(--accent-primary);
		outline-offset: 1px;
	}
</style>
