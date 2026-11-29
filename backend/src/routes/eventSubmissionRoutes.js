const express = require('express');
const { randomBytes, randomUUID } = require('node:crypto');
const { isConnected } = require('../config/db');
const { collection } = require('../services/commerceDb');
const { route } = require('../services/http');
const { isRemovedVenue } = require('../services/eventVisibility');
const { EventSubmission } = require('../models/EventSubmission');
const { AdminNotification } = require('../models/automation');
const { emitToAdmins } = require('../services/automation/socketHub');

const publicSubmissionRouter = express.Router();
const adminSubmissionRouter = express.Router();

const ALLOWED_GATES = new Set(['Gate A', 'Gate B', 'Gate C', 'Gate D']);

function normalizePhone(raw) {
    const digits = typeof raw === 'string' ? raw.trim().replace(/[\s()+-]/g, '') : '';
    const local = digits.replace(/^(254|0)/, '');
    if (!/^[17]\d{8}$/.test(local)) return null;
    return '254' + local;
}

function validateSubmissionPayload(body = {}, now = Date.now()) {
    const organizerName = typeof body.organizerName === 'string' ? body.organizerName.trim() : '';
    const organizerEmail = typeof body.organizerEmail === 'string' ? body.organizerEmail.trim().toLowerCase() : '';
    const organizerPhone = normalizePhone(body.organizerPhone);
    const organization = typeof body.organization === 'string' ? body.organization.trim().slice(0, 140) : '';
    const payoutMpesa = body.payoutMpesa ? (normalizePhone(body.payoutMpesa) || String(body.payoutMpesa).trim().slice(0, 30)) : (organizerPhone || '');

    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const category = typeof body.category === 'string' && body.category.trim() ? body.category.trim().slice(0, 80) : 'Concerts & Music Festivals';
    const county = typeof body.county === 'string' && body.county.trim() ? body.county.trim().slice(0, 80) : 'Nairobi';
    const venue = typeof body.venue === 'string' ? body.venue.trim() : '';
    const description = typeof body.description === 'string' ? body.description.trim() : '';
    const isFree = Boolean(body.isFree);

    if (!organizerName || organizerName.length > 120) return { error: 'Enter your full name (up to 120 characters).' };
    if (!organizerEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(organizerEmail)) return { error: 'Enter a valid email address.' };
    if (!organizerPhone) return { error: 'Enter a valid Kenyan mobile / WhatsApp number (e.g. 07XX XXX XXX).' };
    if (!title || title.length > 120) return { error: 'Enter an event name (up to 120 characters).' };
    if (!venue || venue.length > 160) return { error: 'Enter the event venue (up to 160 characters).' };
    if (isRemovedVenue({ venue })) return { error: 'This venue is currently unavailable.' };
    if (!description || description.length < 20 || description.length > 4000) {
        return { error: 'Describe your event in at least 20 characters (up to 4,000).' };
    }

    const startMs = Date.parse(body.startsAt);
    if (!Number.isFinite(startMs) || startMs <= now) {
        return { error: 'Choose a future start date and time for your event.' };
    }
    let endDate = null;
    if (body.endsAt) {
        const endMs = Date.parse(body.endsAt);
        if (!Number.isFinite(endMs) || endMs < startMs) {
            return { error: 'End date and time must be after the start date and time.' };
        }
        endDate = new Date(endMs);
    }

    let image = null;
    if (body.image) {
        const rawImg = typeof body.image === 'string' ? body.image.trim() : '';
        if (rawImg.length > 1400000 || !/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(rawImg)) {
            return { error: 'Upload a JPEG, PNG, or WebP event poster under 1 MB.' };
        }
        image = rawImg;
    }

    const rawTiers = Array.isArray(body.tiers) ? body.tiers : [];
    const tiers = [];
    if (isFree && !rawTiers.length) {
        tiers.push({
            title: 'Free RSVP Pass',
            priceKes: 0,
            capacity: Math.max(1, Math.min(100000, Math.round(Number(body.capacity) || 200))),
            gate: 'Gate A'
        });
    } else {
        if (!rawTiers.length || rawTiers.length > 8) {
            return { error: 'Add between 1 and 8 ticket tiers.' };
        }
        for (const t of rawTiers) {
            const tierTitle = typeof t?.title === 'string' ? t.title.trim() : '';
            const priceKes = isFree ? 0 : Math.round(Number(t?.priceKes));
            const capacity = Math.round(Number(t?.capacity));
            const gate = ALLOWED_GATES.has(t?.gate) ? t.gate : 'Gate A';
            if (!tierTitle || tierTitle.length > 80) return { error: 'Every ticket tier needs a name.' };
            if (!isFree && (!Number.isSafeInteger(priceKes) || priceKes < 1 || priceKes > 1000000)) {
                return { error: `Enter a valid whole-KES price for "${tierTitle}".` };
            }
            if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 100000) {
                return { error: `Enter a ticket capacity between 1 and 100,000 for "${tierTitle}".` };
            }
            tiers.push({ title: tierTitle, priceKes, capacity, gate });
        }
    }

    return {
        data: {
            organizerName,
            organizerEmail,
            organizerPhone,
            organization,
            payoutMpesa,
            title,
            category,
            county,
            venue,
            startsAt: new Date(startMs),
            endsAt: endDate,
            description,
            image,
            isFree,
            tiers
        }
    };
}

// ---------------------------------------------------------------------------
// PUBLIC ROUTE: POST /api/event-submissions
// ---------------------------------------------------------------------------
publicSubmissionRouter.post('/', express.json({ limit: '2mb' }), route(async (req, res) => {
    if (!isConnected()) {
        return res.status(503).json({ message: 'Event submission is temporarily unavailable because the database is offline.' });
    }
    const { data, error } = validateSubmissionPayload(req.body);
    if (error) return res.status(400).json({ message: error });

    const submissionRef = 'SUB-' + randomBytes(3).toString('hex').toUpperCase();
    const created = await EventSubmission.create({
        submissionRef,
        ...data,
        status: 'pending'
    });

    const notifMessage = `${data.organizerName}${data.organization ? ` (${data.organization})` : ''} submitted "${data.title}" at ${data.venue} (${submissionRef}).`;
    await AdminNotification.create({
        type: 'system',
        title: `New Event Submission: ${data.title}`,
        message: notifMessage,
        payload: {
            kind: 'event_submission',
            submissionRef,
            title: data.title,
            organizerName: data.organizerName,
            organizerPhone: data.organizerPhone,
            venue: data.venue
        },
        read: false
    }).catch(() => {});
    try {
        emitToAdmins('submission:new', {
            submissionRef,
            title: data.title,
            organizerName: data.organizerName,
            venue: data.venue,
            startsAt: data.startsAt.toISOString()
        });
    } catch {}

    res.status(201).json({
        success: true,
        submissionRef,
        status: created.status,
        message: `Event submitted (${submissionRef}). Our team will review and publish it live shortly.`
    });
}));

// ---------------------------------------------------------------------------
// ADMIN ROUTES: /api/admin/submissions
// ---------------------------------------------------------------------------
adminSubmissionRouter.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.get('X-Admin-Action') !== 'dashboard') {
        return res.status(403).json({ message: 'Admin action header required.' });
    }
    next();
});

adminSubmissionRouter.get('/', route(async (req, res) => {
    if (!isConnected()) return res.json({ data: [], pendingCount: 0, storageAvailable: false });
    const items = await EventSubmission.find({}).sort({ createdAt: -1 }).limit(100).lean();
    const pendingCount = items.filter(item => item.status === 'pending').length;
    res.set('Cache-Control', 'no-store').json({ data: items, pendingCount, storageAvailable: true });
}));

adminSubmissionRouter.post('/:id/approve', express.json({ limit: '1mb' }), route(async (req, res) => {
    if (!isConnected()) return res.status(503).json({ message: 'Database offline.' });
    const sub = await EventSubmission.findById(req.params.id);
    if (!sub) return res.status(404).json({ message: 'Submission not found.' });
    if (sub.status === 'approved' && sub.publishedEventId) {
        return res.json({ success: true, alreadyApproved: true, publishedEventId: sub.publishedEventId, submission: sub });
    }

    const now = Date.now();
    const startMs = req.body?.startsAt ? Date.parse(req.body.startsAt) : new Date(sub.startsAt).getTime();
    if (!Number.isFinite(startMs) || startMs <= now) {
        return res.status(400).json({ message: 'This submission has a past start date. Set a future start date before approving.' });
    }
    const endMs = sub.endsAt ? new Date(sub.endsAt).getTime() : null;
    const validEndIso = endMs && endMs >= startMs ? new Date(endMs).toISOString() : null;
    const startsAtIso = new Date(startMs).toISOString();
    const id = randomUUID();

    const tiers = (sub.tiers || []).map((tier, index) => {
        const priceKes = Math.max(0, Math.round(Number(tier.priceKes) || 0));
        return {
            tierKey: id + '-' + (index + 1),
            title: tier.title,
            eventId: id,
            eventTitle: sub.title,
            priceKes: priceKes || 1,
            priceUsd: Math.max(0.5, Math.round(((priceKes || 1) / 125) * 100) / 100),
            published: true,
            remainingAllocation: Math.max(1, Math.round(Number(tier.capacity) || 100)),
            designatedGate: ALLOWED_GATES.has(tier.gate) ? tier.gate : 'Gate A',
            features: []
        };
    });

    const eventDoc = {
        _id: id,
        id,
        title: sub.title,
        venue: sub.venue,
        city: sub.county || 'Nairobi',
        locationFull: [sub.venue, sub.county, 'Kenya'].filter(Boolean).join(', '),
        category: sub.category || 'Concerts & Music Festivals',
        host: sub.organization || sub.organizerName || 'Ticketsassa Official Organizer',
        description: sub.description,
        status: 'published',
        isFree: Boolean(sub.isFree),
        salesOpen: new Date(now).toISOString(),
        salesClose: validEndIso || startsAtIso,
        startsAt: startsAtIso,
        endsAt: validEndIso,
        image: sub.image || null,
        submissionRef: sub.submissionRef,
        organizerContact: {
            name: sub.organizerName,
            email: sub.organizerEmail,
            phone: sub.organizerPhone,
            payoutMpesa: sub.payoutMpesa
        },
        tiers
    };

    await collection('commerce_events').insertOne(eventDoc);
    await collection('commerce_audit').insertOne({
        action: 'approve_submission',
        target: id,
        submissionRef: sub.submissionRef,
        timestamp: new Date(now).toISOString(),
        actor: req.organizerId || 'admin'
    }).catch(() => {});

    sub.status = 'approved';
    sub.publishedEventId = id;
    sub.reviewedBy = req.organizerId || 'admin';
    sub.reviewedAt = new Date(now);
    if (typeof req.body?.reviewNote === 'string') sub.reviewNote = req.body.reviewNote.trim().slice(0, 500);
    await sub.save();

    try { req.app?.locals?.eventCatalog?.invalidateCache?.(); } catch {}
    try { require('./eventRoutes').catalog?.invalidateCache?.(); } catch {}
    try { require('../controllers/ticketController').clearTicketCache?.(); } catch {}

    res.json({
        success: true,
        publishedEventId: id,
        event: eventDoc,
        submission: sub
    });
}));

adminSubmissionRouter.post('/:id/reject', express.json({ limit: '200kb' }), route(async (req, res) => {
    if (!isConnected()) return res.status(503).json({ message: 'Database offline.' });
    const sub = await EventSubmission.findById(req.params.id);
    if (!sub) return res.status(404).json({ message: 'Submission not found.' });
    sub.status = 'rejected';
    sub.reviewNote = typeof req.body?.reviewNote === 'string' ? req.body.reviewNote.trim().slice(0, 500) : '';
    sub.reviewedBy = req.organizerId || 'admin';
    sub.reviewedAt = new Date();
    await sub.save();
    res.json({ success: true, submission: sub });
}));

adminSubmissionRouter.delete('/:id', route(async (req, res) => {
    if (!isConnected()) return res.status(503).json({ message: 'Database offline.' });
    const deleted = await EventSubmission.findByIdAndDelete(req.params.id);
    if (!deleted) return res.status(404).json({ message: 'Submission not found.' });
    res.json({ success: true });
}));

module.exports = {
    publicSubmissionRouter,
    adminSubmissionRouter,
    validateSubmissionPayload,
    normalizePhone
};
