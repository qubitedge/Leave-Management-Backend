const { audioFormat } = require('./audioService');

const PLACE = 'Vizianagaram';
const ADDRESSEE = {
  2: 'The Head of the Department',
  3: 'The Principal',
  4: 'The Registrar',
  100: 'The Administrator',
};

const fail = (status, message) => Object.assign(new Error(message), { status });

// The server's clock is in UTC, which is still yesterday during an Indian early morning
const longDate = (date, timeZone) =>
  date.toLocaleDateString('en-GB', { timeZone, day: 'numeric', month: 'long', year: 'numeric' });

const capitalised = (text) => text.charAt(0).toUpperCase() + text.slice(1);

/** Telugu or English speech as an English sentence. The recording is sent to Sarvam AI. */
async function translateSpeech(file) {
  const unavailable = fail(503, 'The letter could not be written right now. Try again, or send only your voice.');
  if (!process.env.SARVAM_API_KEY) {
    console.error('SARVAM_API_KEY is not set, so no letters can be written');
    throw unavailable;
  }

  const { contentType, extension } = audioFormat(file);
  const form = new FormData();
  form.append('file', new Blob([file.buffer], { type: contentType }), `speech.${extension}`);
  form.append('model', 'saaras:v4');
  form.append('mode', 'translate');

  let transcript;
  try {
    const response = await fetch('https://api.sarvam.ai/speech-to-text', {
      method: 'POST',
      headers: { 'api-subscription-key': process.env.SARVAM_API_KEY },
      body: form,
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
    ({ transcript } = await response.json());
  } catch (err) {
    console.error('Sarvam:', err.message);
    throw unavailable;
  }

  const words = String(transcript ?? '').replace(/\s+/g, ' ').trim();
  if (!/\p{L}/u.test(words)) throw fail(422, "We couldn't hear any words. Please record again.");
  return capitalised(words) + (/[.!?]$/.test(words) ? '' : '.');
}

/** Everything except the speech comes from the account and the chosen type and dates. */
function buildLetter(me, level, { leave_type, from_date, to_date }, speech) {
  const [from, to] = [from_date, to_date].map((day) => longDate(new Date(day), 'UTC'));
  const days = (Date.parse(to_date) - Date.parse(from_date)) / 86_400_000 + 1;
  const period = days === 1 ? `on ${from}` : `from ${from} to ${to}`;
  const leave = `${leave_type.toLowerCase()} leave`;
  const withDept = (text) => [text, me.dept].filter(Boolean).join(', ');

  return {
    place: PLACE,
    date: longDate(new Date(), 'Asia/Kolkata'),
    to: [level === 2 ? withDept(ADDRESSEE[2]) : ADDRESSEE[level], `JNTU-GV, ${PLACE}`],
    subject: `Request for ${leave} ${period}`,
    paragraphs: [
      `I request ${leave} ${period} (${days === 1 ? '1 day' : `${days} days`}).`,
      speech,
      'Kindly grant me leave for this period.',
    ],
    name: me.name,
    designation: withDept(capitalised(me.title)), // some accounts were saved as "faculty"
  };
}

module.exports = { translateSpeech, buildLetter };
