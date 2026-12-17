const SENIOR_RANKS = ["SI", "ASI"];
const JUNIOR_RANKS = ["SGT", "CPL"];

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}
export function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(value + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}
export function addDays(value, days) {
  const d = new Date(value + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export function isTuesday(value) { return new Date(value + "T00:00:00Z").getUTCDay() === 2; }
function id() { return crypto.randomUUID(); }
async function readBody(request) {
  try { return await request.json(); } catch { return null; }
}
async function employeeHistory(db, ranks, start, end) {
  const placeholders = ranks.map(() => "?").join(",");
  const [people, counts, leaves] = await Promise.all([
    db.prepare(`SELECT id, force_no, rank, name FROM employees WHERE active=1 AND rank IN (${placeholders})`).bind(...ranks).all(),
    db.prepare(`SELECT a.employee_id, COUNT(*) AS duty_count, MAX(d.end_date) AS last_duty_end FROM runway_duty_assignments a JOIN runway_duties d ON d.id=a.duty_id WHERE a.slot_key IN (${ranks === SENIOR_RANKS ? "'senior'" : ranks === JUNIOR_RANKS ? "'junior_1','junior_2','junior_3'" : "'insp'"}) GROUP BY a.employee_id`).all(),
    db.prepare(`SELECT employee_id FROM leave_records WHERE from_date<=? AND to_date>=?`).bind(end, start).all(),
  ]);
  const countMap = new Map((counts.results || []).map(x => [x.employee_id, x]));
  const leaveSet = new Set((leaves.results || []).map(x => x.employee_id));
  const rankOrder = ranks;
  return (people.results || []).map(e => ({
    ...e,
    duty_count: Number(countMap.get(e.id)?.duty_count || 0),
    last_duty_end: countMap.get(e.id)?.last_duty_end || "",
    on_recorded_leave: leaveSet.has(e.id),
  })).sort((a,b) =>
    a.duty_count-b.duty_count ||
    (a.last_duty_end || "").localeCompare(b.last_duty_end || "") ||
    rankOrder.indexOf(a.rank)-rankOrder.indexOf(b.rank) ||
    String(a.force_no || "").localeCompare(String(b.force_no || ""), undefined, {numeric:true})
  );
}
async function selectAvailable(db, ranks, start, end, already, slotKey) {
  const people = await employeeHistory(db, ranks, start, end);
  const skipped = [];
  const available = [];
  for (const p of people) {
    if (already.has(p.id)) continue;
    if (p.on_recorded_leave) { skipped.push(p); continue; }
    available.push(p);
  }
  if (!available.length) return { selected: null, skipped };
  return { selected: available[0], skipped };
}
async function assignmentsFor(db, dutyId) {
  const rows = await db.prepare(`
    SELECT a.id, a.slot_key, a.slot_label, a.employee_id, a.original_employee_id,
      a.leave_declared, a.leave_note, e.force_no, e.rank, e.name,
      oe.force_no AS original_force_no, oe.rank AS original_rank, oe.name AS original_name
    FROM runway_duty_assignments a
    JOIN employees e ON e.id=a.employee_id
    LEFT JOIN employees oe ON oe.id=a.original_employee_id
    WHERE a.duty_id=? ORDER BY CASE a.slot_key WHEN 'senior' THEN 1 WHEN 'junior_1' THEN 2 WHEN 'junior_2' THEN 3 WHEN 'junior_3' THEN 4 ELSE 5 END
  `).bind(dutyId).all();
  return rows.results || [];
}
async function skipsFor(db, dutyId) {
  const rows = await db.prepare(`
    SELECT s.employee_id, s.slot_key, s.reason, e.force_no, e.rank, e.name
    FROM runway_duty_skips s JOIN employees e ON e.id=s.employee_id
    WHERE s.duty_id=? ORDER BY s.created_at, s.rowid
  `).bind(dutyId).all();
  return rows.results || [];
}
async function writeAudit(db, userId, action, entityId, details) {
  await db.prepare("INSERT INTO audit_log (id,user_id,action,entity_type,entity_id,details_json) VALUES (?,?,?,?,?,?)")
    .bind(id(), userId, action, "runway_duty", entityId, JSON.stringify(details)).run();
}
export async function handleRunwayApi(request, env, user, url) {
  const path = url.pathname;
  if (path.startsWith("/api/runway/")) {
    try { await env.DB.prepare("SELECT 1 FROM runway_duties LIMIT 1").first(); }
    catch (error) {
      if (!/no such table/i.test(String(error?.message || error))) throw error;
      return request.method === "GET" && (path === "/api/runway/duties" || path === "/api/runway/reports")
        ? json({ duties: [], rows: [], employee_summary: [], migration_pending: true })
        : json({ error: "Runway Duties storage migration is not applied yet. This preview can be reviewed, but generation becomes active after the migration is deployed." }, 503);
    }
  }
  if (path === "/api/runway/duties" && request.method === "GET") {
    const duties = await env.DB.prepare("SELECT * FROM runway_duties ORDER BY start_date DESC LIMIT 250").all();
    const result = [];
    for (const duty of duties.results || []) result.push({ ...duty, assignments: await assignmentsFor(env.DB, duty.id), skips: await skipsFor(env.DB, duty.id) });
    return json({ duties: result });
  }
  if (path === "/api/runway/duties" && request.method === "POST") {
    if (user.role !== "admin") return json({ error: "Administrator permission required" }, 403);
    const body = await readBody(request);
    const start = body?.start_date;
    const includeInsp = body?.include_insp === true;
    if (!validDate(start) || !isTuesday(start)) return json({ error: "Duty start date must be a Tuesday." }, 400);
    const end = addDays(start, 14);
    const existing = await env.DB.prepare("SELECT id FROM runway_duties WHERE start_date=?").bind(start).first();
    if (existing) return json({ error: "A Runway Duty already exists for this start date. Open the saved record instead." }, 409);

    const chosen = new Set();
    const selected = [];
    const skippedRows = [];
    const slots = [
      { key:"senior", label:"Senior (SI / ASI)", ranks:SENIOR_RANKS },
      { key:"junior_1", label:"Junior 1 (SGT / CPL)", ranks:JUNIOR_RANKS },
      { key:"junior_2", label:"Junior 2 (SGT / CPL)", ranks:JUNIOR_RANKS },
      { key:"junior_3", label:"Junior 3 (SGT / CPL)", ranks:JUNIOR_RANKS },
    ];
    if (includeInsp) slots.push({ key:"insp", label:"Optional INSP", ranks:["INSP"] });
    for (const slot of slots) {
      const { selected:person, skipped } = await selectAvailable(env.DB, slot.ranks, start, end, chosen, slot.key);
      for (const p of skipped) { skippedRows.push({ employee_id:p.id, slot_key:slot.key, reason:"Recorded leave overlaps this duty period" }); chosen.add(p.id); }
      if (!person) return json({ error: "Not enough available employees for " + slot.label + ". No duty was saved." }, 409);
      chosen.add(person.id);
      selected.push({ ...slot, person });
    }
    const dutyId = id();
    const dutyNoRow = await env.DB.prepare("SELECT COALESCE(MAX(duty_no),0)+1 AS next_no FROM runway_duties").first();
    const dutyNo = Number(dutyNoRow?.next_no || 1);
    const statements = [
      env.DB.prepare("INSERT INTO runway_duties (id,duty_no,start_date,end_date,include_insp,created_by) VALUES (?,?,?,?,?,?)")
        .bind(dutyId,dutyNo,start,end,includeInsp?1:0,user.id),
      ...selected.map(s => env.DB.prepare("INSERT INTO runway_duty_assignments (id,duty_id,slot_key,slot_label,employee_id) VALUES (?,?,?,?,?)")
        .bind(id(),dutyId,s.key,s.label,s.person.id)),
      ...skippedRows.map(s => env.DB.prepare("INSERT INTO runway_duty_skips (id,duty_id,employee_id,slot_key,reason) VALUES (?,?,?,?,?)")
        .bind(id(),dutyId,s.employee_id,s.slot_key,s.reason)),
    ];
    try { await env.DB.batch(statements); }
    catch (e) {
      if (String(e.message).includes("UNIQUE")) return json({ error: "A duty for this date was created by another session. Refresh the page." }, 409);
      throw e;
    }
    const duty = await env.DB.prepare("SELECT * FROM runway_duties WHERE id=?").bind(dutyId).first();
    await writeAudit(env.DB,user.id,"RUNWAY_DUTY_GENERATED",dutyId,{duty_no:dutyNo,start_date:start,end_date:end,include_insp:includeInsp});
    return json({ duty: { ...duty, assignments: await assignmentsFor(env.DB,dutyId), skips: await skipsFor(env.DB,dutyId) } }, 201);
  }
  const replaceMatch = path.match(/^\/api\/runway\/duties\/([a-f0-9-]+)\/replace$/i);
  if (replaceMatch && request.method === "POST") {
    if (user.role !== "admin") return json({ error: "Administrator permission required" }, 403);
    const body = await readBody(request);
    const dutyId = replaceMatch[1];
    const assignmentId = String(body?.assignment_id || "");
    const reason = typeof body?.reason === "string" ? body.reason.trim().slice(0,200) : "";
    if (!assignmentId || !reason) return json({ error: "Choose an assignment and enter why the employee is unavailable." }, 400);
    const duty = await env.DB.prepare("SELECT * FROM runway_duties WHERE id=?").bind(dutyId).first();
    if (!duty) return json({ error: "Duty record not found." }, 404);
    const assignment = await env.DB.prepare("SELECT * FROM runway_duty_assignments WHERE id=? AND duty_id=?").bind(assignmentId,dutyId).first();
    if (!assignment) return json({ error: "Duty assignment not found." }, 404);
    const ranks = assignment.slot_key === "senior" ? SENIOR_RANKS : assignment.slot_key.startsWith("junior_") ? JUNIOR_RANKS : ["INSP"];
    const current = await env.DB.prepare("SELECT employee_id FROM runway_duty_assignments WHERE duty_id=?").bind(dutyId).all();
    const skipped = await env.DB.prepare("SELECT employee_id FROM runway_duty_skips WHERE duty_id=?").bind(dutyId).all();
    const already = new Set([...(current.results || []).map(x=>x.employee_id), ...(skipped.results || []).map(x=>x.employee_id)]);
    const { selected:replacement, skipped:recordedLeave } = await selectAvailable(env.DB,ranks,duty.start_date,duty.end_date,already,assignment.slot_key);
    if (!replacement) return json({ error: "No eligible replacement is currently available for this duty." }, 409);
    const statements = [
      env.DB.prepare("UPDATE runway_duty_assignments SET employee_id=?, original_employee_id=COALESCE(original_employee_id,employee_id), leave_declared=1, leave_note=CASE WHEN leave_note='' THEN ? ELSE leave_note || '; ' || ? END WHERE id=? AND duty_id=?")
        .bind(replacement.id,reason,reason,assignmentId,dutyId),
      env.DB.prepare("INSERT INTO runway_duty_skips (id,duty_id,employee_id,slot_key,reason) VALUES (?,?,?,?,?)")
        .bind(id(),dutyId,assignment.employee_id,assignment.slot_key,reason),
      ...recordedLeave.map(p=>env.DB.prepare("INSERT INTO runway_duty_skips (id,duty_id,employee_id,slot_key,reason) VALUES (?,?,?,?,?)")
        .bind(id(),dutyId,p.id,assignment.slot_key,"Recorded leave overlaps this duty period")),
    ];
    const result = await env.DB.batch(statements);
    if (!result[0]?.meta?.changes) return json({ error: "Assignment changed in another session. Refresh and try again." }, 409);
    await writeAudit(env.DB,user.id,"RUNWAY_DUTY_REPLACED",dutyId,{slot_key:assignment.slot_key,skipped_employee_id:assignment.employee_id,replacement_employee_id:replacement.id,reason});
    return json({ duty: { ...duty, assignments: await assignmentsFor(env.DB,dutyId), skips: await skipsFor(env.DB,dutyId) } });
  }
  if (path === "/api/runway/reports" && request.method === "GET") {
    const from = url.searchParams.get("from");
    const to = url.searchParams.get("to");
    if (!validDate(from) || !validDate(to) || to < from) return json({ error: "Select a valid report date range." }, 400);
    const rows = await env.DB.prepare(`
      SELECT d.duty_no,d.start_date,d.end_date,a.slot_label,a.slot_key,
        a.employee_id,a.original_employee_id,a.leave_declared,a.leave_note,
        e.force_no,e.rank,e.name,oe.force_no AS original_force_no,oe.rank AS original_rank,oe.name AS original_name
      FROM runway_duty_assignments a
      JOIN runway_duties d ON d.id=a.duty_id
      JOIN employees e ON e.id=a.employee_id
      LEFT JOIN employees oe ON oe.id=a.original_employee_id
      WHERE d.start_date<=? AND d.end_date>=?
      ORDER BY d.start_date,a.slot_key
    `).bind(to,from).all();
    const detail = rows.results || [];
    const totals = new Map();
    for (const r of detail) {
      const key = r.employee_id;
      if (!totals.has(key)) totals.set(key,{employee_id:key,force_no:r.force_no,rank:r.rank,name:r.name,duty_count:0,duty_dates:[]});
      const item=totals.get(key); item.duty_count++; item.duty_dates.push({from:r.start_date,to:r.end_date,duty_no:r.duty_no});
    }
    return json({ rows:detail, employee_summary:[...totals.values()].sort((a,b)=>a.rank.localeCompare(b.rank)||a.force_no.localeCompare(b.force_no,undefined,{numeric:true})) });
  }
  return null;
}
