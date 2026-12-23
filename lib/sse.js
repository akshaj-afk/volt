// Incremental Server-Sent Events parser.
// Feed it decoded text as it arrives; it returns complete events and keeps any partial line for later.
// Handles CRLF, LF and bare CR line endings, events split across chunks, multi-line data fields,
// comment lines, and a final event that is not followed by a blank line (end() flushes it).

export function createSseParser() {
  let buffer = '';
  let dataLines = [];
  let eventName = 'message';

  function processLine(line, out) {
    if (line === '') {
      if (dataLines.length) out.push({ event: eventName, data: dataLines.join('\n') });
      dataLines = [];
      eventName = 'message';
      return;
    }
    if (line.startsWith(':')) return; // comment
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') dataLines.push(value);
    else if (field === 'event') eventName = value || 'message';
  }

  return {
    /* Returns the events completed by this chunk. */
    push(chunk) {
      buffer += chunk;
      const out = [];
      const re = /\r\n|\r|\n/g;
      let last = 0;
      let m;
      while ((m = re.exec(buffer)) !== null) {
        // A "\r" at the very end may be the first half of "\r\n" that has not arrived yet.
        if (m[0] === '\r' && m.index === buffer.length - 1) break;
        processLine(buffer.slice(last, m.index), out);
        last = m.index + m[0].length;
        re.lastIndex = last;
      }
      buffer = buffer.slice(last);
      return out;
    },
    /* Call once at end of stream: handles a last line with no newline and an unterminated event. */
    end() {
      const out = [];
      if (buffer) {
        processLine(buffer.replace(/\r$/, ''), out);
        buffer = '';
      }
      if (dataLines.length) {
        out.push({ event: eventName, data: dataLines.join('\n') });
        dataLines = [];
        eventName = 'message';
      }
      return out;
    }
  };
}
