import React, { useEffect, useState } from 'react';

type SubmissionTier = {
    title: string;
    priceKes: number;
    capacity: number;
    gate: string;
};

type EventSubmissionItem = {
    _id: string;
    submissionRef: string;
    organizerName: string;
    organizerEmail: string;
    organizerPhone: string;
    organization?: string;
    payoutMpesa?: string;
    title: string;
    category: string;
    county: string;
    venue: string;
    startsAt: string;
    endsAt?: string | null;
    description: string;
    image?: string | null;
    isFree?: boolean;
    tiers: SubmissionTier[];
    status: 'pending' | 'approved' | 'rejected';
    reviewNote?: string;
    publishedEventId?: string | null;
    createdAt?: string;
    reviewedAt?: string | null;
};

const dateFmt = (value?: string | null) =>
    value ? new Intl.DateTimeFormat('en-KE', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Nairobi' }).format(new Date(value)) : '—';

async function subRequest<T>(path = '', method = 'GET', body?: object): Promise<T> {
    const res = await fetch('/api/admin/submissions' + path, {
        method,
        credentials: 'same-origin',
        headers: method === 'GET' ? undefined : { 'Content-Type': 'application/json', 'X-Admin-Action': 'dashboard' },
        body: body ? JSON.stringify(body) : undefined
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(data?.message || `Request failed (${res.status})`);
    return data as T;
}

export function SubmissionsPanel({
    storefrontUrl,
    onPublished
}: {
    storefrontUrl?: string;
    onPublished?: () => void;
}) {
    const [items, setItems] = useState<EventSubmissionItem[]>([]);
    const [loading, setLoading] = useState(true);
    const [busyId, setBusyId] = useState<string | null>(null);
    const [filter, setFilter] = useState<'all' | 'pending' | 'approved' | 'rejected'>('pending');
    const [notice, setNotice] = useState('');
    const [error, setError] = useState('');
    const [rescheduleMap, setRescheduleMap] = useState<Record<string, string>>({});

    const baseStorefront = (storefrontUrl || 'https://ticketsassa.ticketsassa.workers.dev').replace(/\/+$/, '');

    async function load() {
        setLoading(true);
        setError('');
        try {
            const res = await subRequest<{ data: EventSubmissionItem[] }>('');
            setItems(Array.isArray(res.data) ? res.data : []);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not load event submissions.');
        } finally {
            setLoading(false);
        }
    }

    useEffect(() => {
        void load();
    }, []);

    async function approve(sub: EventSubmissionItem) {
        setBusyId(sub._id);
        setNotice('');
        setError('');
        try {
            const overrideStart = rescheduleMap[sub._id];
            const payload = overrideStart ? { startsAt: overrideStart + '+03:00' } : {};
            const res = await subRequest<{ publishedEventId: string }>(`/${encodeURIComponent(sub._id)}/approve`, 'POST', payload);
            setNotice(`Approved and published "${sub.title}" live! Direct M-Pesa checkout and QR tickets are now active.`);
            await load();
            onPublished?.();
            void res;
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not approve submission.');
        } finally {
            setBusyId(null);
        }
    }

    async function rejectSub(sub: EventSubmissionItem) {
        const note = window.prompt(`Optional reason for rejecting "${sub.title}":`, '') ?? '';
        setBusyId(sub._id);
        setNotice('');
        setError('');
        try {
            await subRequest(`/${encodeURIComponent(sub._id)}/reject`, 'POST', { reviewNote: note });
            setNotice(`Marked "${sub.title}" (${sub.submissionRef}) as rejected.`);
            await load();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not reject submission.');
        } finally {
            setBusyId(null);
        }
    }

    async function removeSub(sub: EventSubmissionItem) {
        if (!window.confirm(`Delete submission "${sub.title}" (${sub.submissionRef})?`)) return;
        setBusyId(sub._id);
        setNotice('');
        setError('');
        try {
            await subRequest(`/${encodeURIComponent(sub._id)}`, 'DELETE');
            setNotice('Submission deleted.');
            await load();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not delete submission.');
        } finally {
            setBusyId(null);
        }
    }

    const pendingCount = items.filter(i => i.status === 'pending').length;
    const filtered = items.filter(i => filter === 'all' || i.status === filter);

    return (
        <section className="panel">
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 14 }}>
                <div>
                    <h2 style={{ margin: 0 }}>Organizer Event Submissions</h2>
                    <small style={{ color: '#475569' }}>
                        Events submitted via the storefront "Sell Your Event" page. Approve in 1 click to publish live with M-Pesa checkout &amp; QR passes.
                    </small>
                </div>
                <div className="actions">
                    <select value={filter} onChange={e => setFilter(e.target.value as 'all' | 'pending' | 'approved' | 'rejected')}>
                        <option value="pending">Pending ({pendingCount})</option>
                        <option value="approved">Approved</option>
                        <option value="rejected">Rejected</option>
                        <option value="all">All ({items.length})</option>
                    </select>
                    <button type="button" onClick={() => void load()} disabled={loading}>Refresh</button>
                </div>
            </div>

            {notice && <p className="notice" role="status">{notice}</p>}
            {error && <p className="notice" style={{ background: '#fff1f2', color: '#9f1239', borderColor: '#fecdd3' }}>{error}</p>}

            {loading ? (
                <p>Loading event submissions…</p>
            ) : !filtered.length ? (
                <p style={{ color: '#64748b' }}>
                    {filter === 'pending'
                        ? 'No pending organizer event submissions right now.'
                        : 'No submissions match this filter.'}
                </p>
            ) : (
                <div style={{ display: 'grid', gap: 14 }}>
                    {filtered.map(sub => {
                        const isPast = Date.parse(sub.startsAt) <= Date.now();
                        const busy = busyId === sub._id;
                        return (
                            <article key={sub._id} style={{ border: '1px solid #d7e0ec', borderRadius: 12, padding: 14, background: '#fff', display: 'grid', gap: 10 }}>
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, alignItems: 'flex-start', justifyContent: 'space-between' }}>
                                    <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start', flex: '1 1 320px' }}>
                                        {sub.image && (
                                            <img src={sub.image} alt={sub.title} style={{ width: 84, height: 84, objectFit: 'cover', borderRadius: 10, border: '1px solid #e2e8f0', flexShrink: 0 }} />
                                        )}
                                        <div style={{ display: 'grid', gap: 4 }}>
                                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                                                <strong>{sub.title}</strong>
                                                <span className="pill">{sub.submissionRef}</span>
                                                <span className="pill" style={{
                                                    background: sub.status === 'approved' ? '#ecfdf5' : sub.status === 'rejected' ? '#fff1f2' : '#fef3c7',
                                                    color: sub.status === 'approved' ? '#047857' : sub.status === 'rejected' ? '#be123c' : '#92400e'
                                                }}>{sub.status.toUpperCase()}</span>
                                            </div>
                                            <div style={{ fontSize: 13, color: '#334155' }}>
                                                {sub.category} · {sub.venue}, {sub.county}
                                            </div>
                                            <div style={{ fontSize: 12, color: '#475569' }}>
                                                <strong>Starts:</strong> {dateFmt(sub.startsAt)}
                                                {sub.endsAt && <> · <strong>Ends:</strong> {dateFmt(sub.endsAt)}</>}
                                                {isPast && sub.status === 'pending' && (
                                                    <span style={{ color: '#b91c1c', fontWeight: 700, marginLeft: 8 }}>Past date — set a new date below before approving</span>
                                                )}
                                            </div>
                                            <div style={{ fontSize: 12, color: '#475569' }}>
                                                <strong>Organizer:</strong> {sub.organizerName}{sub.organization ? ` (${sub.organization})` : ''} · {sub.organizerPhone} · {sub.organizerEmail}
                                                {sub.payoutMpesa && <> · <strong>M-Pesa Payout:</strong> {sub.payoutMpesa}</>}
                                            </div>
                                        </div>
                                    </div>
                                    <div className="actions">
                                        {sub.status !== 'approved' && (
                                            <button type="button" className="primary" disabled={busy} onClick={() => void approve(sub)}>
                                                {busy ? 'Publishing…' : 'Approve & Publish Live'}
                                            </button>
                                        )}
                                        {sub.status === 'pending' && (
                                            <button type="button" disabled={busy} onClick={() => void rejectSub(sub)}>Reject</button>
                                        )}
                                        {sub.status === 'approved' && sub.publishedEventId && (
                                            <a className="primary" href={`${baseStorefront}/?view=events&event=${encodeURIComponent(sub.publishedEventId)}&fresh=1`} target="_blank" rel="noreferrer">
                                                View Live
                                            </a>
                                        )}
                                        <button type="button" disabled={busy} onClick={() => void removeSub(sub)}>Delete</button>
                                    </div>
                                </div>

                                <p style={{ margin: 0, fontSize: 13, color: '#334155', whiteSpace: 'pre-line' }}>{sub.description}</p>

                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                                    {(sub.tiers || []).map((t, idx) => (
                                        <span key={idx} className="pill" style={{ background: '#f8fafc', border: '1px solid #cbd5e1', color: '#0f172a' }}>
                                            {t.title}: {t.priceKes === 0 ? 'FREE' : `KES ${Number(t.priceKes).toLocaleString('en-KE')}`} · {t.capacity} seats ({t.gate})
                                        </span>
                                    ))}
                                </div>

                                {isPast && sub.status === 'pending' && (
                                    <div className="actions">
                                        <label style={{ fontSize: 12, fontWeight: 700 }}>
                                            New Start Date (EAT):{' '}
                                            <input
                                                type="datetime-local"
                                                value={rescheduleMap[sub._id] || ''}
                                                onChange={e => setRescheduleMap(prev => ({ ...prev, [sub._id]: e.target.value }))}
                                            />
                                        </label>
                                    </div>
                                )}

                                {sub.reviewNote && (
                                    <div style={{ fontSize: 12, color: '#64748b' }}>
                                        <strong>Review note:</strong> {sub.reviewNote}
                                    </div>
                                )}
                            </article>
                        );
                    })}
                </div>
            )}
        </section>
    );
}
