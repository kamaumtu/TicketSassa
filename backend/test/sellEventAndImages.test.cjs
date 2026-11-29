const test = require('node:test');
const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const { resolve } = require('node:path');

const { CATEGORY_PLACEHOLDER_IMAGES } = require('../src/services/automation/kenyaCounties');
const { validateSubmissionPayload, normalizePhone } = require('../src/routes/eventSubmissionRoutes');
const { EventSubmission } = require('../src/models/EventSubmission');
const { isRssNewsListing } = require('../src/services/eventExpiration');

const REUSED_POSTERS = [
    'GAzVjovyNO-1794384397',
    'QZGqWDTxBF-1791963807',
    'SzYy0XWlBI-1792688119',
    'DzLV4G9UWo-1790859483',
    'g4Gi3xRTDO-1793174308',
    'aeIvhrxstM-1793471602',
    '61JOc0e8b5-1793268189',
    'lheAq1Zpc0-1794303741',
    'back-and-forth-party',
    'back-to-rock-5'
];

test('CATEGORY_PLACEHOLDER_IMAGES never reuse another event poster and all files exist on disk', () => {
    const frontendDir = resolve(__dirname, '..', '..', 'frontend');
    for (const [cat, meta] of Object.entries(CATEGORY_PLACEHOLDER_IMAGES)) {
        assert.ok(meta?.url, `Missing placeholder URL for ${cat}`);
        for (const banned of REUSED_POSTERS) {
            assert.equal(meta.url.includes(banned), false, `${cat} must not reuse event poster ${banned}`);
        }
        const abs = resolve(frontendDir, meta.url.replace(/^\//, ''));
        assert.ok(existsSync(abs), `Placeholder file missing on disk for ${cat}: ${abs}`);
    }
});

test('isRssNewsListing also filters legacy static ticketsasa-* IDs', () => {
    assert.equal(isRssNewsListing({ id: 'ticketsasa-pawsh-sundays', source: 'Ticketsasa' }), true);
    assert.equal(isRssNewsListing({ externalId: 'ticketsasa-back-to-rock-5' }), true);
});

test('validateSubmissionPayload validates Sell Your Event submissions cleanly', () => {
    const now = Date.parse('2026-12-01T10:00:00.000Z');
    const futureStart = '2026-12-20T16:00:00+03:00';
    const futureEnd = '2026-12-20T23:00:00+03:00';

    assert.equal(normalizePhone('0712 345 678'), '254712345678');
    assert.equal(normalizePhone('+254 110 222 333'), '254110222333');
    assert.equal(normalizePhone('12345'), null);

    const valid = validateSubmissionPayload({
        organizerName: 'Jane Wanjiku',
        organization: 'Nairobi Live',
        organizerEmail: 'jane@nairobilive.co.ke',
        organizerPhone: '0712345678',
        title: 'Westlands Afro-Fusion Live',
        category: 'Concerts & Music Festivals',
        county: 'Nairobi',
        venue: 'KICC Grounds',
        startsAt: futureStart,
        endsAt: futureEnd,
        description: 'An evening of live Kenyan afro-fusion bands, food stalls, and sunset performances.',
        image: 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4',
        tiers: [
            { title: 'Early Bird', priceKes: 1200, capacity: 200, gate: 'Gate A' },
            { title: 'VIP', priceKes: 3500, capacity: 50, gate: 'Gate B' }
        ]
    }, now);

    assert.equal(valid.error, undefined);
    assert.equal(valid.data.organizerPhone, '254712345678');
    assert.equal(valid.data.tiers.length, 2);

    const doc = new EventSubmission({ submissionRef: 'SUB-TEST01', ...valid.data });
    assert.equal(doc.validateSync(), undefined);

    // Rejects past date
    const past = validateSubmissionPayload({
        ...valid.data,
        organizerPhone: '0712345678',
        startsAt: '2026-11-20T16:00:00+03:00',
        endsAt: null
    }, now);
    assert.match(past.error || '', /future/i);

    // Rejects end date before start date
    const badEnd = validateSubmissionPayload({
        ...valid.data,
        organizerPhone: '0712345678',
        startsAt: futureStart,
        endsAt: '2026-12-19T10:00:00+03:00'
    }, now);
    assert.match(badEnd.error || '', /after/i);

    // Rejects SVG data URI
    const badImg = validateSubmissionPayload({
        ...valid.data,
        organizerPhone: '0712345678',
        startsAt: futureStart,
        endsAt: futureEnd,
        image: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='
    }, now);
    assert.match(badImg.error || '', /JPEG, PNG, or WebP/i);
});
