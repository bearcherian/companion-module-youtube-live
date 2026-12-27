/** YouTube broadcast ID, e.g. dQw4w9WgXcQ */
export type BroadcastID = string;

/** YouTube stream ID, e.g. x5N_EJVE8gv8yIG3yWbOBQ1589791517384371 */
export type StreamID = string;

/**
 * Health metric for AV streams going to YouTube.
 */
export enum StreamHealth {
	/** There are no configuration issues for which the severity is warning or worse. */
	Good = 'good',

	/** There are no configuration issues for which the severity is error. */
	OK = 'ok',

	/** The stream has some issues for which the severity is error. */
	Bad = 'bad',

	/** YouTube's live streaming backend servers do not have any information about the stream's health status. */
	NoData = 'noData',
}

/**
 * Privacy/visibility status of a YouTube broadcast.
 */
export enum Visibility {
	Private = 'private',
	Unlisted = 'unlisted',
	Public = 'public',
}

/**
 * Ingestion protocol of a YouTube live stream.
 */
export enum IngestionType {
	RTMP = 'rtmp',
	DASH = 'dash',
	HLS = 'hls',
}

/**
 * Latency preference of a broadcast.  Fixed once the broadcast is live.
 */
export enum LatencyPreference {
	Normal = 'normal',
	Low = 'low',
	UltraLow = 'ultraLow',
}

/**
 * Options for creating a live stream (`liveStreams.insert`).
 */
export interface CreateStreamOptions {
	/** Title of the stream (shown in YouTube Studio). */
	title: string;

	/** Ingestion protocol. */
	ingestionType: IngestionType;

	/** Resolution, e.g. `variable`, `1080p`, `720p`. */
	resolution: string;

	/** Frame rate, e.g. `variable`, `30fps`, `60fps`. */
	frameRate: string;

	/** Whether the stream can be bound to several broadcasts over time. */
	isReusable: boolean;
}

/**
 * Options for creating a broadcast (`liveBroadcasts.insert`).
 */
export interface CreateBroadcastOptions {
	title: string;
	description: string;

	/** ISO 8601 scheduled start time. */
	scheduledStartTime: string;

	/** ISO 8601 scheduled end time, if any. */
	scheduledEndTime?: string;

	visibility: Visibility;
	madeForKids: boolean;

	/** Go live automatically once the bound stream starts receiving data. */
	enableAutoStart: boolean;

	/** End the broadcast automatically some time after the stream stops. */
	enableAutoStop: boolean;

	/** Enable the YouTube Studio monitor stream (adds a manual "testing" step). */
	enableMonitorStream: boolean;

	enableDvr: boolean;
	enableEmbed: boolean;
	recordFromStart: boolean;
	enableClosedCaptions: boolean;
	latencyPreference: LatencyPreference;
}

/**
 * Details of a live stream, including its ingestion credentials.
 *
 * `StreamKey` is a credential: never log it.
 */
export interface StreamDetails {
	Id: string;
	Title: string;

	/** Stream key (`cdn.ingestionInfo.streamName`). */
	StreamKey: string;

	/** Ingest URL (`cdn.ingestionInfo.ingestionAddress`). */
	IngestUrl: string;

	/** Stream status: `created`, `ready`, `active`, `inactive` or `error`. */
	Status: string;
}

/**
 * Status of a YouTube live stream (`status.streamStatus`).
 */
export enum StreamStatus {
	/** The stream has been created but is not ready to receive data yet. */
	Created = 'created',

	/** The stream is ready to receive data. */
	Ready = 'ready',

	/** The stream is receiving data. */
	Active = 'active',

	/** The stream is not receiving data. */
	Inactive = 'inactive',

	/** The stream has a configuration error. */
	Error = 'error',
}
