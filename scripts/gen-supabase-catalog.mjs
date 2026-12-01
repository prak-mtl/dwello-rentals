// Generates supabase/CATALOG.md: a reference of everything the migrations create, read from the
// migrated schema (PGlite, no Docker) plus the migration/function source files. It is always derived
// from code, so it can't drift: `npm run docs:supabase` rewrites it, `npm run docs:supabase:check`
// fails (exit 1) if it is stale. Descriptions come from the SQL comment block right above each
// function's latest definition, so document a function by commenting it in the migration.
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { bootDb, supabaseDir } from './pglite-supabase.mjs';

const CHECK = process.argv.includes('--check');
const OUT = join(supabaseDir, 'CATALOG.md');
const MIG_DIR = join(supabaseDir, 'migrations');
const migFiles = readdirSync(MIG_DIR).filter((f) => f.endsWith('.sql')).sort();
const src = Object.fromEntries(migFiles.map((f) => [f, readFileSync(join(MIG_DIR, f), 'utf8')]));
const short = (f) => f.replace(/^\d{10}(\d{4})_(.+)\.sql$/, '$1 $2'); // "1700 fixes"
const tag = (f) => f.slice(10, 14);                                    // "1700"

// ---------- source parsing ----------
const cleanComment = (lines) => lines
  .map((l) => l.replace(/^\s*--\s?/, '').replace(/^-{3,}\s*/, '').replace(/\s*-{3,}\s*$/, '').trim())
  .filter((l) => l && !/^=+$/.test(l))
  .join(' ').replace(/\s+/g, ' ').trim();

/** name -> [{ file, line, comment, section }] in migration order */
const fnDefs = {};
for (const f of migFiles) {
  const lines = src[f].split('\n');
  let section = '';
  lines.forEach((l, i) => {
    const sec = l.match(/^--\s*-{3,}\s*(.+?)\s*-{3,}\s*$/);
    if (sec) section = sec[1];
    const m = l.match(/create\s+(?:or\s+replace\s+)?function\s+public\.(\w+)\s*\(/i);
    if (!m) return;
    const above = [];
    for (let j = i - 1; j >= 0 && /^\s*--/.test(lines[j]); j--) above.unshift(lines[j]);
    // a section banner directly above isn't a description of this function
    const comment = cleanComment(above.filter((x) => !/^--\s*-{3,}.*-{3,}\s*$/.test(x)));
    (fnDefs[m[1]] ??= []).push({ file: f, line: i + 1, comment, section });
  });
}

/** cron jobs: last schedule per job name wins */
const cron = {};
for (const f of migFiles) {
  for (const m of src[f].matchAll(/cron\.schedule\(\s*'([^']+)'\s*,\s*'([^']+)'\s*,\s*\$\$([\s\S]*?)\$\$\s*\)/g)) {
    cron[m[1]] = { schedule: m[2], file: f, cmd: m[3].replace(/\s+/g, ' ').trim() };
  }
}

/** realtime publication + replica identity */
const realtime = new Map();
for (const f of migFiles) {
  for (const m of src[f].matchAll(/alter\s+publication\s+supabase_realtime\s+add\s+table\s+([^;]+);/gi)) {
    for (const t of m[1].split(',').map((x) => x.trim().replace(/^public\./, ''))) if (!realtime.has(t)) realtime.set(t, f);
  }
}
const replicaFull = new Set([...Object.values(src).join('\n').matchAll(/alter\s+table\s+public\.(\w+)\s+replica\s+identity\s+full/gi)].map((m) => m[1]));

/** edge functions */
const fnDir = join(supabaseDir, 'functions');
const edge = existsSync(fnDir) ? readdirSync(fnDir).filter((d) => existsSync(join(fnDir, d, 'index.ts'))).sort().map((d) => {
  const code = readFileSync(join(fnDir, d, 'index.ts'), 'utf8');
  const uniq = (re) => [...new Set([...code.matchAll(re)].map((m) => m[1]))].sort();
  const top = code.split('\n'); const lead = top.slice(0, top.findIndex((l) => !l.startsWith('//')));
  const para = lead.slice(0, lead.findIndex((l) => /^\/\/\s*$/.test(l)) === -1 ? lead.length : lead.findIndex((l) => /^\/\/\s*$/.test(l)));
  const header = cleanComment(para.map((l) => l.replace(/^\/\/\s?/, '-- ')));
  return { name: d, env: uniq(/Deno\.env\.get\('([A-Z0-9_]+)'\)/g), rpcs: uniq(/\.rpc\('([a-z_]+)'/g),
    types: uniq(/^\s{2}([A-Z_]+):\s*\{\s*subject/gm), header };
}) : [];

// ---------- schema introspection ----------
const db = await bootDb();
const q = async (sql, p) => (await db.query(sql, p)).rows;
const code = (s) => `\`${flat(s).replace(/`/g, "'").replace(/\|/g, '\\|')}\``;
const flat = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const clip = (s, n = 140) => { const t = flat(s); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const cell = (s) => flat(s).replace(/\|/g, '\\|');
const roles = (o) => ['anon', 'authenticated', 'service_role'].filter((r) => o[r]).map((r) => ({ anon: 'anon', authenticated: 'auth', service_role: 'service' })[r]).join(', ') || '—';

const enums = await q(`select t.typname name, string_agg(e.enumlabel, ', ' order by e.enumsortorder) vals
  from pg_type t join pg_enum e on e.enumtypid = t.oid join pg_namespace n on n.oid = t.typnamespace
  where n.nspname = 'public' group by 1 order by 1`);

const tables = await q(`select c.oid, c.relname name, c.relrowsecurity rls from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r' order by 1`);
const views = await q(`select c.relname name, coalesce(array_to_string(c.reloptions, ', '), '') opts, pg_get_viewdef(c.oid, true) def
  from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'v' order by 1`);
const cols = await q(`select c.relname tbl, a.attname col, format_type(a.atttypid, a.atttypmod) typ, a.attnotnull nn,
    pg_get_expr(d.adbin, d.adrelid) def, a.attnum
  from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
  left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
  where n.nspname = 'public' and c.relkind in ('r','v') and a.attnum > 0 and not a.attisdropped order by c.relname, a.attnum`);
const cons = await q(`select c.relname tbl, k.conname name, k.contype t, pg_get_constraintdef(k.oid) def
  from pg_constraint k join pg_class c on c.oid = k.conrelid join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' order by 1, k.contype, 2`);
const idx = await q(`select tablename tbl, indexname name, indexdef def from pg_indexes i
  where schemaname = 'public' and not exists (select 1 from pg_constraint k where k.conname = i.indexname) order by 1, 2`);
const pols = await q(`select schemaname sch, tablename tbl, policyname name, cmd, array_to_string(roles, ', ') roles, qual, with_check
  from pg_policies where schemaname in ('public','storage') order by 1, 2, 3`);
const tgrants = await q(`select c.relname tbl, r.rolname role,
    has_table_privilege(r.rolname, c.oid, 'SELECT') s, has_table_privilege(r.rolname, c.oid, 'INSERT') i,
    has_table_privilege(r.rolname, c.oid, 'UPDATE') u, has_table_privilege(r.rolname, c.oid, 'DELETE') d
  from pg_class c join pg_namespace n on n.oid = c.relnamespace cross join pg_roles r
  where n.nspname = 'public' and c.relkind in ('r','v') and r.rolname in ('anon','authenticated') order by 1, 2`);
const colUpd = await q(`select table_name tbl, grantee role, string_agg(column_name, ', ' order by column_name) cols
  from information_schema.column_privileges where table_schema = 'public' and privilege_type = 'UPDATE'
    and grantee in ('anon','authenticated') group by 1, 2`);
const trigs = await q(`select c.relname tbl, t.tgname name, p.proname fn, pg_get_triggerdef(t.oid) def
  from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
  join pg_proc p on p.oid = t.tgfoid where not t.tgisinternal and n.nspname in ('public','auth') order by 1, 2`);
const fns = await q(`select p.proname name, pg_get_function_identity_arguments(p.oid) args, pg_get_function_result(p.oid) ret,
    p.prosecdef definer, p.provolatile vol,
    has_function_privilege('anon', p.oid, 'EXECUTE') anon, has_function_privilege('authenticated', p.oid, 'EXECUTE') authenticated,
    has_function_privilege('service_role', p.oid, 'EXECUTE') service_role
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prokind = 'f'
    and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e') order by 1, 2`);
const buckets = await q(`select id, public, file_size_limit, array_to_string(allowed_mime_types, ', ') mimes from storage.buckets order by 1`);
await db.close();

// ---------- render ----------
const out = [];
const w = (...l) => out.push(...l);
w('# Supabase catalog (generated)', '',
  '> **Generated by `scripts/gen-supabase-catalog.mjs`. Do not edit by hand.** Run `npm run docs:supabase` after changing anything under `supabase/`; `npm run docs:supabase:check` fails when this file is stale.',
  '> Behaviour, rationale and flows live in [README.md](README.md), [docs/specs](../docs/specs/README.md) and [docs/design](../docs/design/README.md). Descriptions below are the SQL comments above each definition, so write the comment in the migration.',
  '',
  `Counts: ${migFiles.length} migrations · ${tables.length} tables · ${views.length} views · ${enums.length} enums · ${fns.length} functions · ${trigs.length} triggers · ${Object.keys(cron).length} cron jobs · ${buckets.length} storage buckets · ${edge.length} edge function(s)`,
  '', '## Contents', '',
  '1. [Migrations](#migrations)', '2. [Enums](#enums)', '3. [Tables](#tables)', '4. [Views](#views)', '5. [Functions](#functions)',
  '6. [Triggers](#triggers)', '7. [Cron jobs](#cron-jobs)', '8. [Realtime](#realtime)', '9. [Storage](#storage)', '10. [Edge functions](#edge-functions)', '');

// migrations
w('## Migrations', '', '| # | File | Header | Functions (re)defined |', '|---|---|---|---|');
for (const f of migFiles) {
  const head = cleanComment(src[f].split('\n').slice(0, 12).filter((l) => l.startsWith('--')).slice(0, 4));
  const defined = Object.entries(fnDefs).filter(([, d]) => d.some((x) => x.file === f)).length;
  w(`| ${tag(f)} | \`${f}\` | ${cell(clip(head.replace(/^Dwello\s*·\s*\d{4}\s*/, ''), 160))} | ${defined} |`);
}
w('');

// enums
w('## Enums', '', '| Enum | Values |', '|---|---|');
for (const e of enums) w(`| \`${e.name}\` | ${e.vals} |`);
w('');

// tables
const grantLine = (tbl) => {
  const g = tgrants.filter((x) => x.tbl === tbl);
  return g.map((x) => {
    const p = [x.s && 'select', x.i && 'insert', x.u && 'update', x.d && 'delete'].filter(Boolean);
    const cu = !x.u && colUpd.find((c) => c.tbl === tbl && c.role === x.role);
    if (cu) p.push(`update(${cu.cols})`);
    return `${x.role === 'authenticated' ? 'auth' : x.role}: ${p.join(', ') || '—'}`;
  }).join(' · ');
};
const createdIn = (name, kind = 'table') => migFiles.find((f) => new RegExp(`create\\s+${kind}\\s+(if\\s+not\\s+exists\\s+)?public\\.${name}\\b`, 'i').test(src[f]));
w('## Tables', '', 'Client grants are what `anon` / `authenticated` can do directly (RLS still applies). Status changes go through RPCs.', '');
for (const t of tables) {
  const cf = createdIn(t.name);
  w(`### \`${t.name}\``, '', `Created in ${cf ? `\`${short(cf)}\`` : '?'} · RLS ${t.rls ? 'on' : '**off**'} · grants: ${grantLine(t.name)}`, '');
  w('| Column | Type | Null | Default |', '|---|---|---|---|');
  for (const c of cols.filter((c) => c.tbl === t.name)) w(`| \`${c.col}\` | ${cell(c.typ)} | ${c.nn ? 'no' : 'yes'} | ${c.def ? code(clip(c.def, 70)) : ''} |`);
  const tc = cons.filter((c) => c.tbl === t.name && c.t !== 'n');
  const ti = idx.filter((i) => i.tbl === t.name);
  if (tc.length || ti.length) {
    w('', '| Constraint / index | Definition |', '|---|---|');
    for (const c of tc) w(`| \`${c.name}\` | ${code(clip(c.def, 180))} |`);
    for (const i of ti) w(`| \`${i.name}\` | ${code(clip(i.def.replace(/ ON public\.\w+ USING btree/, ''), 180))} |`);
  }
  const tp = pols.filter((p) => p.sch === 'public' && p.tbl === t.name);
  if (tp.length) {
    w('', '| Policy | Cmd | Roles | Using / check |', '|---|---|---|---|');
    for (const p of tp) w(`| \`${p.name}\` | ${p.cmd} | ${p.roles} | ${code(clip([p.qual, p.with_check && `check: ${p.with_check}`].filter(Boolean).join(' · '), 200))} |`);
  }
  w('');
}

// views
w('## Views', '', '| View | Options | Grants | Columns |', '|---|---|---|---|');
for (const v of views) w(`| \`${v.name}\` | ${v.opts || '—'} | ${grantLine(v.name)} | ${cols.filter((c) => c.tbl === v.name).map((c) => c.col).join(', ')} |`);
w('');

// functions
w('## Functions', '',
  'Grouped by the migration that first created them. **Defined in** lists every migration that (re)defines the function; the last one is live. EXECUTE: `anon` / `auth` (authenticated) / `service`. `definer` = SECURITY DEFINER (runs as owner, bypasses RLS). Volatility: i = immutable, s = stable, v = volatile.', '');
const byOrigin = {};
for (const f of fns) {
  const d = fnDefs[f.name] ?? [];
  const origin = d[0]?.file ?? '(not found in migrations)';
  (byOrigin[origin] ??= []).push({ ...f, defs: d });
}
for (const origin of Object.keys(byOrigin).sort()) {
  w(`### ${origin.endsWith('.sql') ? short(origin) : origin}`, '', '| Function | Returns | Sec · vol | EXECUTE | Defined in | Description |', '|---|---|---|---|---|---|');
  for (const f of byOrigin[origin]) {
    const last = f.defs.at(-1);
    const isNote = (c) => /^(before|after|fix|was|now)\b[:\s]/i.test(c);
    const described = [...f.defs].reverse().find((x) => x.comment && !isNote(x.comment));
    const desc = described?.comment || (last?.section ? `§ ${last.section}` : '');
    w(`| \`${f.name}(${cell(f.args)})\` | ${cell(clip(f.ret.replace(/^TABLE\((.*)\)$/, (_, c) => `TABLE(${c.split(', ').map((x) => x.split(' ')[0]).join(', ')})`), 120))} | ${f.definer ? 'definer' : 'invoker'} · ${f.vol} | ${roles(f)} | ${f.defs.map((x) => `${tag(x.file)}:${x.line}`).join(', ')} | ${cell(clip(desc, 220))} |`);
  }
  w('');
}

// triggers
w('## Triggers', '', '| Table | Trigger | Function | Definition |', '|---|---|---|---|');
for (const t of trigs) w(`| \`${t.tbl}\` | \`${t.name}\` | \`${t.fn}\` | ${code(clip(t.def.replace(/^CREATE TRIGGER \w+ /, '').replace(/ ON (public|auth)\.\w+/, ''), 170))} |`);
w('');

// cron
w('## Cron jobs', '', 'Not run by the PGlite harness (`*_cron*` migrations are skipped); tests call the job functions directly.', '', '| Job | Schedule | Last scheduled in | Command |', '|---|---|---|---|');
for (const [name, c] of Object.entries(cron).sort()) w(`| \`${name}\` | \`${c.schedule}\` | \`${short(c.file)}\` | ${code(clip(c.cmd, 160))} |`);
w('');

// realtime
w('## Realtime', '', 'Tables in the `supabase_realtime` publication (changes are delivered through RLS).', '', '| Table | Added in | Replica identity |', '|---|---|---|');
for (const [t, f] of [...realtime.entries()].sort()) w(`| \`${t}\` | \`${short(f)}\` | ${replicaFull.has(t) ? 'full (UPDATE payloads carry old row)' : 'default'} |`);
w('');

// storage
w('## Storage', '', '| Bucket | Public | Size limit | MIME types |', '|---|---|---|---|');
for (const b of buckets) w(`| \`${b.id}\` | ${b.public ? 'yes' : 'no'} | ${b.file_size_limit ? `${Math.round(b.file_size_limit / 1048576)} MiB` : '—'} | ${b.mimes || 'any'} |`);
w('', '| Policy (storage.objects) | Cmd | Roles | Using / check |', '|---|---|---|---|');
for (const p of pols.filter((p) => p.sch === 'storage')) w(`| \`${cell(p.name)}\` | ${p.cmd} | ${p.roles} | ${code(clip([p.qual, p.with_check && `check: ${p.with_check}`].filter(Boolean).join(' · '), 200))} |`);
w('');

// edge
w('## Edge functions', '');
for (const e of edge) {
  w(`### \`${e.name}\``, '', e.header, '',
    `- Env: ${e.env.map((x) => `\`${x}\``).join(', ') || '—'}`,
    `- RPCs called: ${e.rpcs.map((x) => `\`${x}\``).join(', ') || '—'}`,
    `- Notification templates: ${e.types.map((x) => `\`${x}\``).join(', ') || '—'}`, '');
}

const md = `${out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
if (CHECK) {
  const cur = existsSync(OUT) ? readFileSync(OUT, 'utf8') : '';
  if (cur !== md) { console.error('✗ supabase/CATALOG.md is stale. Run `npm run docs:supabase` and commit the result.'); process.exit(1); }
  console.log('✓ supabase/CATALOG.md is up to date');
} else {
  writeFileSync(OUT, md);
  console.log(`wrote ${OUT} (${md.split('\n').length} lines)`);
}
