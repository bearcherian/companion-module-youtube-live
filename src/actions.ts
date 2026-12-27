import type {
	CompanionActionDefinition,
	CompanionActionEvent,
	CompanionMigrationAction,
	DropdownChoice,
} from '@companion-module/base';
import { type BroadcastMap, youngerThan } from './cache.js';
import { BroadcastLifecycle } from './lifecycle.js';
import {
	type BroadcastID,
	type CreateBroadcastOptions,
	IngestionType,
	LatencyPreference,
	Visibility,
} from './types.js';
import {
	BroadcastIdIsTextOptionId,
	BroadcastIdDropdownOptionId,
	BroadcastIdTextOptionId,
	getBroadcastIdFromOptions,
	selectBroadcastOptions,
} from './common.js';
import type { Core } from './core.js';

export enum ActionId {
	InitBroadcast = 'init_broadcast',
	StartBroadcast = 'start_broadcast',
	StopBroadcast = 'stop_broadcast',
	ToggleBroadcast = 'toggle_broadcast',
	RefreshFeedbacks = 'refresh_feedbacks',
	RefreshStatus = 'refresh_status',
	SendMessage = 'send_livechat_message',
	InsertCuePoint = 'insert_cue_point',
	InsertCuePointCustomDuration = 'insert_cue_point_custom_duration',
	SetTitle = 'set_title',
	SetDescription = 'set_description',
	PrependToDescription = 'preprend_to_description',
	AppendToDescription = 'append_to_description',
	AddChapterToDescription = 'add_chapter_to_description',
	SetVisibility = 'set_visibility',
	CreateStream = 'create_stream',
	GetStream = 'get_stream',
	CreateBroadcast = 'create_broadcast',
	BindBroadcast = 'bind_broadcast',
	WaitForStreamActive = 'wait_for_stream_active',
	DeleteBroadcast = 'delete_broadcast',
	DeleteStream = 'delete_stream',
}

/** Default delay (ms) between scheduling a new broadcast and its scheduled start. */
const DefaultStartDelayMs = 10_000;

/**
 * Convert the "scheduled time" option into an ISO 8601 timestamp.
 * @param raw Option value: empty (meaning: now), or anything `Date` can parse
 * @param label Option name, for the error message
 * @param now Current time
 * @returns ISO timestamp, or undefined if `raw` is empty and `emptyIsNow` is false
 */
function parseScheduledTime(raw: unknown, label: string, now: Date, emptyIsNow = true): string | undefined {
	const text = (typeof raw === 'string' ? raw : '').trim();
	if (text === '') {
		return emptyIsNow ? new Date(now.valueOf() + DefaultStartDelayMs).toISOString() : undefined;
	}

	const parsed = new Date(text);
	if (Number.isNaN(parsed.valueOf())) {
		throw new Error(`${label} '${text}' is not a valid date/time (use e.g. 2026-01-04T10:00:00-06:00)`);
	}
	return parsed.toISOString();
}

/** Parse a "retries" option. */
function retriesFrom(raw: unknown): number {
	const n = Math.floor(Number(raw ?? 0));
	return Number.isNaN(n) ? 0 : Math.min(Math.max(n, 0), 5);
}

const RetriesOption = {
	type: 'number',
	label: 'Retries on temporary errors:',
	id: 'retries',
	default: 2,
	min: 0,
	max: 5,
	tooltip: 'How many times to retry after rate limiting, network errors or YouTube server errors (0 = never)',
} as const;

export function tryUpgradeActionSelectingBroadcastId(action: CompanionMigrationAction): boolean {
	let options: CompanionMigrationAction['options'];
	switch (action.actionId) {
		case ActionId.InitBroadcast as string:
		case ActionId.StartBroadcast as string:
		case ActionId.StopBroadcast as string:
		case ActionId.ToggleBroadcast as string:
		case ActionId.SendMessage as string:
		case ActionId.InsertCuePoint as string:
		case ActionId.InsertCuePointCustomDuration as string:
		case ActionId.SetTitle as string:
		case ActionId.SetDescription as string:
		case ActionId.PrependToDescription as string:
		case ActionId.AppendToDescription as string:
		case ActionId.AddChapterToDescription as string:
			options = action.options;
			if (BroadcastIdIsTextOptionId in options) {
				return false;
			}
			break;
		default:
			return false;
	}

	options[BroadcastIdIsTextOptionId] = false;
	options[BroadcastIdTextOptionId] = options[BroadcastIdDropdownOptionId];
	return true;
}

const DefaultSeparatorOptionId = 'default_separator';

/**
 * Get a list of actions for this module
 * @param broadcasts Map of known broadcasts
 * @param unfinishedCount Number of unfinished broadcast
 * @param core Module core
 * @returns
 */
export function listActions({
	broadcasts,
	unfinishedCount,
	core,
}: {
	broadcasts: BroadcastMap;
	unfinishedCount: number;
	core: Core | null;
}): Record<ActionId, CompanionActionDefinition> {
	const noModuleCore: () => never = () => {
		throw new Error('Error: module core undefined.');
	};

	const broadcastCallback = (
		callback: (core: Core, broadcastId: BroadcastID, event: CompanionActionEvent) => Promise<void>
	): CompanionActionDefinition['callback'] => {
		return async (event): Promise<void> => {
			if (!core) {
				return undefined;
			}

			let broadcastId: BroadcastID | undefined = await getBroadcastIdFromOptions(event.options);
			if (broadcastId === undefined) {
				core.Module.log('warn', 'Action failed: undefined broadcast ID');
				return undefined;
			}

			if (!(broadcastId in core.Cache.Broadcasts)) {
				const hit = core.Cache.UnfinishedBroadcasts.find((_a, i) => `unfinished_${i}` === broadcastId);
				if (hit) {
					broadcastId = hit.Id;
				} else {
					core.Module.log('warn', `Action failed: broadcast ID '${broadcastId}' - not found or invalid`);
					return undefined;
				}
			}

			return callback(core, broadcastId, event);
		};
	};

	const coreCallback = (
		callback: (core: Core, event: CompanionActionEvent) => Promise<void>
	): CompanionActionDefinition['callback'] => {
		return async (event): Promise<void> => {
			if (!core) {
				return undefined;
			}
			return callback(core, event);
		};
	};

	// We expose all requested unfinished broadcasts, without any filtering.
	// These seem always to have been exposed a bit prospectively, regardless
	// whether there are actually any unfinished broadcasts to expose.
	//
	// We expose every actual broadcast in dropdown choices that *is*, or *might
	// eventually*, be able to be subjected to the action.
	//
	// It obviously makes sense to expose broadcasts that an action can apply
	// to, and not expose broadcasts an action can never apply to.  We expose
	// broadcasts that an action *might eventually* apply to, because this lets
	// a user create a broadcast, then configure a bunch of actions to operate
	// upon it -- without having to advance the broadcast far enough for each
	// action to work.
	const selectFromAllBroadcasts = selectBroadcastOptions(broadcasts, unfinishedCount);
	const selectFromPreTestingBroadcasts = selectBroadcastOptions(
		broadcasts,
		unfinishedCount,
		youngerThan(BroadcastLifecycle.TestStarting)
	);
	const selectFromNotYetLiveBroadcasts = selectBroadcastOptions(
		broadcasts,
		unfinishedCount,
		youngerThan(BroadcastLifecycle.LiveStarting)
	);
	const selectFromUncompletedBroadcasts = selectBroadcastOptions(
		broadcasts,
		unfinishedCount,
		youngerThan(BroadcastLifecycle.Complete)
	);

	return {
		[ActionId.InitBroadcast]: {
			name: 'Start broadcast test',
			options: [...selectFromPreTestingBroadcasts],
			callback: broadcastCallback(async (core, broadcastId) => core.startBroadcastTest(broadcastId)),
		},
		[ActionId.StartBroadcast]: {
			name: 'Go live',
			options: [...selectFromNotYetLiveBroadcasts],
			callback: broadcastCallback(async (core, broadcastId) => core.makeBroadcastLive(broadcastId)),
		},
		[ActionId.StopBroadcast]: {
			name: 'Finish broadcast',
			options: [...selectFromUncompletedBroadcasts],
			callback: broadcastCallback(async (core, broadcastId) => core.finishBroadcast(broadcastId)),
		},
		[ActionId.ToggleBroadcast]: {
			name: 'Advance broadcast to next phase',
			options: [...selectFromUncompletedBroadcasts],
			callback: broadcastCallback(async (core, broadcastId) => core.toggleBroadcast(broadcastId)),
		},
		[ActionId.RefreshFeedbacks]: {
			name: 'Refresh broadcast/stream feedbacks',
			options: [],
			callback: async (): Promise<void> => {
				if (!core) noModuleCore();

				return core.refreshFeedbacks();
			},
		},
		[ActionId.RefreshStatus]: {
			name: 'Reload everything from YouTube',
			options: [],
			callback: async (): Promise<void> => {
				if (!core) noModuleCore();

				return core.reloadEverything();
			},
		},
		[ActionId.SendMessage]: {
			name: 'Send message to live chat',
			options: [
				...selectFromUncompletedBroadcasts,
				{
					type: 'textinput',
					label: 'Message:',
					id: 'message_content',
					required: true,
					regex: '/^.{1,200}$/',
					tooltip: 'Seize a message with a maximum length of 200 characters',
					useVariables: true,
				},
			],
			callback: broadcastCallback(async (core, broadcastId, event) => {
				const message = String(event.options.message_content);
				if (message.length === 0 || 200 < message.length) {
					throw new Error('Message is empty or too long.');
				}

				return core.sendLiveChatMessage(broadcastId, message);
			}),
		},
		[ActionId.InsertCuePoint]: {
			name: 'Insert an advertisement cue point (default duration)',
			description: 'The cue point may be inserted with a delay, and the ad may only be displayed to certain viewers.',
			options: [...selectFromUncompletedBroadcasts],
			callback: broadcastCallback(async (core, broadcastId) => core.insertCuePoint(broadcastId)),
		},
		[ActionId.InsertCuePointCustomDuration]: {
			name: 'Insert an advertisement cue point (custom duration)',
			description: 'The cue point may be inserted with a delay, and the ad may only be displayed to certain viewers.',
			options: [
				...selectFromUncompletedBroadcasts,
				{
					type: 'number',
					label: 'Duration:',
					id: 'duration',
					default: 30,
					min: 1,
					max: 120,
				},
			],
			callback: broadcastCallback(async (core, broadcastId, event) => {
				const duration = Number(event.options.duration);
				return core.insertCuePoint(broadcastId, duration);
			}),
		},
		[ActionId.SetTitle]: {
			name: 'Set title',
			description: 'Warning: the title of the broadcast will be replaced',
			options: [
				...selectFromAllBroadcasts,
				{
					type: 'textinput',
					label: 'Title:',
					id: 'title_content',
					regex: '/^.{0,100}$/',
					tooltip: 'Seize a title with a maximum length of 100 characters',
					useVariables: true,
				},
			],
			callback: broadcastCallback(async (core, broadcastId, event) => {
				const title = String(event.options.title_content);
				if (title.length === 0 || 100 < title.length) {
					throw new Error('Unable to set title: title is empty or too long.');
				}

				return core.setTitle(broadcastId, title);
			}),
		},
		[ActionId.SetDescription]: {
			name: 'Set description',
			description: 'Warning: if a description exists for the selected broadcast, it will be replaced',
			options: [
				...selectFromAllBroadcasts,
				{
					type: 'textinput',
					label: 'Description:',
					id: 'desc_content',
					regex: '/^.{0,5000}$/',
					tooltip: 'Seize a description with a maximum length of 5000 characters',
					useVariables: true,
				},
			],
			callback: broadcastCallback(async (core, broadcastId, event) => {
				const description = String(event.options.desc_content);
				if (description.length === 0 || 5000 < description.length) {
					throw new Error('Unable to set description: description is empty or too long.');
				}

				return core.setDescription(broadcastId, description);
			}),
		},
		[ActionId.PrependToDescription]: {
			name: 'Prepend text to description',
			description: 'Insert text at the beginning of the description',
			options: [
				...selectFromAllBroadcasts,
				{
					type: 'textinput',
					label: 'Text:',
					id: 'text',
					regex: '/^.{1,5000}$/',
					tooltip: 'The total length of the description must not exceed 5000 characters.',
					useVariables: true,
				},
			],
			callback: broadcastCallback(async (core, broadcastId, event) => {
				const text = String(event.options.text);
				if (text.length === 0) {
					return;
				}

				if (text.length > 5000) {
					throw new Error('Unable to prepend text to description: text is too long.');
				}

				return core.prependToDescription(broadcastId, text);
			}),
		},
		[ActionId.AppendToDescription]: {
			name: 'Append text to description',
			description: 'Insert text at the end of the description',
			options: [
				...selectFromAllBroadcasts,
				{
					type: 'textinput',
					label: 'Text:',
					id: 'text',
					regex: '/^.{1,5000}$/',
					tooltip: 'The total length of the description must not exceed 5000 characters.',
					useVariables: true,
				},
			],
			callback: broadcastCallback(async (core, broadcastId, event) => {
				const text = String(event.options.text);
				if (text.length === 0) {
					return;
				}

				if (text.length > 5000) {
					throw new Error('Unable to append text to description: text is too long.');
				}

				return core.appendToDescription(broadcastId, text);
			}),
		},
		[ActionId.AddChapterToDescription]: {
			name: 'Add chapter timecode to description',
			options: [
				...selectFromUncompletedBroadcasts,
				{
					type: 'textinput',
					label: 'Chapter title:',
					id: 'title',
					tooltip: 'Title of the chapter which will be shown on YouTube',
					useVariables: true,
					regex: '/^.{1,}$/',
				},
				{
					type: 'checkbox',
					label: 'Use default separator?',
					id: DefaultSeparatorOptionId,
					tooltip: 'Default separator is " - "',
					default: true,
				},
				{
					type: 'textinput',
					label: ' Custom separator:',
					id: 'separator',
					tooltip: 'The separator must contain at least one character',
					useVariables: true,
					regex: '/^.{1,}$/',
					isVisibleExpression: `!$(options:${DefaultSeparatorOptionId})`,
				},
			],
			callback: broadcastCallback(async (core, broadcastId, event) => {
				const separator = String(event.options.separator);
				const chapterTitle = String(event.options.title);

				if (!chapterTitle) {
					throw new Error('Unable to prepend text to description: bad parameters.');
				}

				if (event.options.default_separator) {
					return core.addChapterToDescription(broadcastId, chapterTitle);
				} else {
					return core.addChapterToDescription(broadcastId, chapterTitle, separator);
				}
			}),
		},
		[ActionId.SetVisibility]: {
			name: 'Set visibility of the broadcast',
			options: [
				...selectFromAllBroadcasts,
				{
					type: 'dropdown',
					label: 'Visibility:',
					id: 'visibility',
					choices: Object.values(Visibility).map(
						(visibility: Visibility): DropdownChoice => ({
							id: visibility,
							label: visibility.charAt(0).toUpperCase() + visibility.slice(1),
						})
					),
					default: Visibility.Private,
				},
			],
			callback: broadcastCallback(async (core, broadcastId, event) => {
				const visibility = Object.values(Visibility).find((v) => v === event.options.visibility);
				if (!visibility) {
					throw new Error('Invalid visibility value provided');
				}

				return core.setVisibility(broadcastId, visibility);
			}),
		},
		[ActionId.CreateStream]: {
			name: 'Create stream',
			description:
				'Create a YouTube live stream. Sets the variables last_stream_id, last_stream_key and last_ingest_url. Costs 50 API quota units.',
			options: [
				{
					type: 'textinput',
					label: 'Stream title:',
					id: 'title',
					default: 'Companion stream',
					useVariables: true,
				},
				{
					type: 'dropdown',
					label: 'Ingestion type:',
					id: 'ingestion_type',
					default: IngestionType.RTMP,
					choices: [
						{ id: IngestionType.RTMP, label: 'RTMP' },
						{ id: IngestionType.DASH, label: 'DASH' },
						{ id: IngestionType.HLS, label: 'HLS' },
					],
				},
				{
					type: 'dropdown',
					label: 'Resolution:',
					id: 'resolution',
					default: 'variable',
					choices: ['variable', '240p', '360p', '480p', '720p', '1080p', '1440p', '2160p'].map((id) => ({
						id,
						label: id,
					})),
				},
				{
					type: 'dropdown',
					label: 'Frame rate:',
					id: 'frame_rate',
					default: 'variable',
					choices: ['variable', '30fps', '60fps'].map((id) => ({ id, label: id })),
				},
				{
					type: 'checkbox',
					label: 'Reusable (can be bound to several broadcasts over time)',
					id: 'reusable',
					default: true,
				},
			],
			callback: coreCallback(async (core, { options }) => {
				const ingestionType = Object.values(IngestionType).find((v) => v === options.ingestion_type);
				if (!ingestionType) throw new Error('Invalid ingestion type');
				const title = String(options.title).trim();
				if (title === '' || title.length > 128) throw new Error('Stream title must be 1-128 characters');

				await core.createStream({
					title,
					ingestionType,
					resolution: String(options.resolution),
					frameRate: String(options.frame_rate),
					isReusable: Boolean(options.reusable),
				});
			}),
		},
		[ActionId.GetStream]: {
			name: 'Get stream details (key and ingest URL)',
			description:
				'Look up an existing stream by ID or title. Sets the variables last_stream_id, last_stream_key and last_ingest_url. Costs 1 API quota unit.',
			options: [
				{
					type: 'textinput',
					label: 'Stream ID (takes priority):',
					id: 'stream_id',
					default: '',
					useVariables: true,
				},
				{
					type: 'textinput',
					label: 'Stream title (exact match):',
					id: 'stream_title',
					default: '',
					useVariables: true,
				},
				RetriesOption,
			],
			callback: coreCallback(async (core, { options }) => {
				await core.getStream(
					{
						id: String(options.stream_id ?? '').trim() || undefined,
						title: String(options.stream_title ?? '').trim() || undefined,
					},
					retriesFrom(options.retries)
				);
			}),
		},
		[ActionId.CreateBroadcast]: {
			name: 'Create broadcast',
			description:
				'Create a YouTube broadcast. Sets the variable last_broadcast_id. Costs 50 API quota units. Latency, DVR and embed settings cannot be changed once the broadcast is live.',
			options: [
				{ type: 'textinput', label: 'Title:', id: 'title', default: 'Live stream', useVariables: true },
				{ type: 'textinput', label: 'Description:', id: 'description', default: '', useVariables: true },
				{
					type: 'textinput',
					label: 'Scheduled start:',
					id: 'scheduled_start',
					default: '',
					useVariables: true,
					tooltip:
						'ISO 8601 date/time, e.g. 2026-01-04T10:00:00-06:00. Leave empty to schedule it a few seconds from now.',
				},
				{
					type: 'textinput',
					label: 'Scheduled end (optional):',
					id: 'scheduled_end',
					default: '',
					useVariables: true,
				},
				{
					type: 'dropdown',
					label: 'Visibility:',
					id: 'visibility',
					default: Visibility.Private,
					choices: [
						{ id: Visibility.Private, label: 'Private' },
						{ id: Visibility.Unlisted, label: 'Unlisted' },
						{ id: Visibility.Public, label: 'Public' },
					],
				},
				{ type: 'checkbox', label: 'Made for kids', id: 'made_for_kids', default: false },
				{
					type: 'checkbox',
					label: 'Go live automatically when the stream starts receiving data',
					id: 'auto_start',
					default: true,
				},
				{
					type: 'checkbox',
					label: 'End automatically when the stream stops',
					id: 'auto_stop',
					default: true,
				},
				{
					type: 'checkbox',
					label: 'Enable monitor stream (adds a manual testing step)',
					id: 'monitor_stream',
					default: false,
				},
				{ type: 'checkbox', label: 'Enable DVR', id: 'dvr', default: true },
				{ type: 'checkbox', label: 'Allow embedding', id: 'embed', default: true },
				{ type: 'checkbox', label: 'Record from start', id: 'record_from_start', default: true },
				{ type: 'checkbox', label: 'Closed captions', id: 'closed_captions', default: false },
				{
					type: 'dropdown',
					label: 'Latency:',
					id: 'latency',
					default: LatencyPreference.Normal,
					choices: [
						{ id: LatencyPreference.Normal, label: 'Normal' },
						{ id: LatencyPreference.Low, label: 'Low' },
						{ id: LatencyPreference.UltraLow, label: 'Ultra low' },
					],
				},
			],
			callback: coreCallback(async (core, { options }) => {
				const visibility = Object.values(Visibility).find((v) => v === options.visibility);
				const latency = Object.values(LatencyPreference).find((v) => v === options.latency);
				if (!visibility) throw new Error('Invalid visibility value provided');
				if (!latency) throw new Error('Invalid latency value provided');

				const title = String(options.title).trim();
				if (title === '' || title.length > 100) throw new Error('Broadcast title must be 1-100 characters');
				const description = String(options.description ?? '');
				if (description.length > 5000) throw new Error('Description is too long (max 5000 characters)');

				const now = new Date();
				const broadcast: CreateBroadcastOptions = {
					title,
					description,
					scheduledStartTime: parseScheduledTime(options.scheduled_start, 'Scheduled start', now)!,
					scheduledEndTime: parseScheduledTime(options.scheduled_end, 'Scheduled end', now, false),
					visibility,
					madeForKids: Boolean(options.made_for_kids),
					enableAutoStart: Boolean(options.auto_start),
					enableAutoStop: Boolean(options.auto_stop),
					enableMonitorStream: Boolean(options.monitor_stream),
					enableDvr: Boolean(options.dvr),
					enableEmbed: Boolean(options.embed),
					recordFromStart: Boolean(options.record_from_start),
					enableClosedCaptions: Boolean(options.closed_captions),
					latencyPreference: latency,
				};
				await core.createBroadcast(broadcast);
			}),
		},
		[ActionId.BindBroadcast]: {
			name: 'Bind broadcast to stream',
			description:
				'Bind a broadcast to a stream. Tip: use the text options with $(<connection label>:last_broadcast_id) and $(<connection label>:last_stream_id). Costs 51 API quota units.',
			options: [
				{ ...selectFromAllBroadcasts[0], default: true },
				selectFromAllBroadcasts[1],
				selectFromAllBroadcasts[2],
				{
					type: 'textinput',
					label: 'Stream ID:',
					id: 'stream_id',
					default: '',
					useVariables: true,
					tooltip: 'e.g. $(youtube:last_stream_id), or the ID of a reusable stream',
				},
				RetriesOption,
			],
			callback: broadcastCallback(async (core, broadcastId, event) => {
				const streamId = String(event.options.stream_id ?? '').trim();
				if (streamId === '') throw new Error('Bind: stream ID is empty');
				await core.bindBroadcast(broadcastId, streamId, retriesFrom(event.options.retries));
			}),
		},
		[ActionId.WaitForStreamActive]: {
			name: 'Wait for stream to receive data',
			description:
				'Wait until YouTube is receiving video on a stream. Fails (sets last_result to error) on timeout. Costs 1 API quota unit per poll.',
			options: [
				{
					type: 'textinput',
					label: 'Stream ID:',
					id: 'stream_id',
					default: '',
					useVariables: true,
					tooltip: 'e.g. $(youtube:last_stream_id)',
				},
				{
					type: 'number',
					label: 'Timeout (seconds):',
					id: 'timeout',
					default: 60,
					min: 5,
					max: 600,
				},
				{
					type: 'number',
					label: 'Poll interval (seconds):',
					id: 'poll',
					default: 2,
					min: 1,
					max: 30,
				},
			],
			callback: coreCallback(async (core, { options }) => {
				const streamId = String(options.stream_id ?? '').trim();
				if (streamId === '') throw new Error('Wait: stream ID is empty');
				await core.waitForStreamActive(streamId, Number(options.timeout) * 1000, Number(options.poll) * 1000);
			}),
		},
		[ActionId.DeleteBroadcast]: {
			name: 'Delete broadcast',
			description:
				'Permanently delete a broadcast. Refuses to delete a broadcast that is testing or live. Costs 50 API quota units.',
			options: [
				...selectFromAllBroadcasts,
				{
					type: 'checkbox',
					label: 'I understand this permanently deletes the broadcast',
					id: 'confirm',
					default: false,
				},
			],
			callback: broadcastCallback(async (core, broadcastId, event) => {
				if (!event.options.confirm) throw new Error('Delete broadcast: confirmation checkbox is not ticked');
				await core.deleteBroadcast(broadcastId);
			}),
		},
		[ActionId.DeleteStream]: {
			name: 'Delete stream',
			description: 'Permanently delete a stream. Costs 50 API quota units.',
			options: [
				{
					type: 'textinput',
					label: 'Stream ID:',
					id: 'stream_id',
					default: '',
					useVariables: true,
				},
				{
					type: 'checkbox',
					label: 'I understand this permanently deletes the stream',
					id: 'confirm',
					default: false,
				},
			],
			callback: coreCallback(async (core, { options }) => {
				if (!options.confirm) throw new Error('Delete stream: confirmation checkbox is not ticked');
				const streamId = String(options.stream_id ?? '').trim();
				if (streamId === '') throw new Error('Delete stream: stream ID is empty');
				await core.deleteStream(streamId);
			}),
		},
	};
}
