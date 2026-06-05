import { Request, Response, NextFunction } from 'express';

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

/**
 * Simple in-memory rate limiter (no external dependencies).
 * Uses a sliding-window counter per IP address.
 */
export function createRateLimiter(opts: {
  windowMs?: number;
  maxRequests?: number;
  message?: string;
}) {
  const windowMs = opts.windowMs ?? 60_000;
  const maxRequests = opts.maxRequests ?? 60;
  const message = opts.message ?? 'Too many requests, please try again later';

  const entries = new Map<string, RateLimitEntry>();

  // Periodic cleanup of expired entries (every 5 minutes)
  setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of entries) {
      if (now > entry.resetAt) entries.delete(key);
    }
  }, 300_000).unref();

  return (req: Request, res: Response, next: NextFunction) => {
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();

    let entry = entries.get(key);
    if (!entry || now > entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      entries.set(key, entry);
    }

    entry.count++;

    // Set rate-limit headers
    res.setHeader('X-RateLimit-Limit', maxRequests);
    res.setHeader('X-RateLimit-Remaining', Math.max(0, maxRequests - entry.count));
    res.setHeader('X-RateLimit-Reset', Math.ceil(entry.resetAt / 1000));

    if (entry.count > maxRequests) {
      const retryAfter = Math.ceil((entry.resetAt - now) / 1000);
      res.setHeader('Retry-After', retryAfter);
      res.status(429).json({ error: message, retryAfter });
      return;
    }

    next();
  };
}

/**
 * Stricter rate limiter for generation endpoints (GPU-intensive).
 * Limits concurrent generation requests per user.
 */
export function createGenerationLimiter(opts: {
  maxConcurrent?: number;
  message?: string;
}) {
  const maxConcurrent = opts.maxConcurrent ?? 4;
  const message = opts.message ?? 'Too many concurrent generation requests';
  const activeRequests = new Map<string, number>();

  return (req: Request, res: Response, next: NextFunction) => {
    const key = (req as any).user?.id || req.ip || 'unknown';
    const current = activeRequests.get(key) || 0;

    if (current >= maxConcurrent) {
      res.status(429).json({ error: message, activeRequests: current });
      return;
    }

    activeRequests.set(key, current + 1);

    const origEnd = res.end.bind(res);
    res.end = function (...args: any[]) {
      const after = (activeRequests.get(key) || 1) - 1;
      if (after <= 0) {
        activeRequests.delete(key);
      } else {
        activeRequests.set(key, after);
      }
      return origEnd(...args);
    } as any;

    next();
  };
}
