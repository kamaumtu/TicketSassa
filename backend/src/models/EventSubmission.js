const mongoose = require('mongoose');

const submissionTierSchema = new mongoose.Schema({
    title: { type: String, required: true, trim: true, maxlength: 80 },
    priceKes: { type: Number, required: true, min: 0, max: 1000000 },
    capacity: { type: Number, required: true, min: 1, max: 100000 },
    gate: { type: String, default: 'Gate A', enum: ['Gate A', 'Gate B', 'Gate C', 'Gate D'] }
}, { _id: false });

const eventSubmissionSchema = new mongoose.Schema({
    submissionRef: { type: String, required: true, unique: true, index: true },
    organizerName: { type: String, required: true, trim: true, maxlength: 120 },
    organizerEmail: { type: String, required: true, trim: true, lowercase: true, maxlength: 200 },
    organizerPhone: { type: String, required: true, trim: true, maxlength: 30 },
    organization: { type: String, default: '', trim: true, maxlength: 140 },
    payoutMpesa: { type: String, default: '', trim: true, maxlength: 30 },
    title: { type: String, required: true, trim: true, maxlength: 120 },
    category: { type: String, default: 'Concerts & Music Festivals', trim: true, maxlength: 80 },
    county: { type: String, default: 'Nairobi', trim: true, maxlength: 80 },
    venue: { type: String, required: true, trim: true, maxlength: 160 },
    startsAt: { type: Date, required: true },
    endsAt: { type: Date, default: null },
    description: { type: String, required: true, trim: true, maxlength: 4000 },
    image: { type: String, default: null },
    isFree: { type: Boolean, default: false },
    tiers: { type: [submissionTierSchema], default: [] },
    status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending', index: true },
    reviewNote: { type: String, default: '', maxlength: 500 },
    publishedEventId: { type: String, default: null },
    reviewedBy: { type: String, default: null },
    reviewedAt: { type: Date, default: null }
}, { timestamps: true });

const EventSubmission = mongoose.models.EventSubmission || mongoose.model('EventSubmission', eventSubmissionSchema);

module.exports = { EventSubmission };
