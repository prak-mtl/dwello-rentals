// Supabase Edge Function: e-mail + WhatsApp fan-out for in-app notifications.
// Invoked every minute by pg_cron (migration 1600_notifications_cron_vault). Idempotent: a row is claimed
// by setting emailed_at in the same UPDATE ... RETURNING, so overlapping runs never send twice. If the
// e-mail fails, the row is handed back (release_notification_claim) and retried, up to 5 tries within a day.
//
// Channels follow notification_prefs (S25):
//   account   → e-mail always (locked on); WhatsApp if messages_whatsapp (visit-critical alerts)
//   messages  → WhatsApp only, if messages_whatsapp
//   updates   → e-mail if updates_email, WhatsApp if updates_whatsapp
// WhatsApp is a STUB: it logs unless WHATSAPP_API_URL + WHATSAPP_API_TOKEN are set (then it POSTs
// { to, text } to that URL, so a provider adapter can be dropped in later).
//
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, RESEND_API_KEY (optional; dry-run logs if absent),
//      MAIL_FROM (default "Dwello <no-reply@dwello.in>"), WHATSAPP_API_URL, WHATSAPP_API_TOKEN (optional)
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.46.1';

type Category = 'account' | 'messages' | 'updates';
type Tpl = { subject: string; body: (p: Record<string, unknown>) => string; category: Category; email?: boolean };
const when = (v: unknown) => (v ? ` on ${new Date(String(v)).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })} IST` : '');

const TEMPLATES: Record<string, Tpl> = {
  CONTACT_UNLOCKED: {
    subject: 'Contact details are now available for your visit',
    body: (p) => `Your visit${when(p.visit_at)} is less than 4 hours away. Open Dwello to see the name and phone number. Coordinate your visit directly. Everything from here happens offline.`,
    category: 'account',
  },
  VISIT_SCHEDULED: { subject: 'Your visit is scheduled', body: (p) => `A visit has been scheduled${when(p.visit_at)}.`, category: 'account' },
  VISIT_REQUESTED: { subject: 'New visit request for your home', body: (p) => `A tenant asked to visit${when(p.visit_at)}. Open Dwello to confirm the time.`, category: 'account' },
  VISIT_CANCELLED: { subject: 'A visit was cancelled', body: () => 'One of your Dwello visits was cancelled. Open Dwello for the details.', category: 'account' },
  AGENT_ASSIGNED: { subject: 'An agent accepted your visit request', body: () => 'Open Dwello to chat with your agent.', category: 'account' },
  LISTING_PUBLISHED: { subject: 'Your listing is live on Dwello', body: (p) => `"${p.title ?? 'Your property'}" is now published.`, category: 'account' },
  LEAD_OFFERED: { subject: 'New lead: respond within the window', body: () => 'A new lead is waiting for you on Dwello. It moves to the next agent when the timer runs out.', category: 'account' },
  WALLET_CREDITED: { subject: 'Tokens added to your wallet', body: (p) => `${p.tokens ?? ''} tokens were added to your Dwello wallet.`, category: 'account' },
  REQUEST_OFFERED: { subject: 'New on-site request near you', body: (p) => `An owner${p.locality ? ` in ${p.locality}` : ''} needs a content creator. Accept or pass on Dwello before it moves on.`, category: 'account' },
  CREATOR_ASSIGNED: { subject: 'A content creator accepted your request', body: (p) => `Your Dwello content creator will visit${when(p.onsite_at)}.`, category: 'account' },
  AGENT_ASSIGNED_TO_LISTING: { subject: 'An agent is handling your listing', body: () => 'A Dwello agent accepted your listing and will bring tenants to visit.', category: 'account' },
  TOPUP_REJECTED: { subject: 'Your top-up request was declined', body: (p) => `Your wallet top-up request was declined${p.note ? `: ${p.note}` : '.'}`, category: 'account' },
  LISTING_DEACTIVATED: { subject: 'One of your listings was marked unavailable', body: () => 'Following a report, Dwello marked one of your listings unavailable. Reply to this email if you think this is a mistake.', category: 'account' },
  LISTING_NO_LONGER_AVAILABLE: { subject: 'A home you asked about is no longer available', body: () => 'A home you reserved a visit for is no longer available. Your visit was cancelled.', category: 'account' },
  REQUEST_CANCELLED: { subject: 'An on-site request was cancelled', body: (p) => `The owner${p.locality ? ` in ${p.locality}` : ''} cancelled their request, so you don't need to visit.`, category: 'account' },
  RESERVATION_UNASSIGNED: { subject: "We're still finding an agent for your visit", body: () => "No agent was free to take your visit request yet. Dwello's team will assign one and let you know.", category: 'account' },
  // admin queues
  REQUEST_UNASSIGNED: { subject: 'Owner request needs a creator', body: (p) => `No creator accepted a request${p.locality ? ` in ${p.locality}` : ''}. Assign one from the admin console.`, category: 'account' },
  LEAD_UNASSIGNED: { subject: 'Lead needs an agent', body: () => 'No agent accepted a lead. Assign one from the admin console.', category: 'account' },
  TOPUP_REQUESTED: { subject: 'New wallet top-up request', body: (p) => `An agent requested ${p.tokens ?? ''} tokens. Review it in the admin console.`, category: 'account' },
  REPORT_SUBMITTED: { subject: 'New report to review', body: () => 'A user submitted a report. Review it in the admin console.', category: 'account' },
  NEW_MESSAGE: { subject: 'New message on Dwello', body: () => 'You have a new message on Dwello.', category: 'messages', email: false },
};

async function sendWhatsApp(to: string, text: string) {
  const url = Deno.env.get('WHATSAPP_API_URL'); const token = Deno.env.get('WHATSAPP_API_TOKEN');
  if (!url || !token) { console.log('[whatsapp stub]', to.replace(/\d(?=\d{4})/g, '•'), text.slice(0, 80)); return true; }
  const r = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ to, text }) });
  return r.ok;
}

Deno.serve(async (req) => {
  const auth = req.headers.get('Authorization') ?? '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  if (auth !== `Bearer ${serviceKey}`) return new Response('forbidden', { status: 403 });

  const db = createClient(Deno.env.get('SUPABASE_URL')!, serviceKey);
  const { data: claimed, error } = await db.rpc('claim_notifications_for_email', { p_limit: 100 });
  if (error) return new Response(error.message, { status: 500 });

  const resendKey = Deno.env.get('RESEND_API_KEY');
  const from = Deno.env.get('MAIL_FROM') ?? 'Dwello <no-reply@dwello.in>';
  let emailed = 0, whatsapped = 0;
  type Row = { id: string; type: string; payload: Record<string, unknown>; email: string | null; phone: string | null;
    updates_email: boolean; messages_whatsapp: boolean; updates_whatsapp: boolean };
  for (const n of (claimed ?? []) as Row[]) {
    const tpl = TEMPLATES[n.type];
    if (!tpl) continue;
    const text = tpl.body(n.payload);
    const wantEmail = tpl.email !== false && (tpl.category === 'account' || (tpl.category === 'updates' && n.updates_email));
    const wantWa = (tpl.category === 'updates' ? n.updates_whatsapp : n.messages_whatsapp);
    if (wantEmail && n.email) {
      if (!resendKey) { console.log('[dry-run email]', n.email, tpl.subject); emailed++; }
      else {
        let sent = false;
        try {
          const r = await fetch('https://api.resend.com/emails', {
            method: 'POST', headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ from, to: n.email, subject: tpl.subject, text: `${text}\n\n— Dwello` }),
          });
          sent = r.ok;
          if (!r.ok) console.error('email failed', n.id, await r.text());
        } catch (e) { console.error('email failed', n.id, e); }
        if (sent) emailed++;
        else {
          // hand the row back so the next run retries it; skip WhatsApp now so a retry never sends it twice
          await db.rpc('release_notification_claim', { p_id: n.id });
          continue;
        }
      }
    }
    if (wantWa && n.phone && await sendWhatsApp(n.phone, text)) whatsapped++;
  }
  return Response.json({ claimed: claimed?.length ?? 0, emailed, whatsapped });
});
