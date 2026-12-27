import { describe, expect, test, vi } from 'vitest';
import { classifyError, ErrorKind, withRetry } from './errors.js';

function apiError(status: number, reason: string, message = 'boom'): Error {
	return Object.assign(new Error(message), {
		response: { status, data: { error: { errors: [{ reason }], message } } },
	});
}

describe('classifyError', () => {
	test.each([
		[apiError(403, 'quotaExceeded'), ErrorKind.Quota],
		[apiError(403, 'dailyLimitExceeded'), ErrorKind.Quota],
		[apiError(429, 'rateLimitExceeded'), ErrorKind.Transient],
		[apiError(503, 'backendError'), ErrorKind.Transient],
		[apiError(401, 'authError'), ErrorKind.Auth],
		[new Error('invalid_grant'), ErrorKind.Auth],
		[apiError(404, 'liveBroadcastNotFound'), ErrorKind.NotFound],
		[new Error('no such stream: x'), ErrorKind.NotFound],
		[apiError(400, 'invalidValue'), ErrorKind.InvalidArgument],
		[Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }), ErrorKind.Transient],
		[new Error('something else'), ErrorKind.Other],
		['a string', ErrorKind.Other],
	])('%#', (err, kind) => {
		expect(classifyError(err).kind).toBe(kind);
	});

	test('message includes the YouTube reason', () => {
		expect(classifyError(apiError(400, 'invalidScheduledStartTime', 'bad time')).message).toContain(
			'invalidScheduledStartTime'
		);
	});
});

describe('withRetry', () => {
	test('returns the first success without retrying', async () => {
		const fn = vi.fn().mockResolvedValue('ok');
		await expect(withRetry(fn, 2, 1)).resolves.toBe('ok');
		expect(fn).toHaveBeenCalledTimes(1);
	});

	test('retries transient errors', async () => {
		const fn = vi.fn().mockRejectedValueOnce(apiError(503, 'backendError')).mockResolvedValue('ok');
		await expect(withRetry(fn, 2, 1)).resolves.toBe('ok');
		expect(fn).toHaveBeenCalledTimes(2);
	});

	test('gives up after the allowed retries', async () => {
		const fn = vi.fn().mockRejectedValue(apiError(503, 'backendError'));
		await expect(withRetry(fn, 2, 1)).rejects.toThrow();
		expect(fn).toHaveBeenCalledTimes(3);
	});

	test('does not retry permanent errors', async () => {
		const fn = vi.fn().mockRejectedValue(apiError(400, 'invalidValue'));
		await expect(withRetry(fn, 5, 1)).rejects.toThrow();
		expect(fn).toHaveBeenCalledTimes(1);
	});

	test('0 retries means one attempt', async () => {
		const fn = vi.fn().mockRejectedValue(apiError(503, 'backendError'));
		await expect(withRetry(fn, 0, 1)).rejects.toThrow();
		expect(fn).toHaveBeenCalledTimes(1);
	});
});
