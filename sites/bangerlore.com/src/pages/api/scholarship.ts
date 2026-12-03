import type { APIRoute } from 'astro';
import { save } from '@sites/shared/intake';
import { notify } from '@sites/shared/notify';

export const prerender = false;

const MAX = { name: 120, email: 200, phone: 30, url: 300, project: 1500, why: 1500 };
const WINDOW_MS = 10 * 60 * 1000;
const PER_WINDOW = 5;
const hits = new Map<string, number[]>();

function rateLimited(ip: string) {
    const now = Date.now();
    const recent = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
    recent.push(now);
    hits.set(ip, recent);
    return recent.length > PER_WINDOW;
}

// Single-line fields collapse whitespace; long answers keep their line breaks.
const clean = (v: unknown, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const cleanLong = (v: unknown, max: number) =>
    String(v ?? '').replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);

const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export const POST: APIRoute = async ({ request, clientAddress }) => {
    let data: Record<string, unknown>;
    try {
        data = await request.json();
    } catch {
        return json({ error: 'Invalid request.' }, 400);
    }

    // Honeypot: real users never see this field.
    if (clean(data.company, 50)) return json({ ok: true });

    const ip = request.headers.get('x-forwarded-for')?.split(',')[0].trim() || clientAddress || 'unknown';
    if (rateLimited(ip)) return json({ error: 'Too many requests. Please try again later.' }, 429);

    const name = clean(data.name, MAX.name);
    const email = clean(data.email, MAX.email).toLowerCase();
    const phone = clean(data.phone, MAX.phone);
    const url = clean(data.url, MAX.url);
    const project = cleanLong(data.project, MAX.project);
    const why = cleanLong(data.why, MAX.why);

    if (!name || !email || !phone || !url || !project || !why) return json({ error: 'Please fill in every field.' }, 400);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: 'That email address does not look right.' }, 400);
    if (!/^\+?[\d\s().-]{7,20}$/.test(phone)) return json({ error: 'That phone number does not look right.' }, 400);
    if (!/^https?:\/\/\S+$/i.test(url)) return json({ error: 'Links need to start with http:// or https://.' }, 400);

    if (!process.env.BLOB_READ_WRITE_TOKEN) {
        console.error('scholarship: BLOB_READ_WRITE_TOKEN is not set');
        return json({ error: 'Storage is not configured yet. Please email us instead.' }, 503);
    }

    const createdAt = new Date().toISOString();
    const id = `${createdAt.replace(/[-:.TZ]/g, '').slice(0, 14)}-${crypto.randomUUID().slice(0, 8)}`;
    const record = {
        id,
        name,
        email,
        phone,
        url,
        project,
        why,
        created_at: createdAt,
        user_agent: request.headers.get('user-agent') ?? null,
        referrer: request.headers.get('referer') ?? null,
        ip,
    };

    try {
        await save('scholarships', id, record);
    } catch (err) {
        console.error('scholarship: save failed', err);
        return json({ error: 'Could not save your application. Please try again.' }, 500);
    }

    await notify({
        site: 'Bangerlore',
        kind: 'scholarship application',
        event: 'Scholarships, with Lagrange Point',
        name,
        email,
        bio: project,
        url,
        referrer: record.referrer,
        id,
        fields: [['Phone', phone], ['Why Bangerlore', why]],
    });

    return json({ ok: true, id });
};

export const GET: APIRoute = () => json({ error: 'Method not allowed.' }, 405);
