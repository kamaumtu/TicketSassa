const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

const { eventExpiresAtMs, isEventExpired, isRssNewsListing, expirePastEvents } = require('../src/services/eventExpiration');
const { createEventCatalog } = require('../src/config/eventCatalog');
const { collection } = require('../src/services/commerceDb');

test('eventExpiration expires events accurately based on endsAt, dateOnly, and startsAt', () => {
    const now = Date.parse('2026-12-05T15:00:00.000Z');

    // Future startsAt -> active
    assert.equal(isEventExpired({ startsAt: '2026-12-05T16:00:00.000Z' }, now), false);

    // Past startsAt with no endsAt -> expired
    assert.equal(isEventExpired({ startsAt: '2026-12-05T14:59:59.000Z' }, now), true);

    // Past startsAt, but future endsAt (multi-hour / multi-day event still running) -> active
    assert.equal(isEventExpired({
        startsAt: '2026-12-05T10:00:00.000Z',
        endsAt: '2026-12-05T20:00:00.000Z'
    }, now), false);

    // Past endsAt -> expired
    assert.equal(isEventExpired({
        startsAt: '2026-12-05T10:00:00.000Z',
        endsAt: '2026-12-05T14:00:00.000Z'
    }, now), true);

    // dateOnly event on the same calendar day stays active until end of day (+24h)
    assert.equal(isEventExpired({
        startsAt: '2026-12-05T00:00:00.000Z',
        dateOnly: true
    }, now), false);
    assert.equal(isEventExpired({
        startsAt: '2026-12-04T00:00:00.000Z',
        dateOnly: true
    }, now), true);

    assert.equal(eventExpiresAtMs({ startsAt: '2026-12-10T18:00:00.000Z' }), Date.parse('2026-12-10T18:00:00.000Z'));
});

test('isRssNewsListing flags Google News RSS headlines and allows genuine event platforms', () => {
    assert.equal(isRssNewsListing({ id: 'rss-ev:abc123', source: 'Google News Kenya Events RSS' }), true);
    assert.equal(isRssNewsListing({ discoverySource: 'Google News Kenya Concerts & Festivals RSS' }), true);
    assert.equal(isRssNewsListing({ sourceUrl: 'https://news.google.com/rss/articles/xyz' }), true);

    assert.equal(isRssNewsListing({ id: 'soldoutafrica:/pwani-food-festival', source: 'SoldOut Africa', sourceUrl: 'https://soldoutafrica.com/pwani-food-festival' }), false);
    assert.equal(isRssNewsListing({ id: 'quicket:123', source: 'Quicket', sourceUrl: 'https://www.quicket.co.ke/events/123' }), false);
    assert.equal(isRssNewsListing({ id: 'org-1', source: 'Organizer Published' }), false);
});

test('eventCatalog removes hardcoded static ticketsasa events, blocks external M-Pesa checkout, and auto-expires past events', async () => {
    const futureId = 'test-org-future-' + randomUUID();
    const pastId = 'test-org-past-' + randomUUID();
    const futureIso = new Date(Date.now() + 7 * 86400000).toISOString();
    const pastIso = new Date(Date.now() - 2 * 3600000).toISOString();

    await collection('commerce_events').insertMany([
        {
            _id: futureId,
            id: futureId,
            title: 'Live Direct Organizer Show',
            venue: 'KICC, Nairobi',
            description: 'Direct organizer event',
            status: 'published',
            salesOpen: new Date(Date.now() - 3600000).toISOString(),
            salesClose: futureIso,
            startsAt: futureIso,
            tiers: [{ tierKey: futureId + '-1', title: 'Regular', eventId: futureId, eventTitle: 'Live Direct Organizer Show', priceKes: 1500, remainingAllocation: 100, published: true, designatedGate: 'Gate A' }]
        },
        {
            _id: pastId,
            id: pastId,
            title: 'Ended Organizer Show',
            venue: 'Carnivore, Nairobi',
            description: 'Should expire automatically',
            status: 'published',
            salesOpen: new Date(Date.now() - 7200000).toISOString(),
            salesClose: pastIso,
            startsAt: pastIso,
            tiers: [{ tierKey: pastId + '-1', title: 'Regular', eventId: pastId, eventTitle: 'Ended Organizer Show', priceKes: 1000, remainingAllocation: 50, published: true, designatedGate: 'Gate A' }]
        }
    ]);

    const extFutureIso = new Date(Date.now() + 5 * 86400000).toISOString();
    await collection('event_catalogs').replaceOne(
        { _id: 'https://soldoutafrica.com/events' },
        {
            _id: 'https://soldoutafrica.com/events',
            updatedAt: new Date().toISOString(),
            stale: false,
            events: [
                {
                    id: 'soldoutafrica:/real-ext-show',
                    title: 'Real External Concert',
                    startsAt: extFutureIso,
                    venue: 'Uhuru Gardens',
                    city: 'Nairobi',
                    source: 'SoldOut Africa',
                    sourceUrl: 'https://soldoutafrica.com/real-ext-show',
                    imageUrl: 'https://soldoutafrica.com/poster.jpg',
                    price: { amount: 2500, currency: 'KES' }
                },
                {
                    id: 'soldoutafrica:/expired-ext-show',
                    title: 'Already Expired External Concert',
                    startsAt: pastIso,
                    venue: 'Uhuru Gardens',
                    city: 'Nairobi',
                    source: 'SoldOut Africa',
                    sourceUrl: 'https://soldoutafrica.com/expired-ext-show',
                    price: { amount: 2500, currency: 'KES' }
                }
            ]
        },
        { upsert: true }
    );

    try {
        await expirePastEvents({ force: true });
        const expiredDoc = await collection('commerce_events').findOne({ _id: pastId });
        assert.equal(expiredDoc?.status, 'expired', 'Past organizer event should be marked expired automatically');

        const catalog = createEventCatalog({ providers: [] });
        const result = await catalog.get();

        // Zero hardcoded static ticketsasa-* events
        assert.equal(result.events.some(e => String(e.id).startsWith('ticketsasa-')), false, 'Static ticketsasaEvents must not appear');

        // Future organizer event has direct M-Pesa checkout enabled
        const orgEv = result.events.find(e => e.id === futureId);
        assert.ok(orgEv, 'Future organizer event must appear');
        assert.equal(orgEv.checkout, true);
        assert.equal(orgEv.isExternal, false);
        assert.ok(orgEv.tiers.length === 1);

        // Past organizer event is hidden
        assert.equal(result.events.some(e => e.id === pastId), false, 'Expired organizer event must not appear');

        // External future event is listed as discovery-only with NO M-Pesa tiers
        const extEv = result.events.find(e => e.id === 'soldoutafrica:/real-ext-show');
        assert.ok(extEv, 'Future external event should appear as discovery listing');
        assert.equal(extEv.isExternal, true);
        assert.equal(extEv.checkout, false);
        assert.equal(extEv.tiers.length, 0);
        assert.equal(extEv.sourceUrl, null, 'Public catalog must never expose external redirect URLs');
        assert.equal(extEv.originalUrl, null);
        assert.equal(extEv.ticketPurchaseUrl, null);

        // Expired external event is hidden
        assert.equal(result.events.some(e => e.id === 'soldoutafrica:/expired-ext-show'), false, 'Expired external event must not appear');

        // Sliders are built dynamically from active live events, never hardcoded static items
        assert.equal(result.sliders.some(s => String(s.eventId).startsWith('ticketsasa-')), false);
        assert.ok(result.sliders.length >= 1);
    } finally {
        await collection('commerce_events').deleteMany({ _id: futureId }).catch(() => {});
        await collection('commerce_events').deleteMany({ _id: pastId }).catch(() => {});
        await collection('event_catalogs').deleteMany({ _id: 'https://soldoutafrica.com/events' }).catch(() => {});
    }
});
