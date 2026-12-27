import type { OAuth2Client } from 'google-auth-library';
import { youtube, type youtube_v3 } from '@googleapis/youtube';
import type { Broadcast, BroadcastMap, StreamMap } from './cache.js';
import type { BroadcastLifecycle } from './lifecycle.js';
import {
	type BroadcastID,
	type CreateBroadcastOptions,
	type CreateStreamOptions,
	type StreamDetails,
	type StreamHealth,
	StreamStatus,
	Visibility,
} from './types.js';

/**
 * Broadcast transition types
 */
export enum Transition {
	/** Transition from ready state to testing state */
	ToTesting = 'testing',
	/** Transition from testing state (or ready state, if monitor is disabled) to live state */
	ToLive = 'live',
	/** Transition from live state to complete state */
	ToComplete = 'complete',
}

function broadcastVisibility(broadcast: youtube_v3.Schema$LiveBroadcast): Visibility {
	const privacyStatus = broadcast.status!.privacyStatus;
	return privacyStatus ? (privacyStatus as Visibility) : Visibility.Private;
}

export interface YoutubeAPI {
	/**
	 * Fetch known broadcasts (limited by max count)
	 * @returns Map of known broadcasts
	 */
	listBroadcasts(): Promise<BroadcastMap>;

	/**
	 * Refresh lifecycle status of one broadcast
	 * @param broadcast Old broadcast structure
	 * @returns Updated broadcast structure
	 */
	refreshBroadcastStatus1(broadcast: Broadcast): Promise<Broadcast>;

	/**
	 * Refresh lifecycle status of all broadcasts
	 * @param current Map of known broadcasts
	 * @returns Updated map of broadcasts
	 */
	refreshBroadcastStatus(current: BroadcastMap): Promise<BroadcastMap>;

	/**
	 * Fetch streams bound to known broadcasts
	 * @param broadcasts Map of known broadcasts
	 * @returns Map of known streams
	 */
	listBoundStreams(broadcasts: BroadcastMap): Promise<StreamMap>;

	/**
	 * Transition one broadcast to a different state
	 * @param id Broadcast ID to transition
	 * @param to Target lifecycle phase/state
	 */
	transitionBroadcast(id: BroadcastID, to: Transition): Promise<void>;

	/**
	 * Send a message to broadcast live chat
	 * @param id Live chat ID
	 * @param message Content of the message (max. 200 characters)
	 */
	sendMessageToLiveChat(id: string, message: string): Promise<void>;

	/**
	 * Insert a cue point in the specified broadcast
	 * @param id Broadcast ID
	 * @param duration Duration of the cue point (seconds)
	 */
	insertCuePoint(id: BroadcastID, duration?: number): Promise<void>;

	/**
	 * Set description for the given broadcast
	 * @param id Broadcast ID
	 * @param sst Scheduled start time of the broadcast
	 * @param title Title of the broadcast
	 * @param desc Content (to set) of the description
	 */
	setDescription(id: BroadcastID, sst: string, title: string, desc: string): Promise<void>;

	/**
	 * Set title for the given broadcast
	 * @param id Broadcast ID
	 * @param sst Scheduled start time of the broadcast
	 * @param title Title of the broadcast
	 */
	setTitle(id: BroadcastID, sst: string, title: string): Promise<void>;

	/**
	 * Set the visibility of the broadcast
	 * @param id Broadcast ID
	 * @param visibility Visibility of the broadcast
	 */
	setVisibility(id: BroadcastID, visibility: Visibility): Promise<void>;

	/**
	 * Create a live stream
	 * @param options Stream options
	 * @returns Details of the created stream, including key and ingest URL
	 */
	createStream(options: CreateStreamOptions): Promise<StreamDetails>;

	/**
	 * Fetch details (including key and ingest URL) of one existing stream
	 * @param id Stream ID
	 */
	getStream(id: string): Promise<StreamDetails>;

	/**
	 * Find streams of the authorized channel (including key and ingest URL)
	 */
	listStreams(): Promise<StreamDetails[]>;

	/**
	 * Create a broadcast
	 * @param options Broadcast options
	 * @returns The created broadcast
	 */
	createBroadcast(options: CreateBroadcastOptions): Promise<Broadcast>;

	/**
	 * Bind a broadcast to a stream
	 * @param broadcastId Broadcast ID
	 * @param streamId Stream ID
	 */
	bindBroadcast(broadcastId: BroadcastID, streamId: string): Promise<void>;

	/**
	 * Delete a broadcast
	 * @param id Broadcast ID
	 */
	deleteBroadcast(id: BroadcastID): Promise<void>;

	/**
	 * Delete a stream
	 * @param id Stream ID
	 */
	deleteStream(id: string): Promise<void>;
}

function streamDetails(item: youtube_v3.Schema$LiveStream): StreamDetails {
	const ingestion = item.cdn?.ingestionInfo;
	if (!item.id || !ingestion?.streamName || !ingestion.ingestionAddress) {
		throw new Error('YouTube returned a stream without ingestion info');
	}

	return {
		Id: item.id,
		Title: item.snippet?.title ?? '',
		StreamKey: ingestion.streamName,
		IngestUrl: ingestion.ingestionAddress,
		Status: item.status?.streamStatus ?? 'created',
	};
}

/**
 * YouTube API wrapper
 */
export class YoutubeConnector implements YoutubeAPI {
	/** Google API client */
	ApiClient: youtube_v3.Youtube;

	/** Max number of broadcasts to fetch */
	MaxBroadcasts: number;

	/**
	 * Create new YouTube API wrapper
	 * @param auth Authorized Google OAuth2 client
	 * @param maxBroadcasts Limit on how many broadcasts to fetch
	 */
	constructor(auth: OAuth2Client, maxBroadcasts: number) {
		this.ApiClient = youtube({
			version: 'v3',
			auth,
		});
		this.MaxBroadcasts = maxBroadcasts;
	}

	/**
	 * @inheritdoc
	 */
	async listBroadcasts(): Promise<BroadcastMap> {
		const response = await this.ApiClient.liveBroadcasts.list({
			part: ['snippet', 'status', 'contentDetails', 'statistics'],
			broadcastType: 'all',
			mine: true,
			maxResults: this.MaxBroadcasts,
		});

		const mapping: BroadcastMap = {};

		response.data.items?.forEach((item) => {
			const id = item.id!;
			const status = item.status!.lifeCycleStatus! as BroadcastLifecycle;
			const monitor = item.contentDetails!.monitorStream!.enableMonitorStream ?? true;
			const concurrentViewers = item.statistics!.concurrentViewers ?? 'n/a';
			const description = item.snippet!.description ?? '';
			const visibility = broadcastVisibility(item);

			mapping[id] = {
				Id: id,
				Name: item.snippet!.title!,
				Status: status,
				BoundStreamId: item.contentDetails!.boundStreamId || null,
				MonitorStreamEnabled: monitor,
				ScheduledStartTime: item.snippet!.scheduledStartTime!,
				ActualStartTime: item.snippet!.actualStartTime || null,
				LiveChatId: item.snippet!.liveChatId!,
				LiveConcurrentViewers: concurrentViewers,
				Description: description,
				Visibility: visibility,
			};
		});

		return mapping;
	}

	/**
	 * @inheritdoc
	 */
	async refreshBroadcastStatus1(broadcast: Broadcast): Promise<Broadcast> {
		const response = await this.ApiClient.liveBroadcasts.list({
			part: ['snippet', 'status', 'statistics'],
			id: [broadcast.Id],
			maxResults: 1,
		});

		if (!response.data.items || response.data.items.length == 0) {
			throw new Error('no such broadcast: ' + broadcast.Id);
		}

		const item = response.data.items[0];
		const status = item.status!.lifeCycleStatus! as BroadcastLifecycle;
		const concurrentViewers = item.statistics!.concurrentViewers ?? 'n/a';
		const actualStartTime = broadcast.ActualStartTime
			? broadcast.ActualStartTime
			: item.snippet?.actualStartTime
				? item.snippet.actualStartTime
				: null;
		const description = item.snippet!.description ?? '';
		const visibility = broadcastVisibility(item);

		return {
			Id: broadcast.Id,
			Name: broadcast.Name,
			Status: status,
			BoundStreamId: broadcast.BoundStreamId,
			MonitorStreamEnabled: broadcast.MonitorStreamEnabled,
			ScheduledStartTime: broadcast.ScheduledStartTime,
			ActualStartTime: actualStartTime,
			LiveChatId: broadcast.LiveChatId,
			LiveConcurrentViewers: concurrentViewers,
			Description: description,
			Visibility: visibility,
		};
	}

	/**
	 * @inheritdoc
	 */
	async refreshBroadcastStatus(current: BroadcastMap): Promise<BroadcastMap> {
		const response = await this.ApiClient.liveBroadcasts.list({
			part: ['snippet', 'status', 'statistics'],
			id: Object.keys(current),
			maxResults: this.MaxBroadcasts,
		});

		const mapping: BroadcastMap = {};

		response.data.items?.forEach((item) => {
			const id = item.id!;
			const status = item.status!.lifeCycleStatus! as BroadcastLifecycle;
			const concurrentViewers = item.statistics!.concurrentViewers ?? 'n/a';
			const actualStartTime = current[id].ActualStartTime
				? current[id].ActualStartTime
				: item.snippet?.actualStartTime
					? item.snippet.actualStartTime
					: null;
			const description = item.snippet!.description ?? '';
			const visibility = broadcastVisibility(item);

			mapping[id] = {
				Id: id,
				Name: current[id].Name,
				Status: status,
				BoundStreamId: current[id].BoundStreamId,
				MonitorStreamEnabled: current[id].MonitorStreamEnabled,
				ScheduledStartTime: current[id].ScheduledStartTime,
				ActualStartTime: actualStartTime,
				LiveChatId: current[id].LiveChatId,
				LiveConcurrentViewers: concurrentViewers,
				Description: description,
				Visibility: visibility,
			};
		});

		return mapping;
	}

	/**
	 * @inheritdoc
	 */
	async listBoundStreams(broadcasts: BroadcastMap): Promise<StreamMap> {
		const streamIds = Array.from(new Set(Object.values(broadcasts).map((broadcast) => broadcast.BoundStreamId)));

		const response = await this.ApiClient.liveStreams.list({
			part: ['status'],
			id: streamIds as Array<string>,
			maxResults: this.MaxBroadcasts,
		});

		const mapping: StreamMap = {};

		response.data.items?.forEach((item) => {
			const id = item.id!;
			const health = item.status!.healthStatus!.status! as StreamHealth;

			const streamStatus = (item.status!.streamStatus as StreamStatus | null | undefined) ?? StreamStatus.Inactive;

			mapping[id] = {
				Id: id,
				Health: health,
				Status: streamStatus,
			};
		});

		return mapping;
	}

	/**
	 * @inheritdoc
	 */
	async transitionBroadcast(id: BroadcastID, to: Transition): Promise<void> {
		await this.ApiClient.liveBroadcasts.transition({
			part: ['id'],
			id,
			broadcastStatus: to,
		});
	}

	/**
	 * @inheritdoc
	 */
	async sendMessageToLiveChat(id: string, message: string): Promise<void> {
		await this.ApiClient.liveChatMessages.insert({
			part: ['snippet'],
			requestBody: {
				snippet: {
					liveChatId: id,
					type: 'textMessageEvent',
					textMessageDetails: {
						messageText: message,
					},
				},
			},
		});
	}

	/**
	 * @inheritdoc
	 */
	async insertCuePoint(id: string, duration?: number): Promise<void> {
		const requestBody: youtube_v3.Schema$Cuepoint = {
			cueType: 'cueTypeAd',
		};

		if (duration) requestBody['durationSecs'] = duration;
		await this.ApiClient.liveBroadcasts.insertCuepoint({
			id,
			requestBody,
		});
	}

	/**
	 * @inheritdoc
	 */
	async setDescription(id: BroadcastID, sst: string, title: string, desc: string): Promise<void> {
		const description = desc.replace(/\\n/g, String.fromCharCode(10));

		await this.ApiClient.liveBroadcasts.update({
			part: ['snippet'],
			requestBody: {
				id,
				snippet: {
					scheduledStartTime: sst,
					title,
					description,
				},
			},
		});
	}

	/**
	 * @inheritdoc
	 */
	async setTitle(id: string, sst: string, title: string): Promise<void> {
		await this.ApiClient.liveBroadcasts.update({
			part: ['snippet'],
			requestBody: {
				id,
				snippet: {
					scheduledStartTime: sst,
					title,
				},
			},
		});
	}

	/**
	 * @inheritdoc
	 */
	async setVisibility(id: BroadcastID, visibility: Visibility): Promise<void> {
		await this.ApiClient.liveBroadcasts.update({
			part: ['status'],
			requestBody: {
				id,
				status: {
					privacyStatus: visibility,
				},
			},
		});
	}

	/**
	 * @inheritdoc
	 */
	async createStream(options: CreateStreamOptions): Promise<StreamDetails> {
		const response = await this.ApiClient.liveStreams.insert({
			part: ['snippet', 'cdn', 'status'],
			requestBody: {
				snippet: { title: options.title },
				cdn: {
					ingestionType: options.ingestionType,
					resolution: options.resolution,
					frameRate: options.frameRate,
				},
				contentDetails: { isReusable: options.isReusable },
			},
		});

		return streamDetails(response.data);
	}

	/**
	 * @inheritdoc
	 */
	async getStream(id: string): Promise<StreamDetails> {
		const response = await this.ApiClient.liveStreams.list({
			part: ['snippet', 'cdn', 'status'],
			id: [id],
			maxResults: 1,
		});

		const item = response.data.items?.[0];
		if (!item) {
			throw new Error('no such stream: ' + id);
		}

		return streamDetails(item);
	}

	/**
	 * @inheritdoc
	 */
	async listStreams(): Promise<StreamDetails[]> {
		const response = await this.ApiClient.liveStreams.list({
			part: ['snippet', 'cdn', 'status'],
			mine: true,
			maxResults: 50,
		});

		return (response.data.items ?? []).map(streamDetails);
	}

	/**
	 * @inheritdoc
	 */
	async createBroadcast(options: CreateBroadcastOptions): Promise<Broadcast> {
		const response = await this.ApiClient.liveBroadcasts.insert({
			part: ['snippet', 'status', 'contentDetails'],
			requestBody: {
				snippet: {
					title: options.title,
					description: options.description,
					scheduledStartTime: options.scheduledStartTime,
					...(options.scheduledEndTime ? { scheduledEndTime: options.scheduledEndTime } : {}),
				},
				status: {
					privacyStatus: options.visibility,
					selfDeclaredMadeForKids: options.madeForKids,
				},
				contentDetails: {
					enableAutoStart: options.enableAutoStart,
					enableAutoStop: options.enableAutoStop,
					monitorStream: { enableMonitorStream: options.enableMonitorStream },
					enableDvr: options.enableDvr,
					enableEmbed: options.enableEmbed,
					recordFromStart: options.recordFromStart,
					enableClosedCaptions: options.enableClosedCaptions,
					latencyPreference: options.latencyPreference,
				},
			},
		});

		const item = response.data;
		return {
			Id: item.id!,
			Name: item.snippet?.title ?? options.title,
			Status: (item.status?.lifeCycleStatus ?? 'created') as BroadcastLifecycle,
			BoundStreamId: item.contentDetails?.boundStreamId || null,
			MonitorStreamEnabled: item.contentDetails?.monitorStream?.enableMonitorStream ?? options.enableMonitorStream,
			ScheduledStartTime: item.snippet?.scheduledStartTime ?? options.scheduledStartTime,
			ActualStartTime: item.snippet?.actualStartTime || null,
			LiveChatId: item.snippet?.liveChatId ?? '',
			LiveConcurrentViewers: 'n/a',
			Description: item.snippet?.description ?? options.description,
			Visibility: broadcastVisibility(item),
		};
	}

	/**
	 * @inheritdoc
	 */
	async bindBroadcast(broadcastId: BroadcastID, streamId: string): Promise<void> {
		await this.ApiClient.liveBroadcasts.bind({
			part: ['id', 'contentDetails'],
			id: broadcastId,
			streamId,
		});
	}

	/**
	 * @inheritdoc
	 */
	async deleteBroadcast(id: BroadcastID): Promise<void> {
		await this.ApiClient.liveBroadcasts.delete({ id });
	}

	/**
	 * @inheritdoc
	 */
	async deleteStream(id: string): Promise<void> {
		await this.ApiClient.liveStreams.delete({ id });
	}
}
