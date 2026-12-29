// 按国家/监管规则筛选可用频道

import type { Band, Channel, ChannelWidth, RegulatoryDomain } from './types.js';
import { CHANNELS_2_4GHZ } from './bands/band-2_4ghz.js';
import { CHANNELS_5GHZ } from './bands/band-5ghz.js';
import { CHANNELS_6GHZ } from './bands/band-6ghz.js';
import { channelsInterfere } from './overlap.js';
import { channelOccupancy } from './interference.js';

export interface AvailableChannelsOptions {
	includeDfs?: boolean;
}

// 获取某频段、FCC/ETSI 规则下可用的频道
export function getAvailableChannels(
	band: Band,
	domain: RegulatoryDomain,
	options?: AvailableChannelsOptions
): Channel[] {
	const includeDfs = options?.includeDfs ?? false;

	switch (band) {
		case '2.4ghz': {
			const maxChannel = domain === 'fcc' ? 11 : 13;
			return CHANNELS_2_4GHZ.filter((ch) => ch.number <= maxChannel);
		}
		case '5ghz': {
			const available = CHANNELS_5GHZ.filter(
				(ch) => (includeDfs || !ch.dfs) && (domain !== 'etsi' || ch.number !== 144)
			);
			// Bonded groups containing the excluded primary are unavailable too.
			if (domain !== 'etsi') return available;
			return available.map((ch) => {
				if (ch.number === 140) return { ...ch, maxWidth: 20 };
				if (ch.number === 132 || ch.number === 136) return { ...ch, maxWidth: 40 };
				return ch;
			});
		}
		case '6ghz': {
			if (domain !== 'etsi') return [...CHANNELS_6GHZ];
			return CHANNELS_6GHZ.filter((ch) => ch.number <= 93).map((ch) =>
				ch.number >= 65 ? { ...ch, maxWidth: 160 } : ch
			);
		}
	}
}

// 按实际信道分组中心判断是否重叠；40/80/160 MHz 不能再用主信道中心。
function planningChannelsOverlap(
	a: Channel,
	b: Channel,
	width: ChannelWidth,
	domain: RegulatoryDomain = 'fcc'
): boolean {
	if (a.band !== b.band) return false;
	// 2.4 GHz 20 MHz has the legacy “five channel numbers” rule; spectral
	// ranges that merely touch still interfere in the real channel plan.
	if (a.band === '2.4ghz' && width === 20) {
		return channelsInterfere(a, b, width, width);
	}
	const ocA = channelOccupancy(a.band, a.number, width, domain);
	const ocB = channelOccupancy(b.band, b.number, width, domain);
	if (!ocA || !ocB) return channelsInterfere(a, b, width, width);
	return ocA.lowMhz < ocB.highMhz && ocB.lowMhz < ocA.highMhz;
}

//  筛选互不重叠的频道
export function nonOverlappingChannels(
	channels: Channel[],
	width: ChannelWidth,
	domain: RegulatoryDomain = 'fcc'
): Channel[] {
	const chosen: Channel[] = [];
	for (const candidate of channels) {
		if (chosen.every((c) => !planningChannelsOverlap(c, candidate, width, domain))) {
			chosen.push(candidate);
		}
	}
	return chosen;
}

// 自动规划优先使用的无重叠频道
export function planningChannels(
	band: Band,
	domain: RegulatoryDomain,
	width: ChannelWidth,
	options?: AvailableChannelsOptions
): Channel[] {
	const available = getAvailableChannels(band, domain, options).filter(
		(channel) => channel.maxWidth >= width
	);
	if (band === '6ghz') available.sort((a, b) => Number(b.psc) - Number(a.psc));
	return nonOverlappingChannels(available, width, domain);
}

// 优先返回无重叠频道，再补充其它可用频道
export function planningCandidates(
	band: Band,
	domain: RegulatoryDomain,
	width: ChannelWidth,
	options?: AvailableChannelsOptions
): Channel[] {
	const available = getAvailableChannels(band, domain, options).filter(
		(channel) => channel.maxWidth >= width
	);
	const palette = planningChannels(band, domain, width, options);
	const inPalette = new Set(palette.map((ch) => ch.number));
	return [...palette, ...available.filter((ch) => !inPalette.has(ch.number))];
}
