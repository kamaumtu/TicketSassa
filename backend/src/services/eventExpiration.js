const { isConnected } = require('../config/db');
const { collection } = require('./commerceDb');

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Returns the exact UTC timestamp (ms) when an event expires.
 * - If endsAt is provided and >= startsAt, expires at endsAt.
 * - Else if dateOnly is true, expires at the end of the indicated day (startsAt + 24h).
 * - Else expires at startsAt.
 */
function eventExpiresAtMs(event) {
    if (!event || typeof event !== 'object') return NaN;
    const startMs = Date.parse(event.startsAt || event.eventDate || '');
    const endMs = event.endsAt ? Date.parse(event.endsAt) : NaN;
    if (Number.isFinite(endMs) && (!Number.isFinite(startMs) || endMs >= startMs)) {
        return endMs;
    }
    if (!Number.isFinite(startMs)) return NaN;
    if (event.dateOnly === true) return startMs + DAY_MS;
    return startMs;
}

function isEventExpired(event, now = Date.now()) {
    const expMs = eventExpiresAtMs(event);
    if (!Number.isFinite(expMs)) return true;
    return expMs <= now;
}

function isRssNewsListing(event) {
    if (!event || typeof event !== 'object') return false;
    const id = String(event.id || event.externalId || '').toLowerCase();
    const source = String(event.discoverySource || event.source || '').toLowerCase();
    const url = String(event.sourceUrl || event.originalUrl || event.ticketPurchaseUrl || '').toLowerCase();
    if (id.startsWith('rss-ev:')) return true;
    if (source.includes('google news') || /\brss\b/.test(source)) return true;
    if (url.includes('news.google.com/')) return true;
    return false;
}

let lastSweepAt = 0;

/**
 * Sweeps past events in MongoDB (and fallback store):
 * 1. Marks published organizer events in `commerce_events` whose indicated date has passed as `status: 'expired'`.
 * 2. Marks past `DiscoveredEvent` records as `expired: true` and rejects RSS news headlines so they never show as bookable events.
 */
async function expirePastEvents({ force = false, now = Date.now() } = {}) {
    if (!force && now - lastSweepAt < 60_000) {
        return { skipped: true, expiredOrganizerCount: 0, expiredDiscoveredCount: 0, rejectedRssCount: 0 };
    }
    lastSweepAt = now;
    const nowIso = new Date(now).toISOString();
    const nowDate = new Date(now);
    let expiredOrganizerCount = 0;
    let expiredDiscoveredCount = 0;
    let rejectedRssCount = 0;

    try {
        const docs = await collection('commerce_events').find(
            { $or: [{ status: 'published' }, { status: { $exists: false } }] },
            { projection: { _id: 1, id: 1, startsAt: 1, endsAt: 1, dateOnly: 1, status: 1 } }
        ).toArray().catch(() => []);

        const toExpireIds = docs
            .filter(ev => isEventExpired(ev, now))
            .map(ev => ev._id ?? ev.id)
            .filter(Boolean);

        if (toExpireIds.length) {
            const col = collection('commerce_events');
            if (typeof col.updateMany === 'function') {
                const res = await col.updateMany(
                    { _id: { $in: toExpireIds } },
                    { $set: { status: 'expired', expiredAt: nowIso } }
                ).catch(() => ({ modifiedCount: 0 }));
                expiredOrganizerCount = res?.modifiedCount ?? toExpireIds.length;
            } else {
                for (const id of toExpireIds) {
                    const res = await col.updateOne(
                        { _id: id },
                        { $set: { status: 'expired', expiredAt: nowIso } }
                    ).catch(() => ({ modifiedCount: 0 }));
                    if (res?.modifiedCount) expiredOrganizerCount++;
                }
            }
        }
    } catch {}

    if (isConnected()) {
        try {
            const { DiscoveredEvent } = require('../models/automation');
            const [expRes, rssRes] = await Promise.all([
                DiscoveredEvent.updateMany(
                    {
                        expired: { $ne: true },
                        $or: [
                            { endsAt: { $ne: null, $lte: nowDate } },
                            { endsAt: null, startsAt: { $lte: nowDate } }
                        ]
                    },
                    { $set: { expired: true, availabilityStatus: 'expired' } }
                ).catch(() => ({ modifiedCount: 0 })),
                DiscoveredEvent.updateMany(
                    {
                        approvalStatus: { $ne: 'rejected' },
                        $or: [
                            { externalId: /^rss-ev:/i },
                            { discoverySource: /google news|\brss\b/i },
                            { originalUrl: /news\.google\.com\//i }
                        ]
                    },
                    { $set: { approvalStatus: 'rejected', expired: true } }
                ).catch(() => ({ modifiedCount: 0 }))
            ]);
            expiredDiscoveredCount = expRes?.modifiedCount || 0;
            rejectedRssCount = rssRes?.modifiedCount || 0;
        } catch {}
    }

    return { skipped: false, expiredOrganizerCount, expiredDiscoveredCount, rejectedRssCount };
}

module.exports = {
    eventExpiresAtMs,
    isEventExpired,
    isRssNewsListing,
    expirePastEvents
};
