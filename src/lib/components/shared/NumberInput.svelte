<script lang="ts">
	import { t } from '$state/i18n.svelte';
	let {
		value = $bindable(0),
		min = -Infinity,
		max = Infinity,
		step = 1,
		label = '',
		disabled = false,
		onchange = undefined
	}: {
		value?: number;
		min?: number;
		max?: number;
		step?: number;
		label?: string;
		disabled?: boolean;
		onchange?: (value: number) => void;
	} = $props();

	function clamp(n: number): number {
		return Math.min(max, Math.max(min, n));
	}

	function roundToStep(n: number): number {
		if (!Number.isFinite(n)) return n;
		const stepText = String(step);
		const decimals = stepText.includes('.') ? Math.min(3, stepText.split('.')[1]!.length) : 0;
		const factor = 10 ** decimals;
		return Math.round(n * factor) / factor;
	}

	function set(next: number): void {
		if (!Number.isFinite(next)) return;
		const rounded = clamp(roundToStep(next));
		if (rounded === value) return;
		value = rounded;
		onchange?.(rounded);
	}

	let draft = $state<string | null>(null);

	function commit(delta = 0): void {
		if (draft === null && delta === 0) return;
		const parsed = draft?.trim() ? Number(draft) : value;
		draft = null;
		set((Number.isFinite(parsed) ? parsed : value) + delta);
	}
</script>

<div class="number-input">
	{#if label}
		<span class="label">{label}</span>
	{/if}
	<div class="controls">
		<button
			class="step-btn"
			{disabled}
			onmousedown={(e) => e.preventDefault()}
			onclick={() => commit(-step)}
			aria-label={t('Decrease')}
		>
			<svg width="10" height="10" viewBox="0 0 16 16" fill="none" aria-hidden="true">
				<path d="M3 8h10" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
			</svg>
		</button>
		<input
			type="text"
			inputmode={step < 1 ? 'decimal' : 'numeric'}
			value={draft ?? value}
			{disabled}
			oninput={(e) => (draft = e.currentTarget.value)}
			onblur={() => commit()}
			onkeydown={(e) => {
				if (e.key === 'Enter') {
					e.preventDefault();
					commit();
				}
				if (e.key === 'Escape') draft = null;
			}}
		/>
		<button
			class="step-btn"
			{disabled}
			onmousedown={(e) => e.preventDefault()}
			onclick={() => commit(step)}
			aria-label={t('Increase')}
		>
			<svg width="10" height="10" viewBox="0 0 16 16" fill="none" aria-hidden="true">
				<path d="M8 3v10M3 8h10" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
			</svg>
		</button>
	</div>
</div>

<style>
	.number-input {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.label {
		font-family: var(--font-sans);
		font-size: var(--text-xs);
		color: var(--text-tertiary);
		text-transform: uppercase;
		letter-spacing: 0.05em;
	}

	.controls {
		display: flex;
		align-items: center;
		gap: 0;
		width: 100%;
	}

	.step-btn {
		width: 24px;
		height: 24px;
		display: flex;
		align-items: center;
		justify-content: center;
		background: var(--bg-surface);
		border: 1px solid var(--border-default);
		color: var(--text-secondary);
		cursor: pointer;
		padding: 0;
		flex-shrink: 0;
		transition: background var(--transition-fast);
	}

	.step-btn:first-child {
		border-radius: var(--radius-sm) 0 0 var(--radius-sm);
		border-right: none;
	}

	.step-btn:last-child {
		border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
		border-left: none;
	}

	.step-btn:hover:not(:disabled) {
		background: var(--bg-hover);
	}

	.step-btn:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	input {
		flex: 1;
		min-width: 0;
		height: 24px;
		background: var(--bg-surface);
		border: 1px solid var(--border-default);
		border-radius: 0;
		color: var(--text-primary);
		font-family: var(--font-mono);
		font-size: var(--text-sm);
		text-align: center;
		padding: 0 var(--space-1);
		outline: none;
		transition: border-color var(--transition-fast);
	}

	input:focus {
		border-color: var(--accent-primary);
	}

	input:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
</style>
