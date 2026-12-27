/* eslint-disable @typescript-eslint/naming-convention -- option ids don't follow conventions */
import { afterEach, beforeEach, describe, expect, test, vi, type MockedObject } from 'vitest';
import type { CompanionActionEvent, CompanionOptionValues } from '@companion-module/base';
import { makeMockModule } from './__tests__/mock/module.js';
import { makeMockYT } from './__tests__/mock/youtube-api.js';
import { MockContext } from './__tests__/mock-context.js';
import { ActionId, listActions } from './actions.js';
import type { Broadcast, StateMemory } from './cache.js';
import { Core, type ModuleBase } from './core.js';
import { BroadcastLifecycle } from './lifecycle.js';
import { StreamHealth, StreamStatus, Visibility, type StreamDetails } from './types.js';
import type { YoutubeAPI } from './youtube.js';

const stream: StreamDetails = { Id: 'sNew', Title: 'S', StreamKey: 'k', IngestUrl: 'rtmp://x', Status: 'ready' };

const created: Broadcast = {
	Id: 'bNew',
	Name: 'T',
	Status: BroadcastLifecycle.Created,
	BoundStreamId: null,
	MonitorStreamEnabled: false,
	ScheduledStartTime: '2026-01-04T15:00:00.000Z',
	ActualStartTime: null,
	LiveChatId: '',
	LiveConcurrentViewers: 'n/a',
	Description: '',
	Visibility: Visibility.Private,
};

function event(actionId: string, options: CompanionOptionValues): CompanionActionEvent {
	return { surfaceId: 's', id: 'a', controlId: 'c', actionId, options };
}

describe('Create/bind/delete actions', () => {
	let memory: StateMemory;
	let mockYT: MockedObject<YoutubeAPI>;
	let mockModule: MockedObject<ModuleBase>;
	let core: Core;
	let actions: ReturnType<typeof listActions>;
	const context = new MockContext();

	beforeEach(async () => {
		memory = { Broadcasts: {}, Streams: {}, UnfinishedBroadcasts: [] };
		mockYT = vi.mocked(makeMockYT(memory));
		mockModule = vi.mocked(makeMockModule());
		core = new Core(mockModule, mockYT, 100000, 10);
		await core.init();
		actions = listActions({ broadcasts: core.Cache.Broadcasts, unfinishedCount: 0, core });
		vi.clearAllMocks();
	});

	afterEach(() => {
		core.destroy();
		vi.useRealTimers();
	});

	test('all actions are declared', () => {
		for (const id of [
			ActionId.CreateStream,
			ActionId.GetStream,
			ActionId.CreateBroadcast,
			ActionId.BindBroadcast,
			ActionId.WaitForStreamActive,
			ActionId.DeleteBroadcast,
			ActionId.DeleteStream,
		]) {
			expect(actions).toHaveProperty(id);
		}
	});

	test('create broadcast defaults: private, auto start/stop on, monitor off, start shortly after now', async () => {
		vi.useFakeTimers({ now: new Date('2026-01-04T14:00:00.000Z'), toFake: ['Date'] });
		mockYT.createBroadcast.mockResolvedValue(created);

		const defaults = Object.fromEntries(
			actions.create_broadcast.options.map((o) => [o.id, 'default' in o ? o.default : undefined])
		);
		await actions.create_broadcast.callback(event(ActionId.CreateBroadcast, defaults), context);

		expect(mockYT.createBroadcast).toHaveBeenCalledWith(
			expect.objectContaining({
				visibility: 'private',
				enableAutoStart: true,
				enableAutoStop: true,
				enableMonitorStream: false,
				madeForKids: false,
				scheduledStartTime: '2026-01-04T14:00:10.000Z',
				scheduledEndTime: undefined,
				latencyPreference: 'normal',
			})
		);
	});

	test('create broadcast passes explicit times through as ISO', async () => {
		mockYT.createBroadcast.mockResolvedValue(created);
		const defaults = Object.fromEntries(
			actions.create_broadcast.options.map((o) => [o.id, 'default' in o ? o.default : undefined])
		);
		await actions.create_broadcast.callback(
			event(ActionId.CreateBroadcast, {
				...defaults,
				scheduled_start: '2026-01-04T10:00:00-06:00',
				scheduled_end: '2026-01-04T11:30:00-06:00',
			}),
			context
		);
		expect(mockYT.createBroadcast).toHaveBeenCalledWith(
			expect.objectContaining({
				scheduledStartTime: '2026-01-04T16:00:00.000Z',
				scheduledEndTime: '2026-01-04T17:30:00.000Z',
			})
		);
	});

	test.each([
		[{ scheduled_start: 'next sunday-ish' }, 'not a valid date'],
		[{ title: '   ' }, 'title'],
		[{ title: 'x'.repeat(101) }, 'title'],
		[{ visibility: 'secret' }, 'visibility'],
		[{ latency: 'warp' }, 'latency'],
	])('create broadcast rejects bad input %j', async (bad, message) => {
		const defaults = Object.fromEntries(
			actions.create_broadcast.options.map((o) => [o.id, 'default' in o ? o.default : undefined])
		);
		await expect(
			actions.create_broadcast.callback(event(ActionId.CreateBroadcast, { ...defaults, ...bad }), context)
		).rejects.toThrow(message);
		expect(mockYT.createBroadcast).not.toHaveBeenCalled();
	});

	test('create stream', async () => {
		mockYT.createStream.mockResolvedValue(stream);
		await actions.create_stream.callback(
			event(ActionId.CreateStream, {
				title: 'My stream',
				ingestion_type: 'rtmp',
				resolution: 'variable',
				frame_rate: 'variable',
				reusable: true,
			}),
			context
		);
		expect(mockYT.createStream).toHaveBeenCalledWith({
			title: 'My stream',
			ingestionType: 'rtmp',
			resolution: 'variable',
			frameRate: 'variable',
			isReusable: true,
		});
	});

	test('bind broadcast by ID text, with retries clamped', async () => {
		core.Cache.Broadcasts.bNew = { ...created };
		mockYT.bindBroadcast.mockResolvedValue(undefined);
		await actions.bind_broadcast.callback(
			event(ActionId.BindBroadcast, {
				broadcast_id_is_text: true,
				broadcast_id_text: 'bNew',
				stream_id: 'sNew',
				retries: 99,
			}),
			context
		);
		expect(mockYT.bindBroadcast).toHaveBeenCalledWith('bNew', 'sNew');
	});

	test('bind broadcast with an empty stream ID fails without calling YouTube', async () => {
		core.Cache.Broadcasts.bNew = { ...created };
		await expect(
			actions.bind_broadcast.callback(
				event(ActionId.BindBroadcast, { broadcast_id_is_text: true, broadcast_id_text: 'bNew', stream_id: '  ' }),
				context
			)
		).rejects.toThrow('stream ID is empty');
		expect(mockYT.bindBroadcast).not.toHaveBeenCalled();
	});

	test('bind: the broadcast selector defaults to text mode', () => {
		const checkbox = actions.bind_broadcast.options.find((o) => o.id === 'broadcast_id_is_text');
		expect(checkbox).toMatchObject({ default: true });
	});

	test('delete actions require the confirmation checkbox', async () => {
		core.Cache.Broadcasts.bNew = { ...created };
		await expect(
			actions.delete_broadcast.callback(
				event(ActionId.DeleteBroadcast, { broadcast_id_is_text: true, broadcast_id_text: 'bNew', confirm: false }),
				context
			)
		).rejects.toThrow('confirmation');
		await expect(
			actions.delete_stream.callback(event(ActionId.DeleteStream, { stream_id: 'sNew', confirm: false }), context)
		).rejects.toThrow('confirmation');
		expect(mockYT.deleteBroadcast).not.toHaveBeenCalled();
		expect(mockYT.deleteStream).not.toHaveBeenCalled();
	});

	test('delete stream when confirmed', async () => {
		core.Cache.Streams.sNew = { Id: 'sNew', Health: StreamHealth.Good, Status: StreamStatus.Ready };
		await actions.delete_stream.callback(event(ActionId.DeleteStream, { stream_id: 'sNew', confirm: true }), context);
		expect(mockYT.deleteStream).toHaveBeenCalledWith('sNew');
	});

	test('wait for stream: converts seconds to ms and times out', async () => {
		mockYT.getStream.mockResolvedValue({ ...stream, Status: 'ready' });
		await expect(
			actions.wait_for_stream_active.callback(
				event(ActionId.WaitForStreamActive, { stream_id: 'sNew', timeout: 0.03, poll: 0.01 }),
				context
			)
		).rejects.toThrow('Timed out');
	});

	test('get stream by title', async () => {
		mockYT.listStreams.mockResolvedValue([stream]);
		await actions.get_stream.callback(
			event(ActionId.GetStream, { stream_id: '', stream_title: 'S', retries: 0 }),
			context
		);
		expect(mockModule.setActionResult).toHaveBeenCalledWith(expect.objectContaining({ last_stream_key: 'k' }));
	});
});
