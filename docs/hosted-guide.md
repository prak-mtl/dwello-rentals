# Hosted Dwello: log in, become admin, add data

Site: https://prak-mtl.github.io/dwello-rentals/
Studio (Supabase dashboard): https://supabase.com/dashboard/project/jyqzhjqchxgdwnaqtrre

**Current state (2026-12-01):** the demo seed is loaded in **public demo mode** (§4A), and `prak.mtl6@gmail.com` is admin. Every step below happens either in the app or in Studio's **SQL Editor** (left sidebar → SQL Editor → New query → paste → Run).

---

## 1. Log in

Dwello has no passwords. You sign in with a one-time email (or SMS) code.

1. Open the site → **Log in or sign up** → enter your email → **Continue**.
2. Check your inbox (and spam) for an email from Supabase Auth.
   - **Until custom SMTP is set up** (see §5), the email has a **link**, not a 6-digit code. Click the link. It opens the site already signed in, and you can ignore the code screen. Each link works **once** and expires after 10 minutes, and requesting a new one cancels the old one. If you see `otp_expired`, request a fresh email and click only the newest link.
   - After SMTP is set up, the email has the 6-digit code and you type it in.
3. First time only: the app asks for your first name, last name and date of birth (the sign-up page). Fill it in.

**Email limit:** Supabase's built-in mailer sends only a few emails per hour for the whole project. If no email arrives, wait, or use the next option.

### Log in without waiting for an email

You can make a one-time login link yourself. This also works for test accounts with no real inbox. Run on your machine (needs the Supabase CLI, already logged in):

```sh
KEY=$(supabase projects api-keys --project-ref jyqzhjqchxgdwnaqtrre --reveal -o json \
  | python3 -c "import sys,json;print([k['api_key'] for k in json.load(sys.stdin)['keys'] if k['type']=='secret'][0])")

curl -s -X POST https://jyqzhjqchxgdwnaqtrre.supabase.co/auth/v1/admin/generate_link \
  -H "apikey: $KEY" -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
  -d '{"type":"magiclink","email":"you@example.com"}' \
  | python3 -c "import sys,json;d=json.load(sys.stdin);print(d.get('action_link') or d['properties']['action_link'])"
```

Open the printed link in your browser. It works once and expires after an hour. It creates the account if the email is new. Never share the secret key (`sb_secret_…`): it bypasses all security rules.

---

## 2. Make yourself admin

1. Log in once (§1) so your account exists.
2. In Studio → SQL Editor, run (with your email):

   ```sql
   insert into public.user_roles (user_id, role)
   select id, 'admin' from auth.users where email = 'you@example.com'
   on conflict do nothing;
   ```

3. Reload the site. Open the profile menu (top right) → **Admin console**, or go to `/dwello-rentals/admin`.

To check who is admin:

```sql
select u.email, r.role from public.user_roles r join auth.users u on u.id = r.user_id order by 2, 1;
```

More admins can then be added from the app (Admin → Creators grants the creator role), or with the same SQL insert.

---

## 3. Add data: the real way (through the app)

Listings are never typed in by owners or admins. A listing goes live like this:

| Step | Who | Where |
|---|---|---|
| 1. Become owner | Any user | `/join` → **List your property** (owner) |
| 2. Submit a property request | Owner | `/owner/new`: address, locality, type, BHK, on-site visit slot |
| 3. Give someone the creator role | Admin | Admin → **Creators** → grant creator to a user |
| 4. Set up the creator | Creator | `/creator`: mark **Available**, add the request's **locality**, add weekly slots |
| 5. Get the request to the creator | Automatic, or Admin | New requests go to an available creator in that locality. If none matched, the request is in Admin → **Unassigned** → assign the creator |
| 6. Accept the offer | Creator | `/creator` inbox → **Accept** |
| 7. Complete the 5 tasks and submit | Creator | `/creator/assignment/:id`: listing details, verification, photos/videos, ₹1,500 on-site payment record, then **Submit** |

On submit the listing is **published immediately** and appears on Home and Map.

Tips:
- Use separate accounts for owner, creator and broker so it matches real use. With Gmail you can use aliases that all land in one inbox: `you+owner@gmail.com`, `you+creator@gmail.com`. Use the login-link command in §1 to avoid the email limit.
- Uploads are capped at **50 MB per file** on the free tier, so keep videos short.
- Brokers: `/join` → broker, pick localities. Tokens for leads are managed by admin in Admin → Config / wallets.

Full flow spec: `docs/specs/features/owner-creator-publish.md`.

---

## 4. Add data: load the demo seed (optional)

`supabase/seed.sql` creates the same demo data as local dev: 24 listings in 6 localities, owners, creators, agents, tenants, and live reservations and leads. All demo accounts share the **public password `dwello-demo`**, and the seed turns on `demo_mode`.

**Load it:** in Studio → SQL Editor, paste the whole of `supabase/seed.sql` and run it. Loaded on the hosted project on 2026-12-01 by wrapping it in `begin; … commit;` and running `supabase db query --remote --yes -f <file>`, so a failure rolls back. Don't re-run it: the users are skipped, but listings and scenarios would be duplicated. Demo media files aren't in Storage, so seeded listings may show placeholder images.

Then pick **one** of the two setups:

### A. Public demo: anyone can try every persona

Leave it as loaded. With `demo_mode` on, the site shows a **demo persona switcher** (flask icon) that signs visitors straight in as Tenant, Owner, Creator, Agent or **Admin**, with no email needed.

⚠️ This means **any visitor can use the admin console** and change config, users and listings. Use it only for a throwaway demo, not with real users or real data.

### B. Private: demo data, no public logins

Lock the demo accounts and hide the switcher:

```sql
update public.app_config set demo_mode = false;
update auth.users
   set encrypted_password = crypt(gen_random_uuid()::text, gen_salt('bf'))
 where email like '%@dwello.in';
```

To use a demo persona yourself, point its email at an inbox you own, then log in with §1:

```sql
update auth.users set email = 'you+demoowner@gmail.com' where email = 'owner1@dwello.in';
```

Demo IDs: `…a1` admin, `b*` owners, `c*` creators, `d*` agents, `e*` tenants (see `supabase/README.md` §7).

**There's no one-step undo.** Listings, chats and visits reference users without cascading deletes, so the demo data can't be cleanly removed by deleting the demo users. Load the seed only on a project you're happy to keep as a demo; for a clean production start, use a separate Supabase project.

---

## 5. Turn on proper email codes (recommended)

Needed so the 6-digit code screen works and emails aren't limited to a few per hour.

1. Create a free account at resend.com, add and verify your sending domain, and create an API key.
2. Studio → **Authentication → Emails → SMTP Settings** → enable custom SMTP:
   host `smtp.resend.com`, port `465`, user `resend`, password = the API key, sender `no-reply@<your-domain>`.
3. Push the Dwello code templates: `supabase config push --yes` (now allowed, because custom SMTP is on).
4. Turn on notification emails from the app (bookings, offers):
   `supabase secrets set RESEND_API_KEY=<key> MAIL_FROM='Dwello <no-reply@<your-domain>>'`

---

## Where to look in Studio

| What | Studio page |
|---|---|
| Users, sign-ins | Authentication → Users |
| Any table (listings, owner_requests, …) | Table Editor. Read here, but make changes through the app: business rules live in RPCs |
| Uploaded photos/videos | Storage → `listing-media` |
| Cron and email fan-out | SQL: `select * from cron.job_run_details order by start_time desc limit 20;` |
| App knobs (demo mode, response windows, token costs) | The app's Admin → Config (stored in `app_config`) |
