// Runs every migration + seed against an in-process Postgres (PGlite) with
// minimal Supabase stubs (auth schema, storage schema, roles), then asserts the
// BRD business rules as real `authenticated` users under RLS.
//   npm run test:db
import { bootDb } from './pglite-supabase.mjs';

let pass = 0, fail = 0;
const ok = (cond, msg) => { if (cond) { pass++; console.log('  ✓', msg); } else { fail++; console.log('  ✗', msg); } };
async function q(sql, params) { return (await db.query(sql, params)).rows; }
async function as(uid, fn) {
  await db.exec('begin');
  try {
    await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [uid ?? '']);
    await db.exec(uid ? 'set local role authenticated' : 'set local role anon');
    const r = await fn();
    await db.exec('commit');
    return r;
  } catch (e) { await db.exec('rollback'); throw e; }
}
async function expectError(uid, sql, params, code, msg) {
  try { await as(uid, () => q(sql, params)); ok(false, `${msg} (expected ${code})`); }
  catch (e) { ok(String(e.message).includes(code), `${msg} → ${code}${String(e.message).includes(code) ? '' : ' got: ' + e.message}`); }
}

const U = (s) => `00000000-0000-0000-0000-0000000000${s}`;
const [ADMIN, O1, O2, O3, C1, C2, C3] = ['a1', 'b1', 'b2', 'b3', 'c1', 'c2', 'c3'].map(U);
const [K1, K2, K3, K4, K5, K6] = ['d1', 'd2', 'd3', 'd4', 'd5', 'd6'].map(U);
const [T1, T2, T3, T4] = ['e1', 'e2', 'e3', 'e4'].map(U);

console.log('▶ applying stubs + migrations + seed');
let db;
try { db = await bootDb({ seed: true, log: console.log }); } catch (e) { console.error('✗', e.message); process.exit(1); }
console.log('▶ seed shape');
const [{ n: nListings }] = await q(`select count(*)::int n from listings where status <> 'DRAFT'`);
ok(nListings === 24, `24 published/rented/inactive listings (got ${nListings})`);
const [{ n: nShared }] = await q(`select count(distinct listing_id)::int n from rooms`);
ok(nShared === 4, `4 shared flats with rooms (got ${nShared})`);
const resStatuses = (await q(`select distinct status::text s from visit_reservations`)).map((r) => r.s).sort();
console.log('    reservation statuses:', resStatuses.join(', '));
for (const s of ['FINDING_AGENT', 'AGENT_ASSIGNED', 'SCHEDULED', 'UNLOCKED', 'HANDED_OFF_OFFLINE', 'CANCELLED', 'UNASSIGNED'])
  ok(resStatuses.includes(s), `reservation in ${s}`);
const leadStatuses = (await q(`select distinct status::text s from leads`)).map((r) => r.s);
for (const s of ['DISPATCHING', 'ACCEPTED', 'UNASSIGNED', 'CANCELLED']) ok(leadStatuses.includes(s), `lead in ${s}`);
const reqStatuses = (await q(`select distinct status::text s from owner_requests`)).map((r) => r.s);
for (const s of ['DISPATCHING', 'CREATOR_ASSIGNED', 'PUBLISHED', 'UNASSIGNED', 'CANCELLED']) ok(reqStatuses.includes(s), `owner request in ${s}`);
const metrics = await q(`select user_id, cached_score::float s from broker_profiles order by s desc`);
ok(new Set(metrics.map((m) => m.s)).size >= 4, `brokers have varied scores: ${metrics.map((m) => m.s).join(' / ')}`);
const [masked] = await q(`select body from messages where body like '%98450%' or body like '%shared 4 hours%' limit 1`);
ok(masked && !masked.body.includes('98450'), 'phone number typed in chat before unlock is masked');
const [unmasked] = await q(`select body from messages where body like '%98000 00033%'`);
ok(!!unmasked, 'phone number after unlock is not masked');

console.log('▶ RLS / privacy');
const anonListings = await as(null, () => q(`select count(*)::int n from listing_cards`));
ok(anonListings[0].n >= 20, `anon can browse listing_cards (${anonListings[0].n})`);
const anonProfiles = await as(null, () => q(`select count(*)::int n from profiles`)).catch(() => [{ n: 0 }]);
ok(anonProfiles[0].n === 0, 'anon cannot read profiles');
const tProfiles = await as(T1, () => q(`select id from profiles`));
ok(tProfiles.length === 1 && tProfiles[0].id === T1, 'tenant reads only own profile (phone/email never exposed)');
const cards = await as(T1, () => q(`select * from profile_cards limit 1`));
ok(cards.length === 1 && !('phone' in cards[0]) && !('email' in cards[0]), 'profile_cards has no phone/email');
await expectError(T1, `update visit_reservations set status = 'UNLOCKED'`, [], 'permission denied', 'client cannot UPDATE status columns');
await expectError(T1, `update profiles set active_mode = 'admin' where id = $1`, [T1], 'permission denied', 'client cannot set own active_mode/role');
await expectError(T1, `insert into user_roles values ($1, 'admin')`, [T1], 'permission denied', 'client cannot grant itself roles');
await expectError(K1, `select * from broker_metrics($1)`, [K2], 'permission denied', 'broker metrics of others are not callable');
await expectError(T1, `select create_lead(id, 'HOUSE_OWNER_LEAD', null) from listings limit 1`, [], 'permission denied', 'create_lead is internal-only');
await expectError(T1, `select choose_listing_role('creator')`, [], 'ROLE_NOT_SELF_SERVE', 'creator role not self-serve');
await expectError(T1, `select choose_listing_role('admin')`, [], 'ROLE_NOT_SELF_SERVE', 'admin role not self-serve');
const drafts = await as(T1, () => q(`select count(*)::int n from listings where status = 'DRAFT'`));
ok(drafts[0].n === 0, 'tenants never see DRAFT listings');
const wallets = await as(K1, () => q(`select broker_id from wallets`));
ok(wallets.length === 1 && wallets[0].broker_id === K1, 'broker sees only own wallet');

console.log('▶ BR-012 contact unlock');
const [sched] = await q(`select e.id, e.broker_id, e.tenant_id, e.owner_id from calendar_events e
  where e.status = 'SCHEDULED' and e.event_type = 'TENANT_VISIT' and e.broker_id is not null and e.unlock_at > now() limit 1`);
const lockedT = await as(sched.tenant_id, () => q(`select * from get_counterpart_contact($1)`, [sched.id]));
ok(lockedT.length === 0, 'tenant: get_counterpart_contact returns nothing before unlock_at');
const lockedB = await as(sched.broker_id, () => q(`select * from get_counterpart_contact($1)`, [sched.id]));
ok(lockedB.length === 0, 'agent: get_counterpart_contact returns nothing before unlock_at');
await expectError(sched.owner_id, `select * from get_counterpart_contact($1)`, [sched.id], 'NOT_FOUND', 'owner of a broker visit never gets tenant contact');
const [unl] = await q(`select id, broker_id, tenant_id from calendar_events where status = 'UNLOCKED' limit 1`);
const openT = await as(unl.tenant_id, () => q(`select * from get_counterpart_contact($1)`, [unl.id]));
ok(openT[0].unlocked && openT[0].phone?.startsWith('+91'), 'tenant sees broker phone at/after unlock_at');
// computed, not job-dependent: move a scheduled event inside the 4h window without running the cron
await q(`update calendar_events set scheduled_datetime = now() + interval '3 hours' where id = $1`, [sched.id]);
const lateJob = await as(sched.tenant_id, () => q(`select * from get_counterpart_contact($1)`, [sched.id]));
ok(lateJob[0].unlocked && lateJob[0].phone, 'unlock works even if the cron job has not run yet');
await q(`select process_calendar()`);
const [flag] = await q(`select unlocked_4hr_flag, status from calendar_events where id = $1`, [sched.id]);
ok(flag.unlocked_4hr_flag && flag.status === 'UNLOCKED', 'cron sets unlocked_4hr_flag + status UNLOCKED');
const notifs = await q(`select count(*)::int n from notifications where type = 'CONTACT_UNLOCKED' and payload->>'event_id' = $1`, [sched.id]);
await q(`select process_calendar()`);
const notifs2 = await q(`select count(*)::int n from notifications where type = 'CONTACT_UNLOCKED' and payload->>'event_id' = $1`, [sched.id]);
ok(notifs[0].n === 2 && notifs2[0].n === 2, 'unlock notification sent once to each side; job is idempotent');

console.log('▶ BR-008/010 lead engine');
// fresh tenant lead on a With-Broker Koramangala listing
const [li] = await q(`select id from listings where title = 'Courtyard Residency'`);
const slot = (await q(`select ((date_trunc('day', now() at time zone 'Asia/Kolkata') + interval '9 days 14 hours') at time zone 'Asia/Kolkata') t`))[0].t;
const [resv] = await as(T3, () => q(`select * from reserve_visit($1, $2)`, [li.id, slot]));
ok(resv.status === 'FINDING_AGENT', 'reserve on With-Broker listing → FINDING_AGENT');
const [lead] = await q(`select * from leads where reservation_id = $1`, [resv.id]);
const [att1] = await q(`select * from lead_attempts where id = $1`, [lead.current_attempt_id]);
ok(lead.lead_type === 'TENANT_LEAD' && att1.decision === 'PENDING', 'TENANT_LEAD created with one PENDING attempt');
const [li2] = await q(`select assigned_broker_id from listings where id = $1`, [li.id]);
if (li2.assigned_broker_id) ok(att1.broker_id === li2.assigned_broker_id, 'listing broker is offered first (prefer_listing_broker)');
const win = (await q(`select extract(epoch from deadline - dispatched_at)::int s from lead_attempts where id = $1`, [att1.id]))[0].s;
ok(win === 15 * 60, `deadline = dispatched_at + 15 min (${win}s)`);
const pendingCount = (await q(`select count(*)::int n from lead_attempts where lead_id = $1 and decision = 'PENDING'`, [lead.id]))[0].n;
ok(pendingCount === 1, 'only one broker holds the lead at a time');
await expectError(K6 === att1.broker_id ? K1 : K6, `select accept_lead($1, 'abcdefgh-x')`, [att1.id], 'NOT_FOUND', 'another broker cannot accept this attempt');

// reject → next broker
await as(att1.broker_id, () => q(`select reject_lead($1, 'busy')`, [att1.id]));
const [lead2] = await q(`select * from leads where id = $1`, [lead.id]);
const [att2] = await q(`select * from lead_attempts where id = $1`, [lead2.current_attempt_id]);
ok(att2 && att2.broker_id !== att1.broker_id && att2.decision === 'PENDING', 'reject advances to the next broker');

// expiry → next broker, idempotent cron
await q(`update lead_attempts set deadline = now() - interval '1 second' where id = $1`, [att2.id]);
await expectError(att2.broker_id, `select accept_lead($1, 'late-key-123')`, [att2.id], 'LEAD_EXPIRED', 'accept after deadline refused server-side');
await q(`select expire_and_advance()`); await q(`select expire_and_advance()`);
const atts = await q(`select broker_id, decision::text d from lead_attempts where lead_id = $1 order by dispatched_at`, [lead.id]);
ok(atts.length === 3 && atts[1].d === 'EXPIRED' && atts[2].d === 'PENDING', `timeout advances exactly once (${atts.map((a) => a.d).join('→')})`);
ok(new Set(atts.map((a) => a.broker_id)).size === 3, 'never re-offered to a broker already attempted');
ok(!atts.some((a) => a.broker_id === K6), 'zero-balance broker skipped (BR-010)');

// accept: one debit, idempotent replay
const att3 = (await q(`select * from lead_attempts where lead_id = $1 and decision = 'PENDING'`, [lead.id]))[0];
const [{ balance: before }] = await q(`select balance from wallets where broker_id = $1`, [att3.broker_id]);
const [r1] = await as(att3.broker_id, () => q(`select accept_lead($1, 'idem-key-0001') r`, [att3.id]));
const [r2] = await as(att3.broker_id, () => q(`select accept_lead($1, 'idem-key-0001') r`, [att3.id]));
const [r3] = await as(att3.broker_id, () => q(`select accept_lead($1, 'idem-key-0002') r`, [att3.id]));
const [{ balance: after }] = await q(`select balance from wallets where broker_id = $1`, [att3.broker_id]);
ok(before - after === 1, `exactly 1 token deducted (${before} → ${after})`);
ok(r2.r.replayed === true && r3.r.replayed === true && r1.r.thread_id === r2.r.thread_id, 'retries return the original result, never double-charge');
const debits = (await q(`select count(*)::int n from wallet_transactions where lead_id = $1 and type = 'DEBIT'`, [lead.id]))[0].n;
ok(debits === 1, 'one DEBIT row per lead');
ok(r1.r.event_id && r1.r.thread_id, 'accept creates thread + draft calendar event');
const [ev] = await q(`select * from calendar_events where id = $1`, [r1.r.event_id]);
ok(ev.status === 'DRAFT' && ev.tenant_id === T3, 'event is DRAFT until the broker schedules');

// schedule → owner sees broker name + tenant first name
const newSlot = (await q(`select ((date_trunc('day', now() at time zone 'Asia/Kolkata') + interval '10 days 11 hours 30 minutes') at time zone 'Asia/Kolkata') t`))[0].t;
await as(att3.broker_id, () => q(`select schedule_visit($1, $2)`, [ev.id, newSlot]));
const ownerCal = await as(ev.owner_id, () => q(`select * from my_calendar() where event_id = $1`, [ev.id]));
ok(ownerCal.length === 1 && ownerCal[0].visitor_summary.includes('Kavya') && ownerCal[0].status === 'SCHEDULED',
  `owner calendar: "${ownerCal[0]?.visitor_summary}"`);
const [rv] = await q(`select unlock_at, reserved_visit_datetime from visit_reservations where id = $1`, [resv.id]);
ok(new Date(rv.reserved_visit_datetime) - new Date(rv.unlock_at) === 4 * 3600 * 1000, 'unlock_at recomputed = visit − 4h on reschedule');

// insufficient balance
const [li3] = await q(`select id from listings where title = 'Maple Court'`);
await q(`update wallets set balance = 0`);
const slot3 = (await q(`select ((date_trunc('day', now() at time zone 'Asia/Kolkata') + interval '11 days 10 hours') at time zone 'Asia/Kolkata') t`))[0].t;
const [resv3] = await as(T1, () => q(`select * from reserve_visit($1, $2)`, [li3.id, slot3]));
const [lead3] = await q(`select status::text s from leads where reservation_id = $1`, [resv3.id]);
ok(lead3.s === 'UNASSIGNED' && resv3.status === 'UNASSIGNED', 'no broker with balance → lead UNASSIGNED (admin queue)');
// admin manual assign; accept refused for short balance
const [lead3full] = await q(`select id from leads where reservation_id = $1`, [resv3.id]);
const [{ admin_assign_lead: manualAtt }] = await as(ADMIN, () => q(`select admin_assign_lead($1, $2)`, [lead3full.id, K1]));
await expectError(K1, `select accept_lead($1, 'short-bal-key')`, [manualAtt], 'INSUFFICIENT_BALANCE', 'accept refused when wallet short');
await as(ADMIN, () => q(`select admin_credit_wallet($1, 5, 'top-up', 'credit-key-1')`, [K1]));
await as(ADMIN, () => q(`select admin_credit_wallet($1, 5, 'top-up', 'credit-key-1')`, [K1]));
const [{ balance: kb }] = await q(`select balance from wallets where broker_id = $1`, [K1]);
ok(kb === 5, 'admin credit is idempotent');
const [acc3] = await as(K1, () => q(`select accept_lead($1, 'manual-acc-key') r`, [manualAtt]));
ok(acc3.r.status === 'ACCEPTED' && acc3.r.tokens_charged === 1, 'manually assigned lead still charges on accept');

console.log('▶ BR-003/004/005 creator flow');
const tomorrow = (await q(`select ((date_trunc('day', now() at time zone 'Asia/Kolkata') + interval '2 days 11 hours') at time zone 'Asia/Kolkata') t`))[0].t;
const [req] = await as(O3, () => q(`select * from submit_owner_request('7, 1st Main', 'Whitefield', 'Bangalore', '560066', 'FLAT', 2, current_date + 7, $1, 'WITH_BROKER')`, [tomorrow]));
ok(req.status === 'DISPATCHING' && req.fee_amount === 1500, 'owner intake → DISPATCHING, fee ₹1,500');
const [ca] = await q(`select * from creator_assignments where id = $1`, [req.current_assignment_id]);
ok(ca.creator_id === C2, 'offered to the available creator serving Whitefield');
await expectError(O3, `select creator_save_listing($1, '{}'::jsonb)`, [ca.id], 'ROLE_REQUIRED', 'owner cannot create/edit listing content (BR-001)');
await as(C2, () => q(`select creator_respond($1, true)`, [ca.id]));
// partial listing first: not enough for task (a)
await as(C2, () => q(`select creator_save_listing($1, $2::jsonb)`, [ca.id, JSON.stringify({
  title: 'Whitefield Test Flat', area_sqft: 1000, furnishing: 'SEMI', rent_monthly: 30000, security_deposit: 90000,
  highlights: [{ title: 'Morning sun', description: 'East-facing balcony.' }] })]));
const [ckPartial] = await q(`select checklist from creator_assignments where id = $1`, [ca.id]);
ok(ckPartial.checklist.listing_created === false, 'task (a) incomplete without every S11 field + 3 highlights + pin');
await as(C2, () => q(`select creator_save_listing($1, $2::jsonb)`, [ca.id, JSON.stringify({
  display_type: 'Flat in Bangalore', facing: 'East', parking: '1 covered car', floor: 3, total_floors: 9,
  maintenance_one_time: 2000, broker_fee_one_time: 15000,
  highlights: [{ title: 'Morning sun', description: 'East-facing balcony.' }, { title: 'Quiet lane', description: 'Low traffic.' },
               { title: 'Near ITPL', description: '10 minutes by car.' }] })]));
await expectError(C2, `select creator_set_address($1, '7, 1st Main', 51.5, -0.12)`, [ca.id], 'PIN_OUTSIDE_INDIA', 'map pin must be in India');
await as(C2, () => q(`select creator_set_address($1, '7, 1st Main, Whitefield', 12.9698, 77.7500)`, [ca.id]));
const [ckFull] = await q(`select checklist from creator_assignments where id = $1`, [ca.id]);
ok(ckFull.checklist.listing_created === true, 'task (a) complete once every field, 3 highlights and the pin are set');
await expectError(C2, `select creator_save_listing($1, $2::jsonb)`, [ca.id, JSON.stringify({ highlights: [{ title: 'Guests love it', description: '5 stars' }] })],
  'HIGHLIGHTS_MUST_NOT_REFERENCE_REVIEWS', 'review-style highlights rejected (BR-009)');
await expectError(C2, `select creator_submit($1)`, [ca.id], 'CHECKLIST_INCOMPLETE', 'cannot submit with checklist incomplete (BR-004)');
const [dl] = await q(`select id from listings where request_id = $1`, [req.id]);
await as(C2, () => q(`insert into listing_media(listing_id, scope, media_type, section, storage_path, sort_order) values
  ($1,'PROPERTY','PHOTO','Bedroom','x/1.jpg',1), ($1,'PROPERTY','PHOTO','Kitchen','x/2.jpg',2), ($1,'PROPERTY','PHOTO','Living room','x/3.jpg',3),
  ($1,'PROPERTY','PHOTO','Bathroom','x/4.jpg',4), ($1,'AREA','PHOTO','Area','x/5.jpg',5)`, [dl.id]));
const [ckMedia] = await q(`select checklist from creator_assignments where id = $1`, [ca.id]);
ok(ckMedia.checklist.property_media_done === false && ckMedia.checklist.area_media_done === false, '4 property photos / 1 area item is not enough (min 5 / 2)');
await as(C2, () => q(`insert into listing_media(listing_id, scope, media_type, section, storage_path, sort_order) values
  ($1,'PROPERTY','PHOTO','Balcony','x/6.jpg',6), ($1,'AREA','VIDEO','Area','x/7.mp4',7)`, [dl.id]));
const [ckMedia2] = await q(`select checklist from creator_assignments where id = $1`, [ca.id]);
ok(ckMedia2.checklist.property_media_done && ckMedia2.checklist.area_media_done, '5 property photos + 2 area items complete tasks (c) and (d)');
const mids = (await q(`select id from listing_media where listing_id = $1 and scope = 'PROPERTY' order by sort_order`, [dl.id])).map((r) => r.id);
await as(C2, () => q(`select creator_reorder_media($1, $2::uuid[])`, [dl.id, [...mids].reverse()]));
const [{ id: firstNow }] = await q(`select id from listing_media where listing_id = $1 and scope = 'PROPERTY' order by sort_order limit 1`, [dl.id]);
ok(firstNow === mids[mids.length - 1], 'creator_reorder_media reorders (drag to reorder)');
await expectError(T1, `select creator_reorder_media($1, $2::uuid[])`, [dl.id, mids], 'ROLE_REQUIRED', 'non-creator cannot reorder media');
await expectError(T1, `insert into listing_media(listing_id, scope, media_type, section, storage_path) values ($1,'AREA','PHOTO','Area','hack.jpg')`, [dl.id], 'row-level security', 'non-creator cannot add media');
await expectError(C2, `select creator_mark_verified($1, 'Checked ID', '{"owner_identity": true, "address_matches": true}'::jsonb)`, [ca.id],
  'VERIFICATION_CHECKS_REQUIRED', 'verification needs all three in-person checks');
await as(C2, () => q(`select creator_mark_verified($1, 'Checked ID + tax receipt', '{"owner_identity": true, "address_matches": true, "terms_confirmed": true}'::jsonb)`, [ca.id]));
const [vf] = await q(`select verification_flag from listings where id = $1`, [dl.id]);
ok(vf.verification_flag === true, 'verification sets listing.verification_flag');
await expectError(C2, `select creator_submit($1)`, [ca.id], 'CHECKLIST_INCOMPLETE:payment_collected', 'payment still required');
await as(C2, () => q(`select record_onsite_payment($1, 'UPI', 'UPI-123')`, [ca.id]));
const [pub] = await as(C2, () => q(`select * from creator_submit($1)`, [ca.id]));
ok(pub.status === 'PUBLISHED' && pub.published_at, 'submit → PUBLISHED immediately, no review gate (BR-005)');
const [hol] = await q(`select lead_type::text t, status::text s from leads where listing_id = $1`, [pub.id]);
ok(hol?.t === 'HOUSE_OWNER_LEAD', `With-Broker publish creates HOUSE_OWNER_LEAD (${hol?.s})`);
const [pay] = await q(`select payment_amount, payment_mode::text m from creator_assignments where id = $1`, [ca.id]);
ok(pay.payment_amount === 1500 && pay.m === 'UPI', 'payment recorded as ₹1,500 UPI');

// creator rejection / expiry → next creator → admin queue
const [req2] = await as(O1, () => q(`select * from submit_owner_request('1, Test Rd', 'Koramangala', 'Bangalore', '560034', 'FLAT', 1, current_date + 7, $1, 'WITHOUT_BROKER')`, [tomorrow]));
const [a1] = await q(`select * from creator_assignments where id = $1`, [req2.current_assignment_id]);
await as(a1.creator_id, () => q(`select creator_respond($1, false, 'Out of town that day')`, [a1.id]));
const [a1b] = await q(`select reject_reason from creator_assignments where id = $1`, [a1.id]);
ok(a1b.reject_reason === 'Out of town that day', 'reject reason stored');
const [r2b] = await q(`select * from owner_requests where id = $1`, [req2.id]);
const [a2] = await q(`select * from creator_assignments where id = $1`, [r2b.current_assignment_id]);
ok(a2 && a2.creator_id !== a1.creator_id, 'creator reject → next available creator');
await q(`update creator_assignments set deadline = now() - interval '1 second' where id = $1`, [a2.id]);
await q(`select expire_creator_assignments()`); await q(`select expire_creator_assignments()`);
const [r2c] = await q(`select status::text s from owner_requests where id = $1`, [req2.id]);
ok(r2c.s === 'UNASSIGNED', 'no creators left → UNASSIGNED admin queue');

console.log('▶ config guard rails');
await expectError(ADMIN, `select admin_update_config('{"broker_response_window_minutes": 30}')`, [], 'broker_window_range', 'window > 20 refused');
await q(`update app_config set demo_mode = false`);
await expectError(ADMIN, `select admin_update_config('{"broker_response_window_minutes": 3}')`, [], 'broker_window_range', '3 min refused outside demo_mode');
await as(ADMIN, () => q(`select admin_update_config('{"demo_mode": true, "broker_response_window_minutes": 3}')`));
ok((await q(`select broker_response_window_minutes m from app_config`))[0].m === 3, '3 min allowed in demo_mode');
await expectError(T1, `select admin_update_config('{"demo_mode": false}')`, [], 'ROLE_REQUIRED', 'non-admin cannot change config');

console.log('▶ Phase 3 dispatch + admin');
{
  // fewest active assignments first: C1 and C2 both serve Koramangala; give C1 two open jobs → C2 gets the next request
  const slot = (await q(`select ((date_trunc('day', now() at time zone 'Asia/Kolkata') + interval '3 days 12 hours') at time zone 'Asia/Kolkata') t`))[0].t;
  await q(`update creator_profiles set availability_status = 'AVAILABLE', last_assigned_at = null`);
  const load = async (c) => (await q(`select creator_active_load($1) n`, [c]))[0].n;
  const before = { c1: await load(C1), c2: await load(C2) };
  const lighter = before.c1 <= before.c2 ? C1 : C2;
  const [rq] = await as(O1, () => q(`select * from submit_owner_request('3, Test Lane', 'Koramangala', 'Bangalore', '560034', 'FLAT', 2, current_date + 9, $1, 'WITHOUT_BROKER')`, [slot]));
  const [off] = await q(`select creator_id from creator_assignments where id = $1`, [rq.current_assignment_id]);
  ok(off.creator_id === lighter, `offered to the creator with fewer active assignments (c1=${before.c1}, c2=${before.c2})`);
  await expectError(O1, `select creator_respond($1, true)`, [rq.current_assignment_id], 'ROLE_REQUIRED', 'owner cannot accept on a creator\'s behalf');
  // owner view: creator name hidden while only offered
  const mine = await as(O1, () => q(`select * from my_owner_requests() where request_id = $1`, [rq.id]));
  ok(mine[0].creator_first_name === null && mine[0].assignment_decision === 'PENDING', 'owner sees no creator name until accepted');
  await as(off.creator_id, () => q(`select creator_respond($1, true)`, [rq.current_assignment_id]));
  const mine2 = await as(O1, () => q(`select * from my_owner_requests() where request_id = $1`, [rq.id]));
  ok(!!mine2[0].creator_first_name && mine2[0].status === 'CREATOR_ASSIGNED', `owner sees creator name once assigned (${mine2[0].creator_first_name})`);
  // creator manages own localities + validated weekly slots
  await expectError(C3, `select creator_set_availability('AVAILABLE', '{"mon":["18:00-10:00"]}'::jsonb)`, [], 'INVALID_SLOTS', 'weekly slot end must be after start');
  await as(C3, () => q(`select creator_set_availability('AVAILABLE', '{"sat":["10:00-14:00"]}'::jsonb, '{Dwarka,"Sector 42",Whitefield}')`));
  const [c3p] = await q(`select localities from creator_profiles where user_id = $1`, [C3]);
  ok(c3p.localities.includes('Whitefield'), 'creator updates localities served');
  // admin: grant creator + set localities; others can't
  await expectError(T1, `select * from admin_creators()`, [], 'ROLE_REQUIRED', 'non-admin cannot list creators');
  await as(ADMIN, () => q(`select admin_grant_role($1, 'creator')`, [T2]));
  await as(ADMIN, () => q(`select admin_set_creator_localities($1, '{Indiranagar}')`, [T2]));
  const cs = await as(ADMIN, () => q(`select * from admin_creators()`));
  ok(cs.some((c) => c.user_id === T2 && c.localities[0] === 'Indiranagar'), 'admin assigns creator role + localities');
  const found = await as(ADMIN, () => q(`select * from admin_search_users('tenant2')`));
  ok(found.length === 1 && found[0].roles.includes('creator'), 'admin user search finds by email with roles');
  const rows = await as(ADMIN, () => q(`select * from admin_requests('UNASSIGNED', null, null)`));
  ok(rows.length > 0 && rows.every((r) => r.status === 'UNASSIGNED'), `admin_requests filters by status (${rows.length})`);
  const gur = await as(ADMIN, () => q(`select * from admin_requests(null, 'Gurugram', null)`));
  ok(gur.length > 0 && gur.every((r) => r.city === 'Gurugram'), 'admin_requests filters by city');
  await expectError(null, `select * from my_owner_requests()`, [], 'permission denied', 'anon cannot call owner RPCs');
}

console.log('▶ Phase 4 lead engine (demo window = 1 min)');
{
  const day = async (d, h, m = 0) => (await q(`select ((date_trunc('day', now() at time zone 'Asia/Kolkata') + $1::interval) at time zone 'Asia/Kolkata') t`, [`${d} days ${h} hours ${m} minutes`]))[0].t;
  await q(`update app_config set demo_mode = true`);
  await as(ADMIN, () => q(`select admin_update_config('{"broker_response_window_minutes": 1, "token_cost_tenant_lead": 2}')`));
  // slots: 09:00–19:00 only
  await expectError(T4, `select validate_visit_slot($1)`, [await day(5, 19, 30)], 'SLOT_INVALID', '19:30 is outside 9:00–19:00');
  await as(T4, async () => q(`select validate_visit_slot($1)`, [await day(5, 19)]));
  ok(true, '19:00 is a valid last slot');

  // A With-Broker Koramangala listing nobody in the seed has reserved
  // a brand-new tenant who has never met any agent, so any name/contact in a broker response is a leak
  const T9 = '00000000-0000-0000-0000-0000000000e9';
  await q(`insert into auth.users (id, aud, role, email, phone, raw_user_meta_data, created_at)
           values ($1, 'authenticated', 'authenticated', 'zoya.fresh@example.com', '+919811112222', '{"first_name":"Zoyafresh","last_name":"Kapoor"}', now())`, [T9]);
  await q(`update profiles set first_name = 'Zoyafresh', last_name = 'Kapoor', phone = '+919811112222', email = 'zoya.fresh@example.com' where id = $1`, [T9]);
  await q(`insert into user_roles(user_id, role) values ($1, 'tenant') on conflict do nothing`, [T9]);
  // a With-Broker listing in a locality served by ≥ 4 agents
  const [L] = await q(`select l.id, l.title, l.locality from listings l where l.status = 'PUBLISHED' and l.broker_preference = 'WITH_BROKER'
      and l.property_type <> 'SHARED'
      and (select count(*) from broker_profiles bp where lower(l.locality) = any (select lower(x) from unnest(bp.localities) x)) >= 4
      and not exists (select 1 from visit_reservations r where r.listing_id = l.id and r.tenant_id = $1 and r.status not in ('CANCELLED','HANDED_OFF_OFFLINE','UNASSIGNED'))
    order by l.title limit 1`, [T9]);
  await q(`update broker_profiles set suspended = false`);
  // make one of that locality's agents have 0 tokens → must be skipped (keep it off the listing's own agent)
  const korBrokers = (await q(`select user_id from broker_profiles where $1 = any(localities) order by (user_id = (select assigned_broker_id from listings where id = $2)) desc, user_id`, [L.locality, L.id])).map((r) => r.user_id);
  await q(`update wallets set balance = 20 where broker_id = any($1)`, [korBrokers]);
  const broke = korBrokers[korBrokers.length - 1];
  await q(`update wallets set balance = 0 where broker_id = $1`, [broke]);
  const [res] = await as(T9, async () => q(`select * from reserve_visit($1, $2)`, [L.id, await day(4, 11)]));
  ok(res.status === 'FINDING_AGENT', `reserve → FINDING_AGENT ("Finding your agent…")`);
  const [ld] = await q(`select * from leads where reservation_id = $1`, [res.id]);
  const [a1] = await q(`select *, extract(epoch from deadline - dispatched_at)::int w from lead_attempts where id = $1`, [ld.current_attempt_id]);
  ok(a1.w === 60, `demo window: deadline = dispatched + 1 min (${a1.w}s)`);

  // privacy: offered agent sees no tenant name/contact anywhere
  const tenant = (await q(`select first_name, phone, email from profiles where id = $1`, [T9]))[0];
  const leaks = (blob) => [tenant.phone, tenant.email, tenant.first_name].filter((x) => x && JSON.stringify(blob).includes(x));
  const brokerView = async (b) => as(b, async () => ({
    inbox: await q(`select * from broker_lead_inbox()`), cal: await q(`select * from my_calendar()`), threads: await q(`select * from my_threads()`),
    res: await q(`select * from visit_reservations`), leads: await q(`select * from leads`), atts: await q(`select * from lead_attempts`),
    profiles: await q(`select * from profiles`), cards: await q(`select * from profile_cards where id = $1`, [T9]),
    ledger: await q(`select * from my_wallet_ledger()`), metrics: await q(`select * from my_broker_metrics()`),
  }));
  const where = (blob) => Object.entries(blob).flatMap(([k, rows]) => rows.filter((r) => leaks(r).length).map((r) => `${k}: ${leaks(r)} in ${JSON.stringify(r).slice(0, 160)}`));
  { const w = where(await brokerView(a1.broker_id)); if (w.length) console.log('    leak:', w.slice(0, 3).join('\n    leak: ')); }
  ok(leaks(await brokerView(a1.broker_id)).length === 0, 'offered agent: no tenant name, phone or email in any API response');

  // reject → moves immediately
  await as(a1.broker_id, () => q(`select reject_lead($1, 'busy')`, [a1.id]));
  const [a2] = await q(`select * from lead_attempts where lead_id = $1 and decision = 'PENDING'`, [ld.id]);
  ok(a2 && a2.broker_id !== a1.broker_id, 'reject moves to the next agent immediately');
  // unanswered → moves after the window (cron run twice: advances once)
  await q(`update lead_attempts set deadline = now() - interval '1 second' where id = $1`, [a2.id]);
  await expectError(a2.broker_id, `select accept_lead($1, 'expired-attempt-key')`, [a2.id], 'LEAD_EXPIRED', 'an expired attempt cannot be accepted');
  await q(`select expire_and_advance()`); await q(`select expire_and_advance()`);
  const atts = await q(`select broker_id, decision::text d from lead_attempts where lead_id = $1 order by dispatched_at`, [ld.id]);
  ok(atts.length === 3 && atts[1].d === 'EXPIRED' && atts[2].d === 'PENDING', `unanswered lead moves on after the window, once (${atts.map((x) => x.d).join('→')})`);
  await expectError(a2.broker_id, `select accept_lead($1, 'expired-attempt-key2')`, [a2.id], 'NOT_CURRENT_ATTEMPT', 'expired attempt stays unacceptable after it moved on');
  ok(!atts.some((x) => x.broker_id === broke), '0-token agent skipped');
  // never two PENDING attempts
  await q(`select dispatch_next_attempt($1)`, [ld.id]); await q(`select dispatch_next_attempt($1)`, [ld.id]);
  const [{ n: pend }] = await q(`select count(*)::int n from lead_attempts where lead_id = $1 and decision = 'PENDING'`, [ld.id]);
  ok(pend === 1, 'repeat dispatch never creates a second PENDING attempt');
  let dupErr = '';
  try { await q(`insert into lead_attempts(lead_id, broker_id, deadline) values ($1, $2, now() + interval '1 min')`, [ld.id, a1.broker_id]); } catch (e) { dupErr = e.message; }
  ok(/lead_attempts_one_pending_per_lead/.test(dupErr), 'DB constraint forbids a second PENDING attempt on a lead');

  // accept: configured tokens (2), exactly once — double-click (same key) and a second accept (different key)
  const a3 = (await q(`select * from lead_attempts where lead_id = $1 and decision = 'PENDING'`, [ld.id]))[0];
  const bal = async () => (await q(`select balance from wallets where broker_id = $1`, [a3.broker_id]))[0].balance;
  const b0 = await bal();
  const [x1] = await as(a3.broker_id, () => q(`select accept_lead($1, 'p4-double-click') r`, [a3.id]));
  const [x2] = await as(a3.broker_id, () => q(`select accept_lead($1, 'p4-double-click') r`, [a3.id]));
  const [x3] = await as(a3.broker_id, () => q(`select accept_lead($1, 'p4-other-tab-key') r`, [a3.id]));
  ok(b0 - (await bal()) === 2 && x1.r.tokens_charged === 2, `accept deducts the configured 2 tokens (${b0} → ${await bal()})`);
  ok(x2.r.replayed === true && x3.r.replayed === true, 'double-click and a second accept both replay; only one succeeds');
  const [{ n: deb }] = await q(`select count(*)::int n from wallet_transactions where lead_id = $1 and type = 'DEBIT'`, [ld.id]);
  ok(deb === 1, 'exactly one DEBIT for the lead');
  let debErr = '';
  try { await q(`insert into wallet_transactions(broker_id, lead_id, type, tokens, idempotency_key) values ($1, $2, 'DEBIT', 2, 'sneaky-second')`, [a3.broker_id, ld.id]); } catch (e) { debErr = e.message; }
  ok(/wallet_transactions_one_debit_per_lead/.test(debErr), 'DB constraint forbids a second DEBIT on a lead');
  await expectError(a1.broker_id, `select accept_lead($1, 'another-broker-key')`, [a3.id], 'NOT_FOUND', 'another agent cannot accept the same lead');

  // accepted agent: still no tenant name/contact until unlock; then name + phone
  { const w = where(await brokerView(a3.broker_id)); if (w.length) console.log('    leak:', w.slice(0, 3).join('\n    leak: ')); }
  ok(leaks(await brokerView(a3.broker_id)).length === 0, 'accepted agent before unlock: no tenant name/phone/email in any response');
  const [ev] = await q(`select id from calendar_events where lead_id = $1`, [ld.id]);
  const [lockedC] = await as(a3.broker_id, () => q(`select * from get_counterpart_contact($1)`, [ev.id]));
  ok(!lockedC, 'locked contact lookup returns nothing to the agent');
  await q(`update calendar_events set scheduled_datetime = now() + interval '3 hours', status = 'SCHEDULED' where id = $1`, [ev.id]);
  await q(`update visit_reservations set reserved_visit_datetime = now() + interval '3 hours', status = 'SCHEDULED' where id = $1`, [res.id]);
  const view = await brokerView(a3.broker_id);
  ok(view.inbox.find((r) => r.lead_id === ld.id)?.tenant_first_name === tenant.first_name, 'after unlock the agent sees the tenant first name');
  const [openC] = await as(a3.broker_id, () => q(`select * from get_counterpart_contact($1)`, [ev.id]));
  ok(openC.unlocked && openC.phone === tenant.phone, 'after unlock the agent gets the tenant phone');
  await expectError(T9, `select cancel_reservation($1)`, [res.id], 'CANCEL_WINDOW_CLOSED', 'tenant cannot cancel at/after unlock time');

  // Without-Broker: no lead, no tokens, thread + owner confirms
  const [wb] = await q(`select l.id, l.owner_id from listings l where l.status = 'PUBLISHED' and l.broker_preference = 'WITHOUT_BROKER'
      and l.property_type <> 'SHARED' and not exists (select 1 from visit_reservations r where r.listing_id = l.id and r.tenant_id = $1
      and r.status not in ('CANCELLED','HANDED_OFF_OFFLINE','UNASSIGNED')) limit 1`, [T2]);
  const [{ s: tokBefore }] = await q(`select sum(balance)::int s from wallets`);
  const [wr] = await as(T2, async () => q(`select * from reserve_visit($1, $2)`, [wb.id, await day(6, 15)]));
  const [{ n: wl }] = await q(`select count(*)::int n from leads where reservation_id = $1`, [wr.id]);
  const [wt] = await q(`select id from threads where reservation_id = $1 and $2 in (participant_a, participant_b)`, [wr.id, wb.owner_id]);
  const [we] = await q(`select id, status::text s from calendar_events where reservation_id = $1`, [wr.id]);
  const [{ s: tokAfter }] = await q(`select sum(balance)::int s from wallets`);
  ok(wr.status === 'REQUESTED' && wl === 0 && !!wt && we.s === 'DRAFT' && tokBefore === tokAfter,
    'Without-Broker: REQUESTED, no lead, no tokens, tenant↔owner thread, DRAFT event for the owner');
  await as(wb.owner_id, async () => q(`select schedule_visit($1, $2)`, [we.id, await day(6, 16)]));
  const [wr2] = await q(`select status::text s from visit_reservations where id = $1`, [wr.id]);
  ok(wr2.s === 'SCHEDULED', 'owner confirms → SCHEDULED');

  // wallet top-ups (no gateway) + admin corrections with a note
  const K = a1.broker_id;
  await expectError(K, `select broker_request_topup(7)`, [], 'INVALID_PACK', 'top-up packs are 10/25/50 only');
  const [tr] = await as(K, () => q(`select * from broker_request_topup(25, 'UPI sent')`));
  await expectError(K, `select broker_request_topup(10)`, [], 'TOPUP_ALREADY_PENDING', 'one pending top-up at a time');
  await expectError(K, `select admin_decide_topup($1, true)`, [tr.id], 'ROLE_REQUIRED', 'agent cannot approve own top-up');
  const kb0 = (await q(`select balance from wallets where broker_id = $1`, [K]))[0].balance;
  await as(ADMIN, () => q(`select admin_decide_topup($1, true, 'Received')`, [tr.id]));
  await as(ADMIN, () => q(`select admin_decide_topup($1, true, 'Received')`, [tr.id]));
  const kb1 = (await q(`select balance from wallets where broker_id = $1`, [K]))[0].balance;
  ok(kb1 - kb0 === 25, `approved top-up credits once (${kb0} → ${kb1})`);
  const led = await as(K, () => q(`select * from my_wallet_ledger()`));
  ok(led.some((t) => t.type === 'CREDIT' && t.topup_request_id === tr.id), 'ledger links the credit to the top-up request');
  await expectError(ADMIN, `select admin_correct_wallet($1, 1, '', 'corr-1')`, [K], 'NOTE_REQUIRED', 'manual correction needs a note');
  await expectError(ADMIN, `select admin_credit_wallet($1, 1, '', 'cred-nonote')`, [K], 'NOTE_REQUIRED', 'manual credit needs a note');
  await expectError(ADMIN, `select admin_correct_wallet($1, 99999, 'too much', 'corr-2')`, [K], 'INVALID_AMOUNT', 'correction bounded');
  await as(ADMIN, () => q(`select admin_correct_wallet($1, 5, 'Duplicate credit reversed', 'corr-3')`, [K]));
  const kb2 = (await q(`select balance from wallets where broker_id = $1`, [K]))[0].balance;
  const [{ n: adj }] = await q(`select count(*)::int n from wallet_transactions where broker_id = $1 and type = 'ADJUSTMENT' and created_by = $2`, [K, ADMIN]);
  ok(kb1 - kb2 === 5 && adj === 1, 'admin correction recorded as ADJUSTMENT (not a lead DEBIT) with who did it');
  // admin leads monitor
  const mon = await as(ADMIN, () => q(`select * from admin_leads(null, 'TENANT_LEAD')`));
  const row = mon.find((m) => m.lead_id === ld.id);
  ok(row && row.attempts.length === 3 && row.attempts.every((x) => 'rank_score' in x && 'decision' in x) && row.attempts[0].decision === 'REJECTED',
    'admin leads monitor shows attempt history (agent, rank score, decision, response time)');
  await expectError(T1, `select * from admin_leads()`, [], 'ROLE_REQUIRED', 'non-admin cannot see the leads monitor');
}

console.log('▶ Phase 5 calendar, unlock, chat masking, block, report');
{
  // masking (Indian formats + emails), and things that must NOT be masked
  const masked = ['98450 12345', '+91-98450-12345', '+91 98450 12345', '(+91) 98450-12345', '098450 12345', '919845012345',
    '9 8 4 5 0 1 2 3 4 5', '98450.12345', '080-4123 4567', 'a.b@x.co.in', 'ravi [at] gmail [dot] com', 'Ravi.S @ gmail . com'];
  for (const x of masked) {
    const [{ m }] = await q(`select mask_contact($1) m`, [`call me on ${x} please`]);
    ok(m.includes('••••') && !/\d{4}/.test(m.replace(/•/g, '')) && !m.includes('@'), `masked: "${x}"`);
  }
  {
    const [{ m }] = await q(`select mask_contact($1) m`, ['mail rohan.k@gmail.com. Is parking covered?']);
    ok(m.endsWith('Is parking covered?') && !m.includes('@'), `email mask keeps the next sentence ("${m}")`);
  }
  for (const x of ['visit on 2026-12-05 at 5:30 PM', 'rent ₹35,000, deposit ₹1,00,000', 'floor 3 of 12', 'flat 302, block B', 'pincode 560034']) {
    const [{ m }] = await q(`select mask_contact($1) m`, [x]);
    ok(m === x, `not masked: "${x}"`);
  }

  // a fresh With-Broker visit: tenant T9 (no history), accepted by an agent, scheduled by the agent
  const slot = async (d, h) => (await q(`select ((date_trunc('day', now() at time zone 'Asia/Kolkata') + $1::interval) at time zone 'Asia/Kolkata') t`, [`${d} days ${h} hours`]))[0].t;
  const T9 = '00000000-0000-0000-0000-0000000000e9';
  const [L5] = await q(`select l.id, l.owner_id from listings l where l.status = 'PUBLISHED' and l.broker_preference = 'WITH_BROKER' and l.property_type <> 'SHARED'
      and l.locality in ('Koramangala','HSR Layout') and not exists (select 1 from favourites f where f.listing_id = l.id)
      and not exists (select 1 from visit_reservations r where r.listing_id = l.id and r.tenant_id = $1
      and r.status not in ('CANCELLED','HANDED_OFF_OFFLINE','UNASSIGNED')) order by l.title desc limit 1`, [T9]);
  await q(`update wallets set balance = greatest(balance, 10)`);
  const [r5] = await as(T9, async () => q(`select * from reserve_visit($1, $2)`, [L5.id, await slot(5, 11)]));
  const [att5] = await q(`select la.* from lead_attempts la join leads l on l.current_attempt_id = la.id where l.reservation_id = $1`, [r5.id]);
  const AG = att5.broker_id;
  const [acc5] = await as(AG, () => q(`select accept_lead($1, 'p5-accept-key') r`, [att5.id]));
  const ev5 = acc5.r.event_id, th5 = acc5.r.thread_id;
  // agent proposes another slot → tenant notified, unlock recomputed; owner sees agent + time immediately
  const newAt = await slot(6, 16);
  await as(AG, () => q(`select schedule_visit($1, $2)`, [ev5, newAt]));
  const [rv5] = await q(`select status::text s, reserved_visit_datetime v, unlock_at u from visit_reservations where id = $1`, [r5.id]);
  ok(rv5.s === 'SCHEDULED' && new Date(rv5.v).getTime() === new Date(newAt).getTime() && new Date(rv5.v) - new Date(rv5.u) === 4 * 3600e3,
    'schedule: reservation SCHEDULED, new time, unlock_at recomputed = visit − 4h');
  const [tn] = await q(`select count(*)::int n from notifications where user_id = $1 and type = 'VISIT_SCHEDULED' and payload->>'event_id' = $2`, [T9, ev5]);
  ok(tn.n === 1, 'tenant notified of the (re)scheduled time');
  const oc = await as(L5.owner_id, () => q(`select * from my_calendar() where event_id = $1`, [ev5]));
  const agentFirst = (await q(`select first_name from profiles where id = $1`, [AG]))[0].first_name;
  ok(oc[0]?.status === 'SCHEDULED' && oc[0].visitor_summary.includes(agentFirst) && oc[0].visitor_summary.includes('Zoyafresh')
     && new Date(oc[0].scheduled_datetime).getTime() === new Date(newAt).getTime(), `owner sees "${oc[0]?.visitor_summary}" at the scheduled time`);
  const [onf] = await q(`select owner_notified_flag f from calendar_events where id = $1`, [ev5]);
  ok(onf.f === true, 'owner_notified_flag set');
  // before T−4h: neither side can get the other's phone (API)
  const cT = await as(T9, () => q(`select * from get_counterpart_contact($1)`, [ev5]));
  const cA = await as(AG, () => q(`select * from get_counterpart_contact($1)`, [ev5]));
  ok(cT.length === 0 && cA.length === 0, 'before T−4h: contact RPC returns nothing to either side');
  await expectError(L5.owner_id, `select * from get_counterpart_contact($1)`, [ev5], 'NOT_FOUND', 'owner of an agent visit never gets contact');
  // chat before unlock is masked
  await as(T9, () => q(`insert into messages(thread_id, sender_id, body) values ($1, $2, 'My number is +91 98111 12222, mail zoya.fresh@example.com')`, [th5, T9]));
  const [mm] = await q(`select body from messages where thread_id = $1 order by created_at desc limit 1`, [th5]);
  ok(!mm.body.includes('98111') && !mm.body.includes('@'), `phone/email typed in chat before unlock are masked ("${mm.body}")`);
  await expectError(T9, `insert into messages(thread_id, sender_id, body, attachment_path) values ($1, $2, 'x', 'someone-else/file.pdf')`, [th5, T9], 'INVALID_ATTACHMENT', 'attachments must be in the thread folder');
  // at T−4h both can
  await q(`update calendar_events set scheduled_datetime = now() + interval '4 hours' - interval '1 minute' where id = $1`, [ev5]);
  const uT = await as(T9, () => q(`select * from get_counterpart_contact($1)`, [ev5]));
  const uA = await as(AG, () => q(`select * from get_counterpart_contact($1)`, [ev5]));
  ok(uT[0]?.phone?.startsWith('+91') && uA[0]?.phone === '+919811112222', 'at T−4h both sides get the other\'s name + phone');
  await as(T9, () => q(`insert into messages(thread_id, sender_id, body) values ($1, $2, 'Call me on 98111 12222')`, [th5, T9]));
  const [mm2] = await q(`select body from messages where thread_id = $1 order by created_at desc limit 1`, [th5]);
  ok(mm2.body.includes('98111 12222'), 'after unlock numbers are not masked');
  // read receipts
  await as(AG, () => q(`select mark_thread_read($1)`, [th5]));
  const [{ n: unread }] = await q(`select count(*)::int n from messages where thread_id = $1 and sender_id = $2 and read_at is null`, [th5, T9]);
  ok(unread === 0, 'mark_thread_read sets read receipts');
  // HOUSE_OWNER_LEAD → OWNER_MEETING scheduling
  const [om] = await q(`select e.id, e.broker_id, e.owner_id from calendar_events e where e.event_type = 'OWNER_MEETING' and e.status = 'DRAFT' limit 1`);
  if (om) {
    await as(om.broker_id, async () => q(`select schedule_visit($1, $2)`, [om.id, await slot(3, 12)]));
    const [omr] = await q(`select status::text s, owner_notified_flag f from calendar_events where id = $1`, [om.id]);
    ok(omr.s === 'SCHEDULED' && omr.f, 'agent schedules the OWNER_MEETING with the owner');
  }

  // block: a blocked user's send fails server-side, in both directions; banner flag; lead dispatch excludes blocked agent
  await as(T9, () => q(`select block_user($1)`, [AG]));
  await expectError(AG, `insert into messages(thread_id, sender_id, body) values ($1, $2, 'hello?')`, [th5, AG], 'BLOCKED', 'blocked user cannot send (server-side)');
  await expectError(T9, `insert into messages(thread_id, sender_id, body) values ($1, $2, 'hi')`, [th5, T9], 'BLOCKED', 'blocker cannot send into a blocked thread either');
  const [tt] = await as(T9, () => q(`select blocked, blocked_by_me from my_threads() where thread_id = $1`, [th5]));
  const [ta] = await as(AG, () => q(`select blocked, blocked_by_me from my_threads() where thread_id = $1`, [th5]));
  ok(tt.blocked && tt.blocked_by_me && ta.blocked && !ta.blocked_by_me, 'thread knows who blocked whom (banner / "can\'t reply")');
  const agLocs = (await q(`select localities from broker_profiles where user_id = $1`, [AG]))[0].localities;
  const [L6] = await q(`select l.id from listings l where l.status = 'PUBLISHED' and l.broker_preference = 'WITH_BROKER' and l.property_type <> 'SHARED'
     and l.locality = any($1::text[]) and l.id <> $2 and not exists (select 1 from visit_reservations r where r.listing_id = l.id and r.tenant_id = $3
     and r.status not in ('CANCELLED','HANDED_OFF_OFFLINE','UNASSIGNED')) limit 1`, [agLocs, L5.id, T9]);
  if (L6) {
    const [r6] = await as(T9, async () => q(`select * from reserve_visit($1, $2)`, [L6.id, await slot(7, 12)]));
    const atts6 = await q(`select la.broker_id from lead_attempts la join leads l on l.id = la.lead_id where l.reservation_id = $1`, [r6.id]);
    ok(!atts6.some((a) => a.broker_id === AG), 'blocked agent is excluded from that tenant\'s lead dispatch');
  }
  await as(T9, () => q(`select unblock_user($1)`, [AG]));
  const [tt2] = await as(T9, () => q(`select blocked from my_threads() where thread_id = $1`, [th5]));
  ok(tt2.blocked === false, 'unblock restores the conversation');

  // report → admin queue → actions
  const [{ submit_report: rep }] = await as(T9, () => q(`select submit_report('INAPPROPRIATE', 'Rude messages', $1)`, [th5]));
  const [{ submit_report: rep2 }] = await as(T9, () => q(`select submit_report('FAKE_LISTING', 'Photos look fake', null, $1)`, [L5.id]));
  const queue = await as(ADMIN, () => q(`select * from admin_reports('OPEN')`));
  const qr = queue.find((x) => x.report_id === rep);
  ok(qr && qr.reported_user_id === AG && qr.recent_messages.length > 0 && queue.some((x) => x.report_id === rep2 && x.listing_id === L5.id),
    'reports (chat + listing) appear in the admin queue with context');
  await expectError(T9, `select * from admin_reports()`, [], 'ROLE_REQUIRED', 'non-admin cannot read the reports queue');
  await as(ADMIN, () => q(`select admin_suspend_user($1, true, $2)`, [AG, rep]));
  await expectError(AG, `insert into messages(thread_id, sender_id, body) values ($1, $2, 'still here')`, [th5, AG], 'ACCOUNT_SUSPENDED', 'suspended user cannot send');
  await expectError(AG, `select * from broker_lead_inbox()`, [], 'ACCOUNT_SUSPENDED', 'suspended agent is locked out of agent RPCs');
  const [bp] = await q(`select suspended from broker_profiles where user_id = $1`, [AG]);
  const [rs] = await q(`select status::text s from reports where id = $1`, [rep]);
  ok(bp.suspended && rs.s === 'ACTIONED', 'suspend also stops lead dispatch and marks the report ACTIONED');
  await as(ADMIN, () => q(`select admin_suspend_user($1, false)`, [AG]));
  await as(ADMIN, () => q(`select admin_set_listing_inactive($1, $2)`, [L5.id, rep2]));
  const [ls] = await q(`select status::text s from listings where id = $1`, [L5.id]);
  ok(ls.s === 'INACTIVE', 'admin marks the reported listing INACTIVE');
  await expectError(T9, `insert into messages(thread_id, sender_id, body) values ($1, $2, 'still available?')`, [th5, T9], 'LISTING_UNAVAILABLE', 'composer disabled server-side once the listing is INACTIVE');
  // account deletion still works inside the unlock window
  await as(T9, () => q(`select delete_my_account()`));
  const [dp] = await q(`select is_deleted, phone from profiles where id = $1`, [T9]);
  ok(dp.is_deleted && dp.phone === null, 'delete_my_account works even with a visit inside the unlock window');
}

console.log('▶ favourites drawer (S03)');
{
  const favs = await as(T1, () => q(`select * from my_favourites()`));
  const byTitle = Object.fromEntries(favs.map((f) => [f.title, f]));
  ok(favs.length === 7, `my_favourites returns tenant1's 7 favourites (got ${favs.length})`);
  ok(byTitle['Cedar Lane Cottage']?.status === 'INACTIVE' && !!byTitle['Cedar Lane Cottage']?.cover_path,
    'INACTIVE favourite still returns title + cover (renders "No longer available")');
  const direct = await as(T1, () => q(`select id from listings where title = 'Cedar Lane Cottage'`));
  ok(direct.length === 0, 'listings RLS still hides the INACTIVE listing itself');
  const others = await as(T2, () => q(`select * from my_favourites()`));
  ok(others.length === 0, `tenant2 (no favourites) sees none of tenant1's (got ${others.length})`);
  await expectError(null, `select * from my_favourites()`, [], 'permission denied', 'anon cannot call my_favourites');
  // Pill rules: Contacted / Visit Scheduled / No longer available all present in seed
  const res = await as(T1, () => q(`select listing_id, status::text s from my_reservations()`));
  const ev = await as(T1, () => q(`select listing_id, status::text s, my_role from my_calendar()`));
  const pill = (f) => (['RENTED', 'INACTIVE'].includes(f.status) ? 'NO_LONGER_AVAILABLE'
    : ev.some((e) => e.listing_id === f.listing_id && e.my_role === 'tenant' && ['SCHEDULED', 'UNLOCKED'].includes(e.s)) ? 'VISIT_SCHEDULED'
    : res.some((r) => r.listing_id === f.listing_id && ['REQUESTED', 'FINDING_AGENT', 'AGENT_ASSIGNED'].includes(r.s)) ? 'CONTACTED' : null);
  ok(pill(byTitle['Lakeview Heights']) === 'CONTACTED', 'Lakeview Heights → Contacted (FINDING_AGENT)');
  ok(pill(byTitle['The Paradise Palace']) === 'VISIT_SCHEDULED', 'The Paradise Palace → Visit Scheduled');
  ok(pill(byTitle['Banyan Grove Villa']) === 'NO_LONGER_AVAILABLE', 'Banyan Grove Villa → No longer available');
  ok(byTitle['Cedar Lane Cottage']?.archived === true, 'Cedar Lane Cottage is in the Archived group');
}

console.log('▶ Phase 6 settings, notifications, account deletion');
{
  // S21 legal name: single "Full name on ID" field, split server-side
  const [n1] = await as(T1, () => q(`select first_name, last_name from update_legal_name('  Ananya   Das Gupta ')`));
  ok(n1.first_name === 'Ananya' && n1.last_name === 'Das Gupta', `legal name split → "${n1.first_name}" / "${n1.last_name}"`);
  await expectError(T1, `select update_legal_name('1234')`, [], 'INVALID_NAME', 'digits are not a legal name');
  await as(T1, () => q(`select update_legal_name('Ananya Das')`));

  // email / phone: clients can't write them; only a verified change in auth reaches the profile
  await expectError(T1, `update profiles set email = 'x@evil.test' where id = $1`, [T1], 'permission denied', 'client cannot set profile email directly');
  await expectError(T1, `update profiles set phone = '+919999999999' where id = $1`, [T1], 'permission denied', 'client cannot set profile phone directly');
  const [{ email: e0 }] = await q(`select email from profiles where id = $1`, [T1]);
  await q(`update auth.users set email_change = 'ananya.new@example.com', email_change_token_new = 'otp-hash' where id = $1`, [T1]);
  const [{ email: e1 }] = await q(`select email from profiles where id = $1`, [T1]);
  ok(e1 === e0, 'pending email change (code sent, not verified) leaves the profile email unchanged');
  await q(`update auth.users set email = 'ananya.new@example.com', email_change = '', email_confirmed_at = now() where id = $1`, [T1]);
  const [p1] = await q(`select email, email_verified from profiles where id = $1`, [T1]);
  ok(p1.email === 'ananya.new@example.com' && p1.email_verified, 'after a valid OTP the new email syncs as verified');
  await q(`update auth.users set email = $2 where id = $1`, [T1, e0]);
  const [am] = await as(T1, () => q(`select * from my_auth_methods()`));
  ok(am.has_password === true, 'my_auth_methods: seeded email/password user gets the Update password row');

  // S25 prefs: account email locked on; others editable; respected by the notification claim
  await expectError(T1, `update notification_prefs set account_email = false where user_id = $1`, [T1], 'permission denied', 'Account & security email cannot be turned off');
  await as(T1, () => q(`update notification_prefs set messages_whatsapp = false, updates_email = true where user_id = $1`, [T1]));
  await expectError(T1, `select * from claim_notifications_for_email(10)`, [], 'permission denied', 'clients cannot claim the notification queue');
  await q(`update notifications set emailed_at = now() where emailed_at is null`);
  await q(`select notify($1, 'LEAD_OFFERED', '{}'::jsonb)`, [T1]);
  const claimed = await q(`select * from claim_notifications_for_email(10)`);
  const mine = claimed.find((c) => c.email === e0);
  ok(mine && mine.messages_whatsapp === false && mine.updates_email === true, 'edge-function claim carries the saved prefs');
  await as(T1, () => q(`update notification_prefs set messages_whatsapp = true, updates_email = false where user_id = $1`, [T1]));

  // bell: unread count excludes chat; mark read; private per user
  await as(T1, () => q(`select mark_notifications_read()`));
  await q(`select notify($1, 'VISIT_SCHEDULED', '{}'::jsonb)`, [T1]);
  await q(`select notify($1, 'NEW_MESSAGE', '{}'::jsonb)`, [T1]);
  const [{ unread }] = await as(T1, () => q(`select * from my_notification_summary()`));
  ok(unread === 1, `unread bell count ignores chat messages (got ${unread})`);
  const t2sees = await as(T2, () => q(`select count(*)::int n from notifications where user_id = $1`, [T1]));
  ok(t2sees[0].n === 0, "another user can't read your notifications");
  await expectError(T1, `update notifications set read_at = now()`, [], 'permission denied', 'notifications are read-only except through mark_notifications_read');
  await as(T1, () => q(`select mark_notifications_read()`));
  const [{ unread: u2 }] = await as(T1, () => q(`select * from my_notification_summary()`));
  ok(u2 === 0, 'mark_notifications_read clears the badge');

  // S26 blocked users carry a role
  const [th] = await q(`select t.id, l.broker_id from threads t join leads l on l.id = t.lead_id
                         where $1 in (t.participant_a, t.participant_b) and l.broker_id in (t.participant_a, t.participant_b) limit 1`, [T1]);
  await as(T1, () => q(`select block_user($1)`, [th.broker_id]));
  const blocked = await as(T1, () => q(`select * from my_blocked_users()`));
  const bu = blocked.find((b) => b.user_id === th.broker_id);
  ok(bu && bu.role === 'broker' && /^[A-Z]\.$/.test(bu.last_initial ?? ''), `blocked list shows role (${bu?.role}) and only a last initial`);
  await as(T1, () => q(`select unblock_user($1)`, [th.broker_id]));
  const none = await as(T1, () => q(`select * from my_blocked_users()`));
  ok(!none.some((b) => b.user_id === th.broker_id), 'unblock removes them from the list');

  // S24 delete: tenant with an open reservation
  const day = async (d, h) => (await q(`select ((date_trunc('day', now() at time zone 'Asia/Kolkata') + $1::interval) at time zone 'Asia/Kolkata') t`, [`${d} days ${h} hours`]))[0].t;
  const T8 = '00000000-0000-0000-0000-0000000000e8';
  await q(`insert into auth.users (id, aud, role, email, phone, encrypted_password, email_confirmed_at, raw_user_meta_data, created_at)
           values ($1, 'authenticated', 'authenticated', 'leaving@example.com', '+919822223333', 'x', now(), '{"first_name":"Leah"}', now())`, [T8]);
  await q(`update profiles set first_name = 'Leah', last_name = 'Verma' where id = $1`, [T8]);
  await q(`insert into user_roles(user_id, role) values ($1, 'tenant') on conflict do nothing`, [T8]);
  await q(`insert into auth.sessions(id, user_id) values (gen_random_uuid(), $1)`, [T8]);
  await q(`insert into auth.refresh_tokens(user_id, session_id) select $1::text, id from auth.sessions where user_id = $1::uuid`, [T8]);
  const [L8] = await q(`select id from listings where status = 'PUBLISHED' and broker_preference = 'WITH_BROKER' and property_type <> 'SHARED' order by title desc limit 1`);
  const [r8] = await as(T8, async () => q(`select * from reserve_visit($1, $2)`, [L8.id, await day(6, 12)]));
  await as(T8, () => q(`insert into favourites(user_id, listing_id) values ($1, $2)`, [T8, L8.id]));
  const othersPublished = (await q(`select count(*)::int n from listings where status = 'PUBLISHED'`))[0].n;
  await as(T8, () => q(`select delete_my_account()`));
  const [r8b] = await q(`select status::text s from visit_reservations where id = $1`, [r8.id]);
  const [ld8] = await q(`select status::text s from leads where reservation_id = $1`, [r8.id]);
  const pend = await q(`select count(*)::int n from lead_attempts a join leads l on l.id = a.lead_id where l.reservation_id = $1 and a.decision = 'PENDING'`, [r8.id]);
  ok(r8b.s === 'CANCELLED' && ld8.s === 'CANCELLED' && pend[0].n === 0, 'delete cancels the open reservation, its lead and the pending offer');
  const [pf8] = await q(`select is_deleted, first_name, last_name, email, phone from profiles where id = $1`, [T8]);
  ok(pf8.is_deleted && pf8.first_name === 'Deleted user' && !pf8.last_name && !pf8.email && !pf8.phone, 'profile is anonymised (shown as "Deleted user")');
  const [au8] = await q(`select banned_until, raw_user_meta_data m from auth.users where id = $1`, [T8]);
  const sess = await q(`select (select count(*)::int from auth.sessions where user_id = $1) s, (select count(*)::int from auth.refresh_tokens where user_id = $1::text) r`, [T8]);
  ok(au8.banned_until && new Date(au8.banned_until) > new Date(Date.now() + 50 * 365 * 864e5),
    'auth user is banned (sign-in and token refresh refused)');
  ok(sess[0].s === 0 && sess[0].r === 0 && Object.keys(au8.m).length === 0, 'all sessions and refresh tokens are revoked; auth metadata cleared');
  ok((await q(`select count(*)::int n from favourites where user_id = $1`, [T8]))[0].n === 0, 'favourites are removed');
  ok((await q(`select count(*)::int n from listings where status = 'PUBLISHED'`))[0].n === othersPublished, "a tenant's deletion unpublishes nothing");
  await expectError(T8, `select * from reserve_visit($1, $2)`, [L8.id, await day(7, 12)], 'ACCOUNT_DELETED', 'a deleted account is refused by every role-gated RPC');
  await q(`update auth.users set email = 'leaving2@example.com' where id = $1`, [T8]);
  ok(!(await q(`select email from profiles where id = $1`, [T8]))[0].email, 'auth contact sync cannot re-fill an anonymised profile');
  await as(T8, () => q(`select delete_my_account()`));
  ok(true, 'delete_my_account is idempotent');

  // owner: only their own listings go offline; open intake requests are cancelled
  const [own] = await q(`select owner_id from listings where status = 'PUBLISHED' group by owner_id order by count(*) limit 1`);
  const before = await q(`select owner_id = $1 mine, count(*)::int n from listings where status = 'PUBLISHED' group by 1`, [own.owner_id]);
  await as(own.owner_id, () => q(`select delete_my_account()`));
  const after = await q(`select owner_id = $1 mine, count(*)::int n from listings where status = 'PUBLISHED' group by 1`, [own.owner_id]);
  ok(!after.some((x) => x.mine) && after.find((x) => !x.mine)?.n === before.find((x) => !x.mine)?.n,
    "owner deletion takes only the owner's own listings offline");
  const openReq = await q(`select count(*)::int n from owner_requests where owner_id = $1 and status not in ('PUBLISHED','CANCELLED')`, [own.owner_id]);
  ok(openReq[0].n === 0, "owner's open intake requests are cancelled");

  // agent: future, still-locked visits are cancelled and the tenant is told; pending offers move on
  const [ag] = await q(`select e.broker_id, e.reservation_id, e.tenant_id from calendar_events e where e.status = 'SCHEDULED' and e.broker_id is not null
                         and e.reservation_id is not null and not event_unlocked(e) limit 1`);
  if (ag) {
    await as(ag.broker_id, () => q(`select delete_my_account()`));
    const [rs] = await q(`select status::text s from visit_reservations where id = $1`, [ag.reservation_id]);
    const told = await q(`select count(*)::int n from notifications where user_id = $1 and type = 'VISIT_CANCELLED' and payload->>'reservation_id' = $2`, [ag.tenant_id, ag.reservation_id]);
    const stillPending = await q(`select count(*)::int n from lead_attempts where broker_id = $1 and decision = 'PENDING'`, [ag.broker_id]);
    ok(rs.s === 'CANCELLED' && told[0].n === 1 && stillPending[0].n === 0, "agent deletion cancels their locked visits (tenant notified) and passes on pending offers");
    const [thd] = await q(`select id from threads where $1 in (participant_a, participant_b) and $2 in (participant_a, participant_b)`, [ag.broker_id, ag.tenant_id]);
    if (thd) {
      await expectError(ag.tenant_id, `insert into messages(thread_id, sender_id, body) values ($1, $2, 'are you there?')`, [thd.id, ag.tenant_id], 'RECIPIENT_DELETED', 'nobody can message a deleted account');
      const [tv] = await as(ag.tenant_id, () => q(`select counterpart_deleted, counterpart_first_name, counterpart_last_initial from my_threads() where thread_id = $1`, [thd.id]));
      ok(tv.counterpart_deleted && tv.counterpart_first_name === 'Deleted user' && tv.counterpart_last_initial === null, 'the thread shows "Deleted user" and is flagged read-only');
    } else ok(false, 'agent and tenant share a thread');
  } else ok(false, 'seed has a scheduled, still-locked agent visit to test agent deletion');
}

console.log('▶ 1700 fixes (docs/specs/known-issues.md)');
{
  const mk = async (id, first, roles) => {
    await q(`insert into auth.users (id, aud, role, email, raw_user_meta_data, created_at)
             values ($1, 'authenticated', 'authenticated', $2, $3, now())`, [id, `${first.toLowerCase()}@example.com`, JSON.stringify({ first_name: first })]);
    await q(`update profiles set first_name = $2, last_name = 'Test' where id = $1`, [id, first]);
    for (const r of roles) await q(`insert into user_roles(user_id, role) values ($1, $2) on conflict do nothing`, [id, r]);
  };
  const mkCreator = async (id, first, locality) => {
    await mk(id, first, ['tenant', 'creator']);
    await q(`insert into creator_profiles(user_id, localities, availability_status) values ($1, $2, 'AVAILABLE')
             on conflict (user_id) do update set localities = excluded.localities, availability_status = 'AVAILABLE'`, [id, [locality]]);
  };
  const day = async (d, h) => (await q(`select ((date_trunc('day', now() at time zone 'Asia/Kolkata') + $1::interval) at time zone 'Asia/Kolkata') t`, [`${d} days ${h} hours`]))[0].t;
  const OW = U('f1'), CA = U('f2'), CB = U('f3'), TN = U('f4');
  await mk(OW, 'Ownerfix', ['tenant', 'owner']);
  await mk(TN, 'Tenantfix', ['tenant']);
  await mkCreator(CA, 'Creatora', 'Fixpur');
  await mkCreator(CB, 'Creatorb', 'Fixpur');
  const onsite = await day(3, 11);
  const submit = async () => (await as(OW, () => q(`select * from submit_owner_request('9, Fix Rd', 'Fixpur', 'Bangalore', '560001', 'FLAT', 2, current_date + 7, $1, 'WITHOUT_BROKER')`, [onsite])))[0];
  const offeredTo = async (reqId) => (await q(`select a.id, a.creator_id from creator_assignments a join owner_requests r on r.current_assignment_id = a.id where r.id = $1`, [reqId]))[0];

  // privileges: PUBLIC no longer leaks RPCs to anon; has_role is not client-callable; names only via RPC
  await expectError(null, `select schedule_visit(gen_random_uuid(), now())`, [], 'permission denied', 'anon cannot call schedule_visit (PUBLIC grant removed)');
  await expectError(null, `select admin_update_config('{}'::jsonb)`, [], 'permission denied', 'anon cannot call admin RPCs');
  await expectError(TN, `select has_role('admin', $1)`, [ADMIN], 'permission denied', 'clients cannot probe other users\' roles via has_role');
  const anonOk = await as(null, () => q(`select server_now() is not null ok, (select count(*) from listing_cards) > 0 browse`));
  ok(anonOk[0].ok && anonOk[0].browse, 'anon can still browse and read the server clock');
  const authOk = await as(TN, () => q(`select count(*)::int n from my_reservations()`));
  ok(authOk[0].n >= 0, 'signed-in users keep their RPCs');
  await expectError(TN, `update profiles set first_name = 'R2D2' where id = $1`, [TN], 'permission denied', 'clients cannot write their name directly (update_legal_name validates it)');
  await as(TN, () => q(`update profiles set avatar_url = 'avatars/x.jpg' where id = $1`, [TN]));
  ok((await q(`select avatar_url from profiles where id = $1`, [TN]))[0].avatar_url === 'avatars/x.jpg', 'avatar path stays client-writable');

  // creators see the exact address only after accepting
  const rq1 = await submit();
  const o1 = await offeredTo(rq1.id);
  const peek = await as(o1.creator_id, () => q(`select address_line from owner_requests where id = $1`, [rq1.id]));
  ok(peek.length === 0, 'an offered creator cannot read the owner request row before accepting');
  const [mine1] = await as(o1.creator_id, () => q(`select * from my_creator_requests() where id = $1`, [rq1.id]));
  ok(mine1 && mine1.locality === 'Fixpur' && mine1.address_line === null && mine1.pincode === null, 'my_creator_requests gives offer facts without the address');
  await as(o1.creator_id, () => q(`select creator_respond($1, true)`, [o1.id]));
  const [mine1b] = await as(o1.creator_id, () => q(`select address_line from my_creator_requests() where id = $1`, [rq1.id]));
  ok(mine1b.address_line === '9, Fix Rd', 'address appears once the creator accepts');

  // cancelled request: draft goes offline, creator told, no further work or publish
  await as(o1.creator_id, () => q(`select creator_save_listing($1, '{"title":"Fix Flat"}'::jsonb)`, [o1.id]));
  await as(OW, () => q(`select cancel_owner_request($1)`, [rq1.id]));
  const [dr] = await q(`select status::text s from listings where request_id = $1`, [rq1.id]);
  ok(dr.s === 'INACTIVE', 'cancelling takes the half-built draft offline');
  ok((await q(`select count(*)::int n from notifications where user_id = $1 and type = 'REQUEST_CANCELLED'`, [o1.creator_id]))[0].n === 1, 'the accepted creator is notified of the cancel');
  await expectError(o1.creator_id, `select creator_submit($1)`, [o1.id], 'REQUEST_CANCELLED', 'a cancelled request cannot be published');
  await expectError(o1.creator_id, `select record_onsite_payment($1, 'CASH')`, [o1.id], 'REQUEST_CANCELLED', 'no on-site payment on a cancelled request');
  ok((await q(`select status::text s from owner_requests where id = $1`, [rq1.id]))[0].s === 'CANCELLED', 'request stays CANCELLED');
  // cancelled before the creator ever saved: the first save can't create a draft
  const rq2 = await submit();
  const o2 = await offeredTo(rq2.id);
  await as(o2.creator_id, () => q(`select creator_respond($1, true)`, [o2.id]));
  await as(OW, () => q(`select cancel_owner_request($1)`, [rq2.id]));
  await expectError(o2.creator_id, `select creator_save_listing($1, '{"title":"Too late"}'::jsonb)`, [o2.id], 'REQUEST_CANCELLED', 'no new draft for a cancelled request');

  // replacement creator takes over the existing draft
  const rq3 = await submit();
  const o3 = await offeredTo(rq3.id);
  await as(o3.creator_id, () => q(`select creator_respond($1, true)`, [o3.id]));
  await as(o3.creator_id, () => q(`select creator_save_listing($1, '{"title":"Handover Flat"}'::jsonb)`, [o3.id]));
  await as(o3.creator_id, () => q(`select delete_my_account()`));
  const o3b = await offeredTo(rq3.id);
  ok(o3b && o3b.creator_id !== o3.creator_id, 'a deleted creator\'s job goes to the other creator');
  await as(o3b.creator_id, () => q(`select creator_respond($1, true)`, [o3b.id]));
  const [dl3] = await q(`select id, creator_id from listings where request_id = $1`, [rq3.id]);
  ok(dl3.creator_id === o3b.creator_id, 'the draft now belongs to the replacement creator');
  await as(o3b.creator_id, () => q(`insert into listing_media(listing_id, scope, media_type, section, storage_path, sort_order) values ($1,'PROPERTY','PHOTO','Bedroom','y/1.jpg',1)`, [dl3.id]));
  ok((await q(`select count(*)::int n from listing_media where listing_id = $1`, [dl3.id]))[0].n === 1, 'the replacement creator can upload media');

  // Without-Broker reservation follows its event through unlock and handoff
  const [wb] = await q(`select id from listings where status = 'PUBLISHED' and broker_preference = 'WITHOUT_BROKER' and property_type <> 'SHARED'
                         and owner_id in (select id from profiles where not is_deleted) order by title limit 1`);
  const [rs] = await as(TN, async () => q(`select * from reserve_visit($1, $2)`, [wb.id, await day(3, 12)]));
  ok(rs.status === 'REQUESTED', 'Without-Broker reservation starts REQUESTED');
  await q(`update calendar_events set scheduled_datetime = now() + interval '1 hour' where reservation_id = $1`, [rs.id]);
  await q(`select process_calendar()`);
  ok((await q(`select status::text s from visit_reservations where id = $1`, [rs.id]))[0].s === 'UNLOCKED', 'unconfirmed owner visit unlocks with its event (no longer stuck in REQUESTED)');
  await q(`update calendar_events set scheduled_datetime = now() - interval '1 minute' where reservation_id = $1`, [rs.id]);
  await q(`select process_calendar()`);
  ok((await q(`select status::text s from visit_reservations where id = $1`, [rs.id]))[0].s === 'HANDED_OFF_OFFLINE', '…and is handed off after the visit time');

  // blocks stop the contact unlock; suspended users get no contact and can't report
  const [ue] = await q(`select e.id, e.tenant_id, e.broker_id from calendar_events e
      join profiles pt on pt.id = e.tenant_id and not pt.is_deleted join profiles pb on pb.id = e.broker_id and not pb.is_deleted
     where e.event_type = 'TENANT_VISIT' and e.broker_id is not null and e.status <> 'CANCELLED' and e.unlock_at <= now() limit 1`);
  if (ue) {
    ok((await as(ue.tenant_id, () => q(`select * from get_counterpart_contact($1)`, [ue.id]))).length === 1, 'unlocked event returns the contact');
    await as(ue.tenant_id, () => q(`select block_user($1)`, [ue.broker_id]));
    ok((await as(ue.tenant_id, () => q(`select * from get_counterpart_contact($1)`, [ue.id]))).length === 0, 'after a block the tenant gets no contact');
    ok((await as(ue.broker_id, () => q(`select * from get_counterpart_contact($1)`, [ue.id]))).length === 0, '…and neither does the blocked agent');
    await as(ue.tenant_id, () => q(`select unblock_user($1)`, [ue.broker_id]));
    await as(ADMIN, () => q(`select admin_suspend_user($1, true)`, [ue.broker_id]));
    await expectError(ue.broker_id, `select * from get_counterpart_contact($1)`, [ue.id], 'ACCOUNT_SUSPENDED', 'a suspended agent gets no contact');
    await expectError(ue.broker_id, `select submit_report('SPAM', 'x', null, null, $1)`, [ue.tenant_id], 'ACCOUNT_SUSPENDED', 'a suspended user cannot file reports');
    await as(ADMIN, () => q(`select admin_suspend_user($1, false)`, [ue.broker_id]));
  } else ok(false, 'seed has an unlocked agent visit');

  // admin_set_broker_suspended moves a live offer on, like admin_suspend_user
  const [pa] = await q(`select la.id, la.broker_id from lead_attempts la join leads l on l.current_attempt_id = la.id where la.decision = 'PENDING' limit 1`);
  if (pa) {
    await as(ADMIN, () => q(`select admin_set_broker_suspended($1, true)`, [pa.broker_id]));
    ok((await q(`select decision::text d from lead_attempts where id = $1`, [pa.id]))[0].d === 'REJECTED', 'suspending from the Agents table passes the live offer on');
    await as(ADMIN, () => q(`select admin_set_broker_suspended($1, false)`, [pa.broker_id]));
  } else ok(false, 'a pending lead attempt exists');

  // an admin takedown sticks
  const [tl] = await q(`select l.id, l.owner_id from listings l join profiles p on p.id = l.owner_id and not p.is_deleted where l.status = 'PUBLISHED' limit 1`);
  await as(ADMIN, () => q(`select admin_set_listing_inactive($1)`, [tl.id]));
  await expectError(tl.owner_id, `select owner_set_listing_status($1, 'PUBLISHED')`, [tl.id], 'LISTING_TAKEN_DOWN', 'the owner cannot re-list a listing Dwello took down');

  // e-mail retry: a released claim is picked up again, at most 5 times
  await q(`select claim_notifications_for_email(10000)`);
  await q(`select notify($1, 'VISIT_CANCELLED', '{}'::jsonb)`, [TN]);
  const [n1] = await q(`select id from claim_notifications_for_email(100)`);
  ok(!!n1, 'new notification is claimed');
  ok((await q(`select count(*)::int n from claim_notifications_for_email(100)`))[0].n === 0, 'a claimed row is not claimed twice');
  for (let i = 0; i < 4; i++) { await q(`select release_notification_claim($1)`, [n1.id]); await q(`select claim_notifications_for_email(100)`); }
  await q(`select release_notification_claim($1)`, [n1.id]);
  ok((await q(`select count(*)::int n from claim_notifications_for_email(100)`))[0].n === 0, 'after 5 failed tries it is no longer retried');
  await expectError(TN, `select release_notification_claim($1)`, [n1.id], 'permission denied', 'clients cannot release claims');

  // 1800 follow-ups
  await expectError(TN, `select is_blocked_between($1, $2)`, [K1, T1], 'permission denied', 'clients cannot probe who blocked whom');
  if (pa) {
    await as(ADMIN, () => q(`select admin_suspend_user($1, true)`, [pa.broker_id]));
    await as(ADMIN, () => q(`select admin_set_broker_suspended($1, false)`, [pa.broker_id]));
    const [sp] = await q(`select p.suspended_at, bp.suspended from profiles p join broker_profiles bp on bp.user_id = p.id where p.id = $1`, [pa.broker_id]);
    ok(sp.suspended_at === null && sp.suspended === false, 'reinstating from the Agents table clears both suspension flags');
  }
  // owner deletion closes an accepted creator's work like cancel_owner_request does
  const rq4 = await submit();
  const o4 = await offeredTo(rq4.id);
  await as(o4.creator_id, () => q(`select creator_respond($1, true)`, [o4.id]));
  await as(o4.creator_id, () => q(`select creator_save_listing($1, '{"title":"Owner leaves"}'::jsonb)`, [o4.id]));
  await as(OW, () => q(`select delete_my_account()`));
  ok((await q(`select status::text s from listings where request_id = $1`, [rq4.id]))[0].s === 'INACTIVE', "owner deletion takes the creator's draft offline");
  ok((await q(`select count(*)::int n from notifications where user_id = $1 and type = 'REQUEST_CANCELLED' and payload->>'request_id' = $2`, [o4.creator_id, rq4.id]))[0].n === 1, '…and notifies the accepted creator once');
  await expectError(o4.creator_id, `select creator_submit($1)`, [o4.id], 'REQUEST_CANCELLED', '…who can no longer publish it');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
