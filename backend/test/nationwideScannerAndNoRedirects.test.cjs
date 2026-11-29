const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cheerio = require('cheerio');

const { extractEventsFromPage } = require('../src/services/discovery/EventExtractor');
const { DEFAULT_PUBLIC_SOURCES } = require('../src/services/discovery/SearchConnector');
const workerMod = require('../src/services/discovery/ScheduledDiscoveryWorker');

test('DEFAULT_PUBLIC_SOURCES covers multiple Kenyan regions without RSS news or broken 401 feeds', () => {
    const eventSources = DEFAULT_PUBLIC_SOURCES.filter(s => s.type === 'event');
    assert.ok(eventSources.length >= 8, `Expected >= 8 nationwide Kenyan event sources, got ${eventSources.length}`);

    const urls = eventSources.map(s => s.url).join(' ');
    for (const region of ['nairobi', 'mombasa', 'kisumu', 'nakuru', 'eldoret', 'naivasha', 'diani', 'kilifi']) {
        assert.ok(urls.toLowerCase().includes(region), `Expected nationwide scanner to include ${region}`);
    }

    assert.equal(
        eventSources.some(s => s.adapter === 'rss' || /news\.google\.com/i.test(s.url)),
        false,
        'Event sources must not include Google News RSS feeds'
    );
    assert.equal(
        eventSources.some(s => /api\.quicket\.co\.za|tickets\.dev/i.test(s.url)),
        false,
        'Broken HTTP 401 API sources must not be in default sources'
    );
});

test('EventExtractor parses AllEvents structured cards across Kenyan cities and rejects junk headings', async () => {
    const html = `
        <html><body>
            <h1>Events in Mombasa</h1>
            <h2>Login</h2>
            <ul>
                <li class="event-card event-card-link" data-link="https://allevents.in/mombasa/coastal-jazz-festival/2000123456">
                    <div class="banner-cont" style="background:url('https://cdn2.allevents.in/thumbs/thumb67001.avif') center/cover;"></div>
                    <div class="meta">
                        <div class="title"><h3>Coastal Jazz &amp; Swahili Night</h3></div>
                        <div class="date">Fri, 18 Dec, 2026 - 07:00 PM</div>
                        <div class="location">Fort Jesus Grounds, Mombasa</div>
                    </div>
                </li>
                <li class="event-card event-card-link" data-link="https://allevents.in/mombasa/diani-beach-marathon/2000999888">
                    <div class="banner-cont lazy" data-src="https://cdn-ip.allevents.in/banners/diani-marathon.avif"></div>
                    <img class="avatar-img" data-src="https://lh3.googleusercontent.com/attendee-avatar" alt="Attendee" />
                    <div class="meta">
                        <div class="title"><h3>Diani Beach Sunset Marathon</h3></div>
                        <div class="date">Sat, 19 Dec, 2026 - 06:30 AM</div>
                        <div class="location">Diani Beach, Kwale</div>
                    </div>
                </li>
                <li class="event-card event-card-link" data-link="https://allevents.in/mombasa/login/111">
                    <div class="title"><h3>Login</h3></div>
                    <div class="date">Sat, 19 Dec, 2026 - 08:00 PM</div>
                </li>
                <li class="event-card event-card-link" data-link="https://allevents.in/mombasa/events-in-mombasa/222">
                    <div class="title"><h3>Events in Mombasa</h3></div>
                    <div class="date">Sat, 19 Dec, 2026 - 08:00 PM</div>
                </li>
            </ul>
        </body></html>
    `;

    const $ = cheerio.load(html);
    const events = await extractEventsFromPage(
        { ok: true, $, finalUrl: 'https://allevents.in/mombasa/all', jsonLd: [], openGraph: {} },
        { name: 'AllEvents Mombasa & Coast', url: 'https://allevents.in/mombasa/all' }
    );
    assert.equal(events.length, 2, 'Should extract 2 clean events and skip junk headings');
    const ev = events[0];
    assert.equal(ev.name, 'Coastal Jazz & Swahili Night');
    assert.equal(ev.county, 'Mombasa');
    assert.equal(ev.venue, 'Fort Jesus Grounds, Mombasa');
    assert.equal(ev.image?.url, 'https://cdn2.allevents.in/thumbs/thumb67001.avif');
    assert.ok(ev.startsAt instanceof Date && !Number.isNaN(ev.startsAt.getTime()));
    assert.equal(ev.startsAt.toISOString(), '2026-12-18T16:00:00.000Z');

    const ev2 = events[1];
    assert.equal(ev2.name, 'Diani Beach Sunset Marathon');
    assert.equal(ev2.image?.url, 'https://cdn-ip.allevents.in/banners/diani-marathon.avif');
});

test('Storefront has zero external ticket redirect links and uses on-site inquiry/claim buttons', () => {
    const indexHtml = fs.readFileSync(path.resolve(__dirname, '../../frontend/index.html'), 'utf8');
    const appJs = fs.readFileSync(path.resolve(__dirname, '../../frontend/app.js'), 'utf8');
    const catalogJs = fs.readFileSync(path.resolve(__dirname, '../../frontend/frontend-angular/src/kenya-event-catalog.js'), 'utf8');
    const discoveredJs = fs.readFileSync(path.resolve(__dirname, '../../frontend/discovered-marketplace.js'), 'utf8');

    assert.equal(indexHtml.includes('id="ts-external-link"'), false, 'index.html must not contain #ts-external-link');
    assert.equal(indexHtml.includes('Get Official Tickets'), false, 'index.html must not contain outbound Get Official Tickets link');
    assert.ok(indexHtml.includes('id="ts-btn-concierge-tickets"'), 'index.html should render on-site Request Tickets via Ticketsassa button');
    assert.ok(indexHtml.includes('id="ts-btn-claim-event"'), 'index.html should render on-site Sell Tickets Here button');

    assert.equal(appJs.includes('ts-external-link'), false, 'app.js must not populate #ts-external-link');
    assert.ok(appJs.includes('function requestConciergeTickets()'), 'app.js must define requestConciergeTickets');
    assert.ok(appJs.includes('function claimEventToSell()'), 'app.js must define claimEventToSell');
    assert.equal(catalogJs.includes('Via ${'), false, 'Catalog cards should not advertise external competitor sources');
    assert.equal(discoveredJs.includes('ev.ticketPurchaseUrl'), false, 'discovered-marketplace.js must not use external ticketPurchaseUrl');
});

test('Cloudflare Worker exports scheduled wake-up cron handler without template literals and backend exports catch-up worker', () => {
    const workerJs = fs.readFileSync(path.resolve(__dirname, '../../frontend/worker.js'), 'utf8');
    assert.ok(workerJs.includes('async scheduled(event, env, ctx)'), 'worker.js must export scheduled() handler');
    assert.ok(workerJs.includes("'/api/health'"), 'worker.js scheduled() must ping /api/health to trigger catch-up scan');
    assert.equal(workerJs.includes('`'), false, 'worker.js must not contain backticks for safe CF API deployment');
    assert.equal(workerJs.includes('${'), false, 'worker.js must not contain ${ template interpolation');
    assert.equal(typeof workerMod.maybeRunCatchUpDiscovery, 'function');
});
