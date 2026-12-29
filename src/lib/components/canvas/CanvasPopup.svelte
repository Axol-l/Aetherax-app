<script lang="ts">
	import type { Snippet } from 'svelte';

	let {
		x,
		y,
		maxY = typeof window !== 'undefined' ? window.innerHeight : 800,
		minWidth = 150,
		maxWidth = 220,
		onclose,
		children
	}: {
		x: number;
		y: number;
		maxY?: number;
		minWidth?: number;
		maxWidth?: number;
		onclose: () => void;
		children: Snippet;
	} = $props();

	let popupEl = $state<HTMLDivElement>();
	let posX = $state(8);
	let posY = $state(8);
	let visible = $state(false);

	// Render invisible first, measure, position, then show (no flicker).
	// React to prop changes (x, y, maxY, maxWidth) when the popup stays mounted for a new click.
	$effect(() => {
		const targetX = x;
		const targetY = y;
		const targetMaxY = maxY;
		const targetMaxWidth = maxWidth;
		const el = popupEl;
		const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;

		posX = Math.max(8, Math.min(targetX, vw - targetMaxWidth - 8));
		posY = Math.max(8, targetY);
		visible = false;

		if (!el) return;
		let rafId = 0;

		const adjustPosition = () => {
			rafId = 0;
			const curVw = typeof window !== 'undefined' ? window.innerWidth : 1280;
			const rect = el.getBoundingClientRect();
			let nextX = Math.max(8, Math.min(targetX, curVw - targetMaxWidth - 8));
			let nextY = Math.max(8, targetY);
			if (nextX + rect.width > curVw - 8) nextX = Math.max(8, curVw - rect.width - 8);
			if (nextY + rect.height > targetMaxY) nextY = Math.max(8, targetMaxY - rect.height);
			if (nextX !== posX) posX = nextX;
			if (nextY !== posY) posY = nextY;
			visible = true;
		};

		const scheduleAdjust = () => {
			if (rafId) cancelAnimationFrame(rafId);
			rafId = requestAnimationFrame(adjustPosition);
		};

		scheduleAdjust();

		const observer = new MutationObserver(scheduleAdjust);
		observer.observe(el, { childList: true, subtree: true });
		return () => {
			if (rafId) cancelAnimationFrame(rafId);
			observer.disconnect();
		};
	});

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			e.stopPropagation();
			onclose();
		}
	}
</script>

<svelte:window onkeydown={handleKeydown} />

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="popup-backdrop" onclick={onclose} oncontextmenu={(e) => { e.preventDefault(); onclose(); }}>
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div
		class="popup"
		bind:this={popupEl}
		style="left: {posX}px; top: {posY}px; min-width: {minWidth}px; max-width: {maxWidth}px; visibility: {visible ? 'visible' : 'hidden'}"
		onclick={(e) => e.stopPropagation()}
	>
		{@render children()}
	</div>
</div>

<style>
	.popup-backdrop {
		position: fixed;
		inset: 0;
		z-index: 50;
	}

	.popup {
		position: absolute;
		z-index: 51;
		max-height: 420px;
		background: var(--bg-secondary);
		border: 1px solid var(--border-default);
		border-radius: var(--radius-lg);
		box-shadow: var(--shadow-lg);
		padding: var(--space-1);
		display: flex;
		flex-direction: column;
		gap: 1px;
		overflow: hidden;
	}

	@media (max-width: 768px) {
		.popup {
			position: fixed;
			left: 0 !important;
			right: 0;
			bottom: 0;
			top: auto !important;
			max-width: 100% !important;
			max-height: 60vh;
			border-radius: var(--radius-lg) var(--radius-lg) 0 0;
		}
	}
</style>
