const { supabaseAdmin } = require('../config/supabase');
const { accessFor, getProfile } = require('./userservice');
const { uploadVoiceAudio } = require('./audioService');
const { buildLetter, translateSpeech } = require('./letterService');
const { notify } = require('./pushService');

const LEAVE_TYPES = ['Casual', 'Medical', 'Vacation'];

// Requests go one level up. Everyone who isn't listed goes to their HOD (2).
const REVIEWED_BY = { 2: 3, 3: 4, 4: 100 };

const fail = (status, message) => Object.assign(new Error(message), { status });

const unwrap = ({ data, error }) => {
  if (error) throw new Error(error.message);
  return data;
};

// Rejects days that don't exist, such as 2027-02-30
const isDay = (value) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(value)) &&
  new Date(value).toISOString().startsWith(value);

async function getLeave(column, value) {
  return unwrap(await supabaseAdmin
    .from('leave_applications')
    .select('id, faculty_id, current_level, status, leave_type')
    .eq(column, value)
    .limit(1)
    .maybeSingle());
}

/** The person a request is assigned to. HODs only handle their own department. */
async function isReviewer(me, leave) {
  if (!me || me.role === 'faculty' || me.uid === leave.faculty_id) return false;

  const { level } = accessFor(me.title);
  if (level !== leave.current_level) return false;
  if (level !== 2) return true;

  const applicant = await getProfile(leave.faculty_id);
  return Boolean(me.dept) && applicant?.dept === me.dept;
}

async function canPlayAudio(uid, fileName) {
  const leave = await getLeave('voice_blob_name', fileName);
  if (!leave) return false;
  if (leave.faculty_id === uid) return true;

  const me = await getProfile(uid);
  return me?.role === 'admin' || isReviewer(me, leave);
}

/** Who is asking and who decides. Throws when the request is incomplete. */
async function checkRequest(uid, { leave_type, from_date, to_date }, file) {
  if (!file) throw fail(400, 'An audio recording is required');
  if (!LEAVE_TYPES.includes(leave_type)) throw fail(400, 'Choose a leave type');
  if (!isDay(from_date) || !isDay(to_date)) throw fail(400, 'Choose the dates of your leave');
  if (to_date < from_date) throw fail(400, 'The leave cannot end before it starts');

  const me = await getProfile(uid);
  if (!me) throw fail(403, 'Your account is not set up yet');
  return { me, current_level: REVIEWED_BY[accessFor(me.title).level] ?? 2 };
}

/** The letter as it would be sent. Stores nothing. */
async function previewLetter(uid, fields, file) {
  const { me, current_level } = await checkRequest(uid, fields, file);
  const speech = await translateSpeech(file);
  return { speech, letter: buildLetter(me, current_level, fields, speech) };
}

/** `speech` is the text from the preview. Without it only the voice is sent. */
async function applyForLeave(uid, fields, file) {
  const { me, current_level } = await checkRequest(uid, fields, file);
  const { leave_type, from_date, to_date } = fields;
  const speech = String(fields.speech ?? '').trim();
  if (speech.length > 2000) throw fail(400, 'The letter is too long. Please record again.');

  const { fileName } = await uploadVoiceAudio(file);
  const { id } = unwrap(await supabaseAdmin
    .from('leave_applications')
    .insert({
      faculty_id: uid,
      leave_type,
      from_date,
      to_date,
      current_level,
      voice_blob_name: fileName,
      status: 'pending',
      ...(speech && { letter: buildLetter(me, current_level, fields, speech) }),
    })
    .select('id')
    .single());

  notifyReviewers(me, current_level).catch((err) => console.error('Notifications failed:', err.message));
  return { id };
}

async function notifyReviewers(applicant, level) {
  const staff = unwrap(await supabaseAdmin.from('users').select('uid, title, dept').neq('role', 'faculty'));
  const reviewers = staff.filter((person) =>
    person.uid !== applicant.uid &&
    accessFor(person.title).level === level &&
    (level !== 2 || person.dept === applicant.dept));

  // Shown on lock screens, so it leaves out the leave type
  notify(reviewers.map((r) => r.uid), 'New leave request', `${applicant.name} is waiting for your decision.`);
}

async function decideLeave(uid, id, { approve, reason }) {
  if (typeof approve !== 'boolean') throw fail(400, 'Approve or reject the request');
  const rejection_reason = approve ? null : String(reason ?? '').trim().slice(0, 500);
  if (!approve && !rejection_reason) throw fail(400, 'Give a reason for the rejection');

  const leave = /^\d+$/.test(id) ? await getLeave('id', id) : null;
  if (!leave) throw fail(404, 'Request not found');

  const me = await getProfile(uid);
  if (!(await isReviewer(me, leave))) throw fail(403, 'This request is not assigned to you');

  // The pending filter stops two reviewers from overwriting each other
  const updated = unwrap(await supabaseAdmin
    .from('leave_applications')
    .update({ status: approve ? 'approved' : 'rejected', rejection_reason })
    .eq('id', leave.id)
    .eq('status', 'pending')
    .select('id'));
  if (!updated.length) throw fail(409, 'This request has already been decided');

  const { error } = await supabaseAdmin.from('leave_approvals').insert({
    id: leave.id,
    application_id: leave.id,
    decision_by: uid,
    decision: approve ? 'granted' : 'rejected',
    leave_type: leave.leave_type,
    role: leave.current_level,
  });
  if (error) {
    // Never leave a decision without a record of who made it
    await supabaseAdmin
      .from('leave_applications')
      .update({ status: 'pending', rejection_reason: null })
      .eq('id', leave.id);
    throw new Error(error.message);
  }

  notify(
    [leave.faculty_id],
    approve ? 'Leave approved' : 'Leave rejected',
    approve ? 'Your leave request was approved.' : 'Open VoiceLeave to see the reason.'
  );
}

async function deleteLeave(uid, id) {
  const deleted = /^\d+$/.test(id)
    ? unwrap(await supabaseAdmin
        .from('leave_applications')
        .delete()
        .eq('id', id)
        .eq('faculty_id', uid)
        .eq('status', 'pending')
        .select('id'))
    : [];
  if (!deleted.length) throw fail(409, 'Only your own pending requests can be deleted');
}

module.exports = { canPlayAudio, previewLetter, applyForLeave, decideLeave, deleteLeave };
