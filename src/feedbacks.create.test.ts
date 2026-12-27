/* eslint-disable @typescript-eslint/naming-convention -- option and variable ids are snake_case */
import { afterEach, beforeEach, describe, expect, test, vi, type MockedObject } from 'vitest';
import type { CompanionFeedbackBooleanEvent } from '@companion-module/base';
import { makeMockModule } from './__tests__/mock/module.js';
import { makeMockYT } from './__tests__/mock/youtube-api.js';
import { MockContext } from './__tests__/mock-context.js';
import type { StateMemory } from './cache.js';
import { Core, type ModuleBase } from './core.js';
import { listFeedbacks } from './feedbacks.js';
import { BroadcastLifecycle } from './lifecycle.js';
import { StreamHealth, StreamStatus, Visibility } from './types.js';
import type { YoutubeAPI } from './youtube.js';

const memory: StateMemory = {
	Broadcasts: {
		b1: {
			Id: 'b1',
			Name: 'B1',
			Status: BroadcastLifecycle.Ready,
			BoundStreamId: 's1',
			MonitorStreamEnabled: false,
			ScheduledStartTime: '2026-01-04T15:00:00.000Z',
			ActualStartTime: null,
			LiveChatId: '',
			LiveConcurrentViewers: '0',
			Description: '',
			Visibility: Visibility.Private,
		},
		b2: {
			Id: 'b2',
			Name: 'B2 (unbound)',
			Status: BroadcastLifecycle.Created,
			BoundStreamId: null,
			MonitorStreamEnabled: false,
			ScheduledStartTime: '2026-01-05T15:00:00.000Z',
			ActualStartTime: null,
			LiveChatId: '',
			LiveConcurrentViewers: '0',
			Description: '',
			Visibility: Visibility.Private,
		},
	},
	Streams: { s1: { Id: 's1', Health: StreamHealth.Good, Status: StreamStatus.Inactive } },
	UnfinishedBroadcasts: [],
};

function boolEvent(
	feedbackId: string,
	options: CompanionFeedbackBooleanEvent['options']
): CompanionFeedbackBooleanEvent {
	return { id: 'f', type: 'boolean', feedbackId, options, controlId: 'c' };
}

describe('Stream active / last action failed feedbacks', () => {
	let mockYT: MockedObject<YoutubeAPI>;
	let mockModule: MockedObject<ModuleBase>;
	let core: Core;
	const context = new MockContext();

	beforeEach(async () => {
		const copy = structuredClone(memory);
		mockYT = vi.mocked(makeMockYT(copy));
		mockModule = vi.mocked(makeMockModule());
		core = new Core(mockModule, mockYT, 100000, 10);
		await core.init();
	});

	afterEach(() => {
		core.destroy();
	});

	test('stream active follows the cached stream status', async () => {
		const feedbacks = listFeedbacks({ broadcasts: core.Cache.Broadcasts, unfinishedCount: 0, core });
		const check = async (id: string): Promise<boolean> =>
			feedbacks.broadcast_bound_stream_active.callback(
				boolEvent('broadcast_bound_stream_active', { broadcast_id_is_text: true, broadcast_id_text: id }),
				context
			);

		expect(await check('b1')).toBe(false);
		core.Cache.Streams.s1.Status = StreamStatus.Active;
		expect(await check('b1')).toBe(true);
		expect(await check('b2')).toBe(false);
		expect(await check('nope')).toBe(false);
	});

	test('last action failed follows last_result', () => {
		const feedbacks = listFeedbacks({ broadcasts: core.Cache.Broadcasts, unfinishedCount: 0, core });
		const check = (): boolean =>
			feedbacks.last_action_failed.callback(boolEvent('last_action_failed', {}), context) as boolean;

		expect(check()).toBe(false);
		core.LastResult = { last_result: 'ok' };
		expect(check()).toBe(false);
		core.LastResult = { last_result: 'error' };
		expect(check()).toBe(true);
	});

	test('both are boolean feedbacks (usable as trigger conditions)', () => {
		const feedbacks = listFeedbacks({ broadcasts: {}, unfinishedCount: 0, core: null });
		expect(feedbacks.broadcast_bound_stream_active.type).toBe('boolean');
		expect(feedbacks.last_action_failed.type).toBe('boolean');
	});
});
