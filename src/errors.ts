/* eslint-disable @typescript-eslint/naming-convention -- shapes of Google API/OAuth error payloads */
import { sleep } from './common.js';

/** Broad category of a failed YouTube API call. */
export enum ErrorKind {
	/** Daily API quota exhausted. */
	Quota = 'quota',

	/** Credentials missing, expired or revoked. */
	Auth = 'auth',

	/** The referenced broadcast or stream doesn't exist. */
	NotFound = 'not_found',

	/** YouTube rejected the request parameters. */
	InvalidArgument = 'invalid_argument',

	/** Rate limiting, 5xx or network failure: retrying may help. */
	Transient = 'transient',

	/** Anything else. */
	Other = 'other',
}

/** An error reduced to what's useful to show in Companion. */
interface ClassifiedError {
	kind: ErrorKind;

	/** Human-readable one-liner. Never contains credentials. */
	message: string;
}

interface ApiErrorShape {
	message?: string;
	code?: number | string;
	status?: number;
	response?: {
		status?: number;
		data?: { error?: { errors?: Array<{ reason?: string }>; message?: string } | string; error_description?: string };
	};
	errors?: Array<{ reason?: string; message?: string }>;
}

const NetworkErrorCodes = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE']);

function statusOf(err: ApiErrorShape): number | undefined {
	const raw = err.response?.status ?? err.status ?? (typeof err.code === 'number' ? err.code : undefined);
	return raw === undefined || Number.isNaN(Number(raw)) ? undefined : Number(raw);
}

function reasonOf(err: ApiErrorShape): string | undefined {
	const nested = err.response?.data?.error;
	if (nested && typeof nested === 'object' && nested.errors?.[0]?.reason) {
		return nested.errors[0].reason;
	}
	return err.errors?.[0]?.reason;
}

/**
 * Classify an error thrown by a YouTube API call (or by the module itself).
 * @param err Anything thrown
 */
export function classifyError(err: unknown): ClassifiedError {
	const e = (err !== null && typeof err === 'object' ? err : { message: String(err) }) as ApiErrorShape;
	const status = statusOf(e);
	const reason = reasonOf(e);
	const message = (e.message ?? String(err)).split('\n')[0];
	const detail = reason ? `${message} (${reason})` : message;

	if (reason === 'quotaExceeded' || reason === 'dailyLimitExceeded') {
		return { kind: ErrorKind.Quota, message: `YouTube API quota exceeded: ${detail}` };
	}
	if (reason === 'rateLimitExceeded' || reason === 'userRateLimitExceeded' || status === 429) {
		return { kind: ErrorKind.Transient, message: `Rate limited by YouTube: ${detail}` };
	}
	if (
		status === 401 ||
		message.includes('invalid_grant') ||
		reason === 'authError' ||
		reason === 'insufficientPermissions' ||
		(status === 403 && reason === 'forbidden')
	) {
		return { kind: ErrorKind.Auth, message: `YouTube authorization failed: ${detail}` };
	}
	if (
		status === 404 ||
		reason === 'liveBroadcastNotFound' ||
		reason === 'liveStreamNotFound' ||
		message.startsWith('no such')
	) {
		return { kind: ErrorKind.NotFound, message: `Not found: ${detail}` };
	}
	if (status === 400) {
		return { kind: ErrorKind.InvalidArgument, message: `YouTube rejected the request: ${detail}` };
	}
	if ((status !== undefined && status >= 500) || (typeof e.code === 'string' && NetworkErrorCodes.has(e.code))) {
		return { kind: ErrorKind.Transient, message: `Temporary YouTube/network error: ${detail}` };
	}

	return { kind: ErrorKind.Other, message: detail };
}

/**
 * Run `fn`, retrying on transient errors with exponential backoff.
 * Only use for idempotent calls: a retried insert could create duplicates.
 *
 * @param fn Operation to run
 * @param retries Number of retries after the first attempt (0 = no retries)
 * @param baseDelayMs Delay before the first retry; doubles each retry
 */
export async function withRetry<T>(fn: () => Promise<T>, retries: number, baseDelayMs = 1000): Promise<T> {
	for (let attempt = 0; ; attempt++) {
		try {
			return await fn();
		} catch (err) {
			if (attempt >= retries || classifyError(err).kind !== ErrorKind.Transient) {
				throw err;
			}
			await sleep(baseDelayMs * 2 ** attempt);
		}
	}
}
