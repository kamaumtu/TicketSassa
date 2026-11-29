const { createHash } = require('node:crypto');
const { detectCounty, classifyEventCategory } = require('../automation/kenyaCounties');
const { cleanDescription, cleanTitle } = require('./DescriptionProcessor');
const { extractImage, resolveUrl } = require('./ImageExtractor');
const { extractJsonLdOffers, normalizeListingPrice } = require('./PriceExtractor');

function stableId(prefix, uniqueKey) {
    return prefix + ':' + createHash('sha1').update(String(uniqueKey)).digest('hex').slice(0, 20);
}

const JUNK_HEADING_PATTERN = /^(?:login|log\s*in|sign\s*in|sign\s*up|register|menu|search|filter|events\s+in\s+.+|upcoming\s+events|all\s+events|popular\s+events|discover\s+events|browse\s+events|categories|home|about|contact|privacy|terms|cookies|help|faq)$/i;

function isJunkHeading(title) {
    const clean = String(title || '').trim();
    if (!clean || clean.length < 4 || clean.length > 140) return true;
    return JUNK_HEADING_PATTERN.test(clean);
}

function parseAllEventsDate(raw, nowMs = Date.now()) {
    if (!raw) return null;
    // Examples: "Fri, 18 Dec, 2026 - 02:00 PM" or "Sat, 05 Dec, 2026"
    const normalized = String(raw)
        .replace(/\s*-\s*/g, ' ')
        .replace(/,\s*(202\d)/g, ' $1')
        .replace(/^[A-Za-z]{3},\s*/i, '')
        .replace(/\s+/g, ' ')
        .trim();
    let ms = Date.parse(normalized + ' GMT+0300');
    if (!Number.isFinite(ms)) ms = Date.parse(normalized);
    if (!Number.isFinite(ms)) return null;
    return ms > nowMs ? new Date(ms) : null;
}

function extractCssBgUrl(styleAttr = '') {
    const m = /url\(\s*['"]?(https?:\/\/[^'")\s]+)['"]?\s*\)/i.exec(String(styleAttr || ''));
    return m ? m[1] : '';
}

function parseDateSafe(raw) {
    if (!raw) return null;
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? new Date(ms) : null;
}

async function extractEventsFromPage(crawlResult, source) {
    if (!crawlResult?.ok) return [];
    const { $, jsonLd = [], openGraph = {}, finalUrl } = crawlResult;
    const nowMs = Date.now();
    const candidates = [];
    const seenUrls = new Set();

    // 1. JSON-LD Schema.org Event nodes
    for (const node of jsonLd) {
        const types = Array.isArray(node['@type']) ? node['@type'] : [node['@type']];
        if (!types.some(t => /Event$/i.test(String(t || '')))) continue;

        const name = cleanTitle(node.name);
        if (!name || name.length < 3) continue;

        const startsAt = parseDateSafe(node.startDate);
        if (!startsAt || startsAt.getTime() <= nowMs) continue;
        const endsAt = parseDateSafe(node.endDate);

        if (/EventCancelled|EventPostponed/i.test(String(node.eventStatus || ''))) continue;

        const origUrl = resolveUrl(node.url || finalUrl, finalUrl) || finalUrl;
        seenUrls.add(origUrl);

        const venue = cleanTitle(node.location?.name || node.location?.address?.streetAddress || '');
        const town = cleanTitle(node.location?.address?.addressLocality || '');
        const addressCountry = String(node.location?.address?.addressCountry || '').toUpperCase();
        const combinedGeo = [name, venue, town, node.location?.address?.addressRegion].join(' ');
        if (addressCountry && !['KE', 'KENYA'].includes(addressCountry) && !/kenya|nairobi|mombasa|kilifi|kisumu|nakuru|eldoret|diani/i.test(combinedGeo)) {
            continue;
        }

        const county = detectCounty(combinedGeo);
        const category = classifyEventCategory([node['@type'], name, node.description, venue].join(' '));
        const organizer = cleanTitle(node.organizer?.name || venue || county || 'Event Organizer');
        const description = cleanDescription(node.description || openGraph['og:description'], `${name} in ${venue || county}`);

        const rawOffers = extractJsonLdOffers(node.offers);
        const priceInfo = await normalizeListingPrice({ offers: rawOffers, rawText: node.description || '' });

        const image = extractImage({
            jsonLdImages: node.image,
            ogImage: origUrl === finalUrl ? openGraph['og:image'] : ''
        }, { category, baseUrl: origUrl, sourceName: source.name, attribution: organizer });

        const ticketCategories = priceInfo.offers.map(o => ({
            name: o.name,
            priceKes: o.priceKes,
            priceType: o.priceKes != null ? 'verified' : 'unavailable',
            capacity: 0
        }));

        candidates.push({
            externalId: stableId('web-ev', origUrl + '|' + name + '|' + startsAt.toISOString().slice(0, 10)),
            name,
            description,
            category,
            startsAt,
            endsAt,
            county,
            town: town || county,
            venue: venue || town || county,
            organizer,
            originalUrl: origUrl,
            ticketPurchaseUrl: origUrl,
            ticketCategories,
            confirmedPriceKes: priceInfo.priceKes,
            estimatedPriceKes: null,
            priceType: priceInfo.priceKes != null ? 'verified' : 'unavailable',
            image,
            discoverySource: source.name,
            authorizedToSell: false
        });
    }

    // 1b. Structured Event Cards (e.g. AllEvents city directories: li.event-card[data-link])
    if ($ && candidates.length === 0) {
        const structuredCards = $('li.event-card[data-link], .event-card[data-link]').slice(0, 40).toArray();
        for (const el of structuredCards) {
            const card = $(el);
            const heading = cleanTitle(card.find('.title h3, .title, h3').first().text());
            if (isJunkHeading(heading)) continue;

            const rawDate = card.find('.date').first().text().trim() || card.find('time').first().attr('datetime') || '';
            const startsAt = parseAllEventsDate(rawDate, nowMs) || parseDateSafe(rawDate);
            if (!startsAt || startsAt.getTime() <= nowMs) continue;

            const rawHref = card.attr('data-link') || card.find('a[href]').first().attr('href') || finalUrl;
            const origUrl = resolveUrl(rawHref, finalUrl) || finalUrl;
            if (seenUrls.has(origUrl + '|' + heading)) continue;
            seenUrls.add(origUrl + '|' + heading);

            const venue = cleanTitle(card.find('.location, .subtitle').first().text()) || '';
            const geoHint = [venue, heading, source.name, finalUrl].filter(Boolean).join(' ');
            const county = detectCounty(geoHint);
            const category = classifyEventCategory([heading, venue, source.name].join(' '));
            const cardText = card.text().replace(/\s+/g, ' ').trim();
            const priceInfo = await normalizeListingPrice({ rawText: cardText });

            const bannerEl = card.find('.banner-cont').first();
            const bgUrl = extractCssBgUrl(bannerEl.attr('style') || '') || bannerEl.attr('data-src') || bannerEl.attr('data-bg') || '';
            const nonAvatarImg = card.find('img:not(.avatar-img)').first();
            const imgSrc = bgUrl || nonAvatarImg.attr('src') || nonAvatarImg.attr('data-src') || '';
            const image = extractImage({
                domImages: imgSrc ? [imgSrc] : []
            }, { category, baseUrl: finalUrl, sourceName: source.name });

            candidates.push({
                externalId: stableId('web-ev', origUrl + '|' + heading + '|' + startsAt.toISOString().slice(0, 10)),
                name: heading,
                description: cleanDescription(`${heading} at ${venue || county}, Kenya. Scheduled for ${rawDate || startsAt.toDateString()}.`, heading, 350),
                category,
                startsAt,
                endsAt: null,
                county,
                town: venue || county,
                venue: venue || county,
                organizer: venue || county || 'Event Organizer',
                originalUrl: origUrl,
                ticketPurchaseUrl: origUrl,
                ticketCategories: priceInfo.offers.map(o => ({ name: o.name, priceKes: o.priceKes, priceType: 'verified', capacity: 0 })),
                confirmedPriceKes: priceInfo.priceKes,
                estimatedPriceKes: null,
                priceType: priceInfo.priceKes != null ? 'verified' : 'unavailable',
                image,
                discoverySource: source.name,
                authorizedToSell: false
            });
        }
    }

    // 2. HTML Event Cards (Cheerio fallback when JSON-LD & structured event cards are not present)
    if ($ && candidates.length === 0) {
        const selectors = [
            'article',
            '.event-card',
            '.event-item',
            '.card'
        ].join(', ');

        const blocks = $(selectors).slice(0, 40).toArray();
        for (const el of blocks) {
            const card = $(el);
            const heading = cleanTitle(card.find('h1, h2, h3, h4, .title, [class*="title"]').first().text());
            if (isJunkHeading(heading)) continue;

            const cardText = card.text().replace(/\s+/g, ' ').trim();
            if (cardText.length < 15) continue;

            // Only accept cards that contain a parseable future date or time element
            const timeAttr = card.find('time').first().attr('datetime') || card.find('time').first().text();
            const dateMatch = cardText.match(/\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)?\s*\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s*(?:202[6-9])?/i);
            let startsAt = parseDateSafe(timeAttr);
            if (!startsAt && dateMatch) {
                const candidateStr = /202\d/.test(dateMatch[0]) ? dateMatch[0] : `${dateMatch[0]} ${new Date().getFullYear()}`;
                startsAt = parseDateSafe(candidateStr);
                if (startsAt && startsAt.getTime() < nowMs - 86400000) {
                    startsAt.setFullYear(startsAt.getFullYear() + 1);
                }
            }
            if (!startsAt || startsAt.getTime() <= nowMs) continue;

            const href = card.find('a[href]').first().attr('href') || finalUrl;
            const origUrl = resolveUrl(href, finalUrl) || finalUrl;
            if (seenUrls.has(origUrl + '|' + heading)) continue;
            seenUrls.add(origUrl + '|' + heading);

            const county = detectCounty(cardText);
            const category = classifyEventCategory(heading + ' ' + cardText);
            const priceInfo = await normalizeListingPrice({ rawText: cardText });

            const imgSrc = card.find('img').first().attr('src') || card.find('img').first().attr('data-src') || '';
            const image = extractImage({
                domImages: imgSrc ? [imgSrc] : []
            }, { category, baseUrl: finalUrl, sourceName: source.name });

            candidates.push({
                externalId: stableId('web-ev', origUrl + '|' + heading),
                name: heading,
                description: cleanDescription(cardText, heading, 350),
                category,
                startsAt,
                endsAt: null,
                county,
                town: county,
                venue: county,
                organizer: county || 'Event Organizer',
                originalUrl: origUrl,
                ticketPurchaseUrl: origUrl,
                ticketCategories: priceInfo.offers.map(o => ({ name: o.name, priceKes: o.priceKes, priceType: 'verified', capacity: 0 })),
                confirmedPriceKes: priceInfo.priceKes,
                estimatedPriceKes: null,
                priceType: priceInfo.priceKes != null ? 'verified' : 'unavailable',
                image,
                discoverySource: source.name,
                authorizedToSell: false
            });
        }
    }

    return candidates;
}

async function extractEventsFromRss(rssItems = [], source) {
    const out = [];
    const nowMs = Date.now();
    for (const item of rssItems.slice(0, 20)) {
        const name = cleanTitle(item.title).replace(/\s+-\s+[^-]+$/, '').trim();
        if (!name || name.length < 6) continue;
        const pubMs = Date.parse(item.pubDate || '');
        // Only treat RSS news/announcement items published recently (within last 21 days) about upcoming Kenyan events
        if (!Number.isFinite(pubMs) || nowMs - pubMs > 21 * 86400000) continue;

        const text = `${name} ${item.content || ''}`;
        if (!/event|concert|festival|marathon|show|summit|conference|match|tournament|cup|gala|party|tickets/i.test(text)) continue;

        // Try extracting an explicit future event date from title/snippet; if none, schedule verification 7 days ahead so admin can verify exact date
        const dateMatch = text.match(/\b\d{1,2}\s+(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s*,?\s*(?:202[6-9])?/i);
        let startsAt = null;
        let hasExactDate = false;
        if (dateMatch) {
            const candidateStr = /202\d/.test(dateMatch[0]) ? dateMatch[0] : `${dateMatch[0]} ${new Date().getFullYear()}`;
            const parsed = parseDateSafe(candidateStr);
            if (parsed && parsed.getTime() > nowMs) {
                startsAt = parsed;
                hasExactDate = true;
            }
        }
        if (!startsAt) startsAt = new Date(nowMs + 7 * 86400000);

        const county = detectCounty(text);
        const category = classifyEventCategory(text);
        const priceInfo = await normalizeListingPrice({ rawText: text });
        const origUrl = resolveUrl(item.link, 'https://news.google.com') || item.link;

        out.push({
            externalId: stableId('rss-ev', origUrl || name),
            name,
            description: cleanDescription(item.content || name, name),
            category,
            startsAt,
            endsAt: null,
            county,
            town: county,
            venue: hasExactDate ? county : `${county} (Verify exact venue/date on source)`,
            organizer: item.creator || source.name,
            originalUrl: origUrl,
            ticketPurchaseUrl: origUrl,
            ticketCategories: [],
            confirmedPriceKes: priceInfo.priceKes,
            estimatedPriceKes: null,
            priceType: priceInfo.priceKes != null ? 'verified' : 'unavailable',
            image: extractImage({ posterUrl: item.enclosureUrl }, { category, sourceName: source.name }),
            discoverySource: source.name,
            authorizedToSell: false,
            _missingExactDate: !hasExactDate
        });
    }
    return out;
}

module.exports = {
    extractEventsFromPage,
    extractEventsFromRss
};
