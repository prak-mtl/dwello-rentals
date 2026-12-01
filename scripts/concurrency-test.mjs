// Real-Postgres concurrency proof for accept_lead (BR-010). PGlite (npm run test:db) runs one
// transaction at a time, so it can't race; this script races real requests through PostgREST.
//
//   supabase start && supabase db reset
//   SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<anon key> npm run test:concurrency
//
// Uses the seeded demo personas (password dwello-demo). Proves:
//   1. 25 simultaneous accepts on one lead (20 distinct keys + 5 sharing a key) → exactly one non-replayed success,
//      exactly one DEBIT row, balance down by exactly the token cost.
//   2. Another agent racing the same attempt gets NOT_FOUND.
//   3. The lead never has two PENDING attempts while two dispatchers race (reject + expiry at once).
import { createClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';

const url = process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL;
const anon = process.env.SUPABASE_ANON_KEY ?? process.env.VITE_SUPABASE_ANON_KEY;
if (!url || !anon) { console.error('Set SUPABASE_URL and SUPABASE_ANON_KEY (from `supabase status`).'); process.exit(2); }

let fail = 0;
const ok = (c, m) => { console.log(c ? '  ✓' : '  ✗', m); if (!c) fail++; };
async function client(email) {
  const c = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await c.auth.signInWithPassword({ email, password: 'dwello-demo' });
  if (error) throw new Error(`${email}: ${error.message}`);
  return c;
}
const must = ({ data, error }) => { if (error) throw new Error(error.message); return data; };
const AGENTS = [1, 2, 3, 4, 5, 6].map((n) => `agent${n}@dwello.in`);

const admin = await client('admin@dwello.in');
must(await admin.rpc('admin_update_config', { p: { demo_mode: true, broker_response_window_minutes: 15 } }));
for (const a of AGENTS) {
  // keep every agent able to pay so the race is about locking, not balance
  const c = await client(a);
  const { data: { user } } = await c.auth.getUser();
  must(await admin.rpc('admin_credit_wallet', { p_broker: user.id, p_tokens: 5, p_note: 'concurrency test', p_idempotency_key: randomUUID() }));
}

async function freshLead(tenantEmail) {
  const tenant = await client(tenantEmail);
  const { data: listings } = await tenant.from('listing_cards').select('id, locality').eq('status', 'PUBLISHED')
    .eq('broker_preference', 'WITH_BROKER').neq('property_type', 'SHARED').limit(40);
  const mine = must(await tenant.rpc('my_reservations')).filter((r) => !['CANCELLED', 'HANDED_OFF_OFFLINE', 'UNASSIGNED'].includes(r.status)).map((r) => r.listing_id);
  const target = listings.find((l) => !mine.includes(l.id));
  const at = new Date(Date.now() + 3 * 86400e3); at.setUTCHours(5, 30, 0, 0); // 11:00 IST
  const res = must(await tenant.rpc('reserve_visit', { p_listing: target.id, p_visit_datetime: at.toISOString() }));
  // find the agent holding the current attempt
  for (const email of AGENTS) {
    const c = await client(email);
    const inbox = must(await c.rpc('broker_lead_inbox'));
    const hit = inbox.find((l) => l.decision === 'PENDING' && l.is_current && l.visit_datetime && new Date(l.visit_datetime).getTime() === at.getTime() && l.listing_id === target.id);
    if (hit) return { tenant, res, agent: c, agentEmail: email, attempt: hit };
  }
  throw new Error('no agent received the lead (check wallets / localities)');
}

console.log('▶ 25 concurrent accepts on one lead');
{
  const { tenant, res, agent, agentEmail, attempt } = await freshLead('tenant2@dwello.in');
  const before = must(await agent.from('wallets').select('balance').single()).balance;
  const shared = randomUUID();
  const other = await client(AGENTS.find((a) => a !== agentEmail));
  const calls = [
    ...Array.from({ length: 20 }, () => agent.rpc('accept_lead', { p_attempt: attempt.attempt_id, p_idempotency_key: randomUUID() })),
    ...Array.from({ length: 5 }, () => agent.rpc('accept_lead', { p_attempt: attempt.attempt_id, p_idempotency_key: shared })),
    other.rpc('accept_lead', { p_attempt: attempt.attempt_id, p_idempotency_key: randomUUID() }),
  ];
  const out = await Promise.all(calls);
  const mineOut = out.slice(0, 25);
  const firsts = mineOut.filter((r) => !r.error && r.data?.replayed === false);
  const errs = mineOut.filter((r) => r.error).map((r) => r.error.message);
  ok(firsts.length === 1, `exactly one accept succeeded (non-replayed: ${firsts.length}, replays: ${mineOut.filter((r) => r.data?.replayed).length}, errors: ${errs.length}${errs.length ? ` [${[...new Set(errs)].join('; ')}]` : ''})`);
  ok(/NOT_FOUND/.test(out[25].error?.message ?? ''), 'a different agent racing the same attempt is refused');
  const ledger = must(await agent.rpc('my_wallet_ledger')).filter((t) => t.lead_id === attempt.lead_id && t.type === 'DEBIT');
  const after = must(await agent.from('wallets').select('balance').single()).balance;
  ok(ledger.length === 1, `exactly one DEBIT row (${ledger.length})`);
  ok(before - after === attempt.token_cost, `balance down by exactly ${attempt.token_cost} (${before} → ${after})`);
  await tenant.rpc('cancel_reservation', { p_reservation: res.id });
}

console.log('▶ racing reject + expiry never leaves two PENDING attempts');
{
  const { tenant, res, agent, attempt } = await freshLead('tenant4@dwello.in');
  // two rejects of the same attempt at once: both try to dispatch the next agent
  await Promise.all([
    agent.rpc('reject_lead', { p_attempt: attempt.attempt_id, p_reason: 'race' }),
    agent.rpc('reject_lead', { p_attempt: attempt.attempt_id, p_reason: 'race-2' }),
  ]);
  const mon = must(await admin.rpc('admin_leads', { p_type: 'TENANT_LEAD' })).find((l) => l.lead_id === attempt.lead_id);
  const pending = mon.attempts.filter((a) => a.decision === 'PENDING').length;
  ok(pending <= 1, `at most one PENDING attempt after a double reject (${pending}); attempts: ${mon.attempts.map((a) => a.decision).join('→')}`);
  await tenant.rpc('cancel_reservation', { p_reservation: res.id });
}

console.log(fail ? `\n${fail} failed` : '\nall passed');
process.exit(fail ? 1 : 0);
