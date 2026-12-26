'use strict';

/**
 * Reads the "reply" of an agent JSON step while it streams in.
 *
 * Each step of the agent is one JSON object. A final answer looks like
 *   { "action": "final", "reply": "…", "suggestions": [ … ] }
 * and arrives a few characters at a time. This scanner follows the object as it
 * grows and returns the decoded text of its top-level "reply" string as each
 * part arrives, so the chat can show the answer while the model writes it
 * instead of after the whole step.
 *
 * Only a reply that comes after "action": "final" is passed on. A tool step
 * never shows any text, and a reply written before its action (which the
 * prompt does not ask for) is left for the caller to show once the step is
 * complete. Keys of nested objects ("args": { "reply": … }) are ignored, and
 * anything before the first "{" (a code fence, a stray word) is skipped.
 */
function createReplyStreamExtractor() {
  let st;
  const reset = () => {
    st = {
      started: false,
      depth: 0,
      inString: false,
      escape: false,
      unicode: null,
      highSurrogate: '',
      role: null,
      text: '',
      key: null,
      afterColon: false,
      action: null,
      replyDone: false,
      finished: false,
      shown: '',
    };
  };
  reset();

  function startString() {
    st.inString = true;
    st.text = '';
    if (st.depth !== 1) st.role = 'skip';
    else if (!st.afterColon) st.role = 'key';
    else if (st.key === 'action') st.role = 'action';
    else if (st.key === 'reply' && st.action === 'final' && !st.replyDone) st.role = 'reply';
    else st.role = 'skip';
  }

  function endString() {
    if (st.role === 'key') st.key = st.text;
    else if (st.role === 'action') st.action = st.text.trim().toLowerCase();
    else if (st.role === 'reply') st.replyDone = true;
    st.inString = false;
    st.role = null;
    st.text = '';
  }

  /** Adds decoded text to the current string; returns what may be shown. */
  function take(piece) {
    let s = piece;
    // Keep the first half of a surrogate pair until its second half arrives.
    if (st.highSurrogate) {
      s = st.highSurrogate + s;
      st.highSurrogate = '';
    }
    const last = s.charCodeAt(s.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) {
      st.highSurrogate = s.slice(-1);
      s = s.slice(0, -1);
    }
    if (st.role === 'key' || st.role === 'action') st.text += s;
    return st.role === 'reply' ? s : '';
  }

  const ESCAPES = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', '"': '"', '\\': '\\', '/': '/' };

  function push(chunk) {
    let out = '';
    for (const ch of String(chunk ?? '')) {
      if (st.finished) break;
      if (!st.started) {
        if (ch === '{') {
          st.started = true;
          st.depth = 1;
        }
        continue;
      }
      if (st.inString) {
        if (st.unicode !== null) {
          st.unicode += ch;
          if (st.unicode.length === 4) {
            const code = parseInt(st.unicode, 16);
            st.unicode = null;
            if (!Number.isNaN(code)) out += take(String.fromCharCode(code));
          }
          continue;
        }
        if (st.escape) {
          st.escape = false;
          if (ch === 'u') {
            st.unicode = '';
            continue;
          }
          out += take(ESCAPES[ch] ?? ch);
          continue;
        }
        if (ch === '\\') {
          st.escape = true;
          continue;
        }
        if (ch === '"') {
          endString();
          continue;
        }
        out += take(ch);
        continue;
      }
      if (ch === '"') {
        startString();
      } else if (ch === '{' || ch === '[') {
        st.depth += 1;
      } else if (ch === '}' || ch === ']') {
        st.depth -= 1;
        if (st.depth <= 0) st.finished = true;
      } else if (st.depth === 1 && ch === ':') {
        st.afterColon = true;
      } else if (st.depth === 1 && ch === ',') {
        st.afterColon = false;
        st.key = null;
      }
    }
    st.shown += out;
    return out;
  }

  return {
    push,
    reset,
    /** Everything passed on so far for this attempt. */
    get shown() {
      return st.shown;
    },
    /** The step's action as far as it has been read ("final", "tool"…), or null. */
    get action() {
      return st.action;
    },
  };
}

module.exports = { createReplyStreamExtractor };
