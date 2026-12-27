/* eslint-disable @typescript-eslint/naming-convention -- action result variable ids are snake_case */
import { afterEach, beforeEach, describe, expect, test, vi, type MockedObject } from 'vitest';
import { makeMockModule } from './__tests__/mock/module.js';
import { makeMockYT } from './__tests__/mock/youtube-api.js';
import type { Broadcast, StateMemory } from './cache.js';
import { Core, type ModuleBase } from './core.js';
import { BroadcastLifecycle } from './lifecycle.js';
import {
	type CreateBroadcastOptions,
	IngestionType,
	LatencyPreference,
	StreamHealth,
	StreamStatus,
	type StreamDetails,
	Visibility,
} from './types.js';
import type { YoutubeAPI } from './youtube.js';

const stream: StreamDetails = {
	Id: 'sNew',
	Title: 'Companion stream',
	StreamKey: 'secret-key',
	IngestUrl: 'rtmp://example/live2',
	Status: 'ready',
};

const broadcastOptions: CreateBroadcastOptions = {
	title: 'T',
	description: '',
	scheduledStartTime: '2026-01-04T15:00:00.000Z',
	visibility: Visibility.Private,
	madeForKids: false,
	enableAutoStart: true,
	enableAutoStop: true,
	enableMonitorStream: false,
	enableDvr: true,
	enableEmbed: true,
	recordFromStart: true,
	enableClosedCaptions: false,
	latencyPreference: LatencyPreference.Normal,
};

function makeBroadcast(id: string, status = BroadcastLifecycle.Created, start = '2026-01-04T15:00:00.000Z'): Broadcast {
	return {
		Id: id,
		Name: id,
		Status: status,
		BoundStreamId: null,
		MonitorStreamEnabled: false,
		ScheduledStartTime: start,
		ActualStartTime: null,
		LiveChatId: '',
		LiveConcurrentViewers: 'n/a',
		Description: '',
		Visibility: Visibility.Private,
	};
}

describe('Creating, binding and deleting', () => {
	let memory: StateMemory;
	let mockYT: MockedObject<YoutubeAPI>;
	let mockModule: MockedObject<ModuleBase>;
	let core: Core;

	beforeEach(async () => {
		memory = { Broadcasts: {}, Streams: {}, UnfinishedBroadcasts: [] };
		mockYT = vi.mocked(makeMockYT(memory));
		mockModule = vi.mocked(makeMockModule());
		core = new Core(mockModule, mockYT, 100000, 10);
		await core.init();
		vi.clearAllMocks();
	});

	afterEach(() => {
		core.destroy();
	});

	const lastCallResult = (): Record<string, string | undefined> =>
		Object.assign({}, ...mockModule.setActionResult.mock.calls.map((c) => c[0]));

	test('create stream publishes id, key and URL', async () => {
		mockYT.createStream.mockResolvedValue(stream);
		await core.createStream({
			title: 'x',
			ingestionType: IngestionType.RTMP,
			resolution: 'variable',
			frameRate: 'variable',
			isReusable: true,
		});

		expect(lastCallResult()).toMatchObject({
			last_result: 'ok',
			last_stream_id: 'sNew',
			last_stream_key: 'secret-key',
			last_ingest_url: 'rtmp://example/live2',
		});
	});

	test('failure sets error variables, never logs the key, and rethrows', async () => {
		mockYT.createStream.mockRejectedValue(
			Object.assign(new Error('boom'), {
				response: { status: 403, data: { error: { errors: [{ reason: 'quotaExceeded' }] } } },
			})
		);
		await expect(
			core.createStream({
				title: 'x',
				ingestionType: IngestionType.RTMP,
				resolution: 'variable',
				frameRate: 'variable',
				isReusable: true,
			})
		).rejects.toThrow('boom');

		const result = lastCallResult();
		expect(result.last_result).toBe('error');
		expect(result.last_error).toContain('quota');
		expect(result.last_error_action).toBe('Create stream');
		expect(JSON.stringify(mockModule.log.mock.calls)).not.toContain('secret-key');
	});

	test('auth failure is reported on the connection status', async () => {
		mockYT.createStream.mockRejectedValue(new Error('invalid_grant'));
		await expect(
			core.createStream({
				title: 'x',
				ingestionType: IngestionType.RTMP,
				resolution: 'variable',
				frameRate: 'variable',
				isReusable: true,
			})
		).rejects.toThrow();
		expect(mockModule.reportAuthFailure).toHaveBeenCalledTimes(1);
	});

	test('an error is cleared by the next action', async () => {
		mockYT.getStream.mockRejectedValueOnce(new Error('no such stream: x')).mockResolvedValue(stream);
		await expect(core.getStream({ id: 'x' })).rejects.toThrow();
		mockModule.setActionResult.mockClear();
		await core.getStream({ id: 'sNew' });
		expect(lastCallResult()).toMatchObject({ last_result: 'ok', last_error: '' });
	});

	test('get stream by title: exact match, none, and ambiguous', async () => {
		mockYT.listStreams.mockResolvedValue([stream, { ...stream, Id: 'other', Title: 'Other' }]);
		await core.getStream({ title: 'Companion stream' });
		expect(lastCallResult().last_stream_id).toBe('sNew');

		await expect(core.getStream({ title: 'missing' })).rejects.toThrow('no such stream');

		mockYT.listStreams.mockResolvedValue([stream, { ...stream, Id: 'dup' }]);
		await expect(core.getStream({ title: 'Companion stream' })).rejects.toThrow('use the stream ID');
	});

	test('get stream needs an ID or a title', async () => {
		await expect(core.getStream({})).rejects.toThrow('Specify');
	});

	test('get stream retries transient errors only as many times as asked', async () => {
		mockYT.getStream.mockRejectedValue(Object.assign(new Error('x'), { response: { status: 503 } }));
		vi.useFakeTimers();
		try {
			const promise = core.getStream({ id: 'sNew' }, 1);
			promise.catch(() => undefined);
			await vi.advanceTimersByTimeAsync(5000);
			await expect(promise).rejects.toThrow();
		} finally {
			vi.useRealTimers();
		}
		expect(mockYT.getStream).toHaveBeenCalledTimes(2);
	});

	test('create broadcast is added to the cache, sorted, and does not retry', async () => {
		memory.Broadcasts.late = makeBroadcast('late', BroadcastLifecycle.Ready, '2030-01-01T00:00:00.000Z');
		core.Cache.Broadcasts.late = memory.Broadcasts.late;
		core.Cache.UnfinishedBroadcasts = [memory.Broadcasts.late];

		mockYT.createBroadcast.mockResolvedValue(makeBroadcast('bNew'));
		await core.createBroadcast(broadcastOptions);

		expect(core.Cache.Broadcasts.bNew).toBeDefined();
		expect(core.Cache.UnfinishedBroadcasts.map((b) => b.Id)).toStrictEqual(['bNew', 'late']);
		expect(mockModule.reloadAll).toHaveBeenCalled();
		expect(lastCallResult().last_broadcast_id).toBe('bNew');

		mockYT.createBroadcast.mockRejectedValue(Object.assign(new Error('x'), { response: { status: 503 } }));
		await expect(core.createBroadcast(broadcastOptions)).rejects.toThrow();
		expect(mockYT.createBroadcast).toHaveBeenCalledTimes(2);
	});

	test('bind updates the cache and republishes definitions', async () => {
		core.Cache.Broadcasts.bNew = makeBroadcast('bNew');
		core.Cache.UnfinishedBroadcasts = [core.Cache.Broadcasts.bNew];
		mockYT.listBoundStreams.mockResolvedValue({
			sNew: { Id: 'sNew', Health: StreamHealth.NoData, Status: StreamStatus.Ready },
		});

		await core.bindBroadcast('bNew', 'sNew');

		expect(mockYT.bindBroadcast).toHaveBeenCalledWith('bNew', 'sNew');
		expect(core.Cache.Broadcasts.bNew.BoundStreamId).toBe('sNew');
		expect(core.Cache.Streams.sNew.Status).toBe(StreamStatus.Ready);
		expect(mockModule.reloadAll).toHaveBeenCalled();
	});

	test('failed bind leaves the cache untouched and reports the error', async () => {
		core.Cache.Broadcasts.bNew = makeBroadcast('bNew');
		mockYT.bindBroadcast.mockRejectedValue(new Error('no such stream: sNew'));
		await expect(core.bindBroadcast('bNew', 'sNew')).rejects.toThrow();
		expect(core.Cache.Broadcasts.bNew.BoundStreamId).toBeNull();
		expect(lastCallResult()).toMatchObject({ last_result: 'error', last_error_action: 'Bind broadcast to stream' });
	});

	test('wait for stream active succeeds once the stream is active', async () => {
		mockYT.getStream
			.mockResolvedValueOnce({ ...stream, Status: 'ready' })
			.mockResolvedValueOnce({ ...stream, Status: 'active' });
		await core.waitForStreamActive('sNew', 5000, 5);
		expect(mockYT.getStream).toHaveBeenCalledTimes(2);
		expect(lastCallResult().last_result).toBe('ok');
	});

	test('wait for stream active times out with an error', async () => {
		mockYT.getStream.mockResolvedValue({ ...stream, Status: 'ready' });
		await expect(core.waitForStreamActive('sNew', 30, 10)).rejects.toThrow('Timed out');
		expect(lastCallResult()).toMatchObject({ last_result: 'error', last_error_action: 'Wait for stream active' });
	});

	test('delete broadcast refuses live and testing broadcasts', async () => {
		for (const status of [BroadcastLifecycle.Live, BroadcastLifecycle.Testing, BroadcastLifecycle.LiveStarting]) {
			memory.Broadcasts.bX = makeBroadcast('bX', status);
			core.Cache.Broadcasts.bX = memory.Broadcasts.bX;
			await expect(core.deleteBroadcast('bX')).rejects.toThrow('Refusing');
		}
		expect(mockYT.deleteBroadcast).not.toHaveBeenCalled();
	});

	test('delete broadcast removes it from the cache', async () => {
		memory.Broadcasts.bX = makeBroadcast('bX', BroadcastLifecycle.Ready);
		core.Cache.Broadcasts.bX = memory.Broadcasts.bX;
		core.Cache.UnfinishedBroadcasts = [memory.Broadcasts.bX];
		await core.deleteBroadcast('bX');
		expect(mockYT.deleteBroadcast).toHaveBeenCalledWith('bX');
		expect(core.Cache.Broadcasts.bX).toBeUndefined();
		expect(core.Cache.UnfinishedBroadcasts).toHaveLength(0);
	});

	test('delete stream unbinds it in the cache', async () => {
		core.Cache.Broadcasts.bX = { ...makeBroadcast('bX'), BoundStreamId: 'sNew' };
		core.Cache.Streams.sNew = { Id: 'sNew', Health: StreamHealth.Good, Status: StreamStatus.Active };
		await core.deleteStream('sNew');
		expect(mockYT.deleteStream).toHaveBeenCalledWith('sNew');
		expect(core.Cache.Streams.sNew).toBeUndefined();
		expect(core.Cache.Broadcasts.bX.BoundStreamId).toBeNull();
	});
});
