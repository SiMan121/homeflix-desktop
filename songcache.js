'use strict';
/* Keeps the next few songs in memory. Drives that go to sleep need many seconds to wake up; by reading the upcoming songs
 * while the current one plays, the next song is always ready the moment it is needed, even if the drive slept again. */
const fs = require('fs');

module.exports = function createSongCache({ maxFile = 250 * 1024 * 1024, maxTotal = 600 * 1024 * 1024, keepMs = 45 * 60000 } = {}) {
  const songs = new Map(); // file -> { buf, t }   (oldest first)
  const waiting = [];      // files still to read
  let reading = null, readingJob = null, total = 0;

  const drop = (file) => { const e = songs.get(file); if (e) { total -= e.buf.length; songs.delete(file); } };
  const sweep = setInterval(() => { const old = Date.now() - keepMs; for (const [f, e] of songs) if (e.t < old) drop(f); }, 5 * 60000);
  if (sweep.unref) sweep.unref();

  function put(file, buf) {
    drop(file);
    songs.set(file, { buf, t: Date.now() });
    total += buf.length;
    for (const f of songs.keys()) { if (total <= maxTotal || f === file) break; drop(f); }
  }
  // One file at a time: a sleeping drive then holds up one of Node's few file threads, not all of them.
  function pump() {
    if (reading || !waiting.length) return;
    const file = waiting.shift();
    if (songs.has(file)) return pump();
    reading = file;
    readingJob = (async () => {
      const st = await fs.promises.stat(file);
      if (st.size > 0 && st.size <= maxFile) put(file, await fs.promises.readFile(file));
    })().catch(() => { /* gone, or the drive is off: it is streamed the normal way */ }).then(() => { reading = null; readingJob = null; pump(); });
  }
  function want(files) {
    const fresh = [];
    for (const f of files) {
      if (songs.has(f)) { const e = songs.get(f); e.t = Date.now(); songs.delete(f); songs.set(f, e); } // keep it longer
      else if (f !== reading) fresh.push(f);
    }
    const older = waiting.filter((f) => !fresh.includes(f));
    waiting.length = 0;
    waiting.push(...fresh, ...older.slice(0, 9)); // the newest wish goes first
    pump();
  }
  // the song if it is in memory; if it is being read this very moment, wait for that instead of reading it twice
  async function get(file) {
    if (reading === file) await readingJob;
    const e = songs.get(file);
    if (!e) return null;
    e.t = Date.now();
    return e.buf;
  }
  const clear = () => { songs.clear(); total = 0; waiting.length = 0; };
  return { want, get, clear, has: (f) => songs.has(f) };
};
