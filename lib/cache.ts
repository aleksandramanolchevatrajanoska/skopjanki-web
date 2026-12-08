/**
 * Cache headers for pictures served from the database. `s-maxage` lets Vercel's CDN keep a copy, so a
 * picture leaves our server once instead of on every visit (each copy counts against the plan's
 * "Fast Origin Transfer"). A URL with a version (?v=…) never changes, so it can be kept for a year.
 */
export const CACHE_FOREVER = "public, max-age=31536000, s-maxage=31536000, immutable";
/** For a picture whose URL stays the same when it is replaced: fresh within an hour, served from the CDN meanwhile. */
export const CACHE_HOUR = "public, max-age=3600, s-maxage=3600, stale-while-revalidate=86400";
